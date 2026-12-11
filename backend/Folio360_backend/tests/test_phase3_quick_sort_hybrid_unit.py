"""Phase 3 Quick Sort unit tests: local TF-IDF classifier, fast preprocessing, confidence policy, and hybrid Gemini fallback."""

from datetime import datetime, timezone
import hashlib
from io import BytesIO
import json
from pathlib import Path
from unittest.mock import MagicMock, patch
import uuid

import httpx
from PIL import Image
from pydantic import ValidationError
import pymupdf
import pytest

from app import ai_sort_worker
from app.core.config import Settings
from app.core.exceptions import AppException
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.services import ai_sort_service, document_preprocessor
from app.services.ai_sort_provider import GeminiAiSortProvider, PreparedPage
from app.services.quick_sort_classifier import (
    DEFAULT_ACTIVE_MODEL_DIR,
    LocalClassifierUnavailableError,
    LocalQuickSortClassifier,
    QuickSortModelManifest,
    clear_local_classifier_cache,
    get_local_quick_sort_classifier,
    save_model_artifact,
    train_quick_sort_classifier,
)
from app.services.quick_sort_dataset import (
    LabeledDocumentSample,
    load_labeled_dataset,
    normalize_document_text,
    split_dataset_by_group,
    summarize_dataset_coverage,
)


def _settings(tmp_path: Path | None = None, **overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "AI_SORT_PROVIDER": "mock",
        "AI_SORT_LOCAL_ML_ENABLED": True,
        "AI_SORT_MODEL_DIR": str(DEFAULT_ACTIVE_MODEL_DIR),
        "AI_SORT_MAX_PAGES_PER_DOC": 3,
        "AI_SORT_MAX_REQUESTS_PER_DOC": 3,
        "AI_SORT_GEMINI_COOLDOWN_SECONDS": 60.0,
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def _make_pdf(page_texts: list[str]) -> bytes:
    doc = pymupdf.open()
    for txt in page_texts:
        page = doc.new_page()
        if txt:
            page.insert_text((72, 72), txt)
    return doc.tobytes()


def _make_image_bytes(
    *,
    fmt: str = "PNG",
    size: tuple[int, int] = (400, 200),
    exif_orientation: int | None = None,
) -> bytes:
    img = Image.new("RGB", size, color=(230, 230, 230))
    buf = BytesIO()
    if exif_orientation is not None and fmt.upper() == "JPEG":
        exif = img.getexif()
        exif[274] = exif_orientation
        img.save(buf, format="JPEG", exif=exif)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def _make_doc(
    user_id: uuid.UUID,
    payload: bytes,
    *,
    mime_type: str = "application/pdf",
    filename: str = "doc.pdf",
) -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Test Document",
        original_filename=filename,
        category="other",
        upload_destination="document_vault",
        mime_type=mime_type,
        size_bytes=len(payload),
        page_count=None,
        sha256=hashlib.sha256(payload).hexdigest(),
        storage_backend="local",
        storage_key=f"trusted/{user_id}/{doc_id}",
        storage_state="trusted",
        primary_provider="local",
        processing_status="ready",
        is_deleted=False,
    )


def _db_mock_for(doc: Document, analysis: DocumentAnalysis | None = None) -> MagicMock:
    db = MagicMock()

    def _exec(stmt):
        res = MagicMock()
        if "FROM document_analyses" in str(stmt):
            res.scalar_one_or_none.return_value = analysis
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec
    return db


@pytest.fixture(autouse=True)
def _clean_singletons() -> None:
    clear_local_classifier_cache()
    ai_sort_service.reset_gemini_fallback_cooldown()
    yield
    clear_local_classifier_cache()
    ai_sort_service.reset_gemini_fallback_cooldown()


# ---------------------------------------------------------------------------
# A. Dataset, Training, Versioning, Safe Artifact Loading, Confidence Policy
# ---------------------------------------------------------------------------


def test_phase3_dataset_validation_leakage_guard_and_missing_class_coverage(tmp_path: Path) -> None:
    """Dataset rejects invalid taxonomy labels, blocks split leakage, and reports missing classes honestly."""
    with pytest.raises(ValidationError):
        LabeledDocumentSample(
            sample_id="bad_1",
            document_type="unknown_invented_label",
            text="Some text with invalid label.",
            source_group_id="g1",
        )

    missing_path = tmp_path / "does_not_exist.json"
    with pytest.raises(FileNotFoundError):
        load_labeled_dataset(missing_path)

    empty_path = tmp_path / "empty.json"
    empty_path.write_text('{"dataset_version": "v0", "samples": []}', encoding="utf-8")
    with pytest.raises(ValueError, match="zero samples"):
        load_labeled_dataset(empty_path)

    leaky = [
        LabeledDocumentSample(
            sample_id="s1",
            document_type="semester_marksheet",
            text="Semester Examination Marksheet SGPA 9.10 Computer Science",
            source_group_id="same_doc",
            split="train",
        ),
        LabeledDocumentSample(
            sample_id="s2",
            document_type="semester_marksheet",
            text="Semester Examination Marksheet page 2 SGPA 9.10",
            source_group_id="same_doc",
            split="test",
        ),
    ]
    with pytest.raises(ValueError, match="Data leakage detected"):
        split_dataset_by_group(leaky)

    dataset_version, seed_samples = load_labeled_dataset()
    splits = split_dataset_by_group(seed_samples, dataset_version=dataset_version, seed=42)
    cov = summarize_dataset_coverage(splits)
    assert cov.is_production_sufficient is False
    assert len(cov.missing_classes) == 10
    assert cov.split_counts == {"train": 64, "validation": 16, "test": 16}


def test_phase3_model_training_atomic_save_corruption_guards_and_confidence_bands(tmp_path: Path) -> None:
    """Model saves atomically with SHA256 verification, rejects corrupted artifacts, and separates confidence bands."""
    dataset_version, seed_samples = load_labeled_dataset()
    splits = split_dataset_by_group(seed_samples, dataset_version=dataset_version, seed=42)
    trained = train_quick_sort_classifier(splits, model_version="test-local-v1.0.0", seed=42)

    assert trained.manifest.model_version == "test-local-v1.0.0"
    assert trained.manifest.is_production_sufficient is False
    assert trained.manifest.training_sample_count == 64

    artifact_root = tmp_path / "artifacts"
    save_model_artifact(trained, artifact_root=artifact_root, activate=True)
    active_dir = artifact_root / "active"

    # Failed subsequent save does not overwrite the active artifact
    before_sha = QuickSortModelManifest.model_validate_json(
        (active_dir / "manifest.json").read_text(encoding="utf-8")
    ).artifact_sha256
    with patch("app.services.quick_sort_classifier.joblib.dump", side_effect=OSError("disk full")):
        with pytest.raises(OSError):
            save_model_artifact(trained, artifact_root=artifact_root, activate=True)
    after_sha = QuickSortModelManifest.model_validate_json(
        (active_dir / "manifest.json").read_text(encoding="utf-8")
    ).artifact_sha256
    assert before_sha == after_sha

    # Tampered model.joblib fails checksum verification before joblib.load
    tamper_dir = tmp_path / "tampered"
    tamper_dir.mkdir()
    for name in ("manifest.json", "model.joblib"):
        (tamper_dir / name).write_bytes((active_dir / name).read_bytes())
    (tamper_dir / "model.joblib").write_bytes(b"corrupted-pickle-payload")
    with pytest.raises(LocalClassifierUnavailableError, match="checksum mismatch"):
        LocalQuickSortClassifier.load_from_dir(tamper_dir)

    # Corrupt JSON manifest fails cleanly
    bad_manifest_dir = tmp_path / "bad_manifest"
    bad_manifest_dir.mkdir()
    (bad_manifest_dir / "manifest.json").write_text("{bad json", encoding="utf-8")
    (bad_manifest_dir / "model.joblib").write_bytes((active_dir / "model.joblib").read_bytes())
    with pytest.raises(LocalClassifierUnavailableError, match="Invalid Quick Sort manifest"):
        LocalQuickSortClassifier.load_from_dir(bad_manifest_dir)

    clf = LocalQuickSortClassifier.load_from_dir(active_dir)
    # 1. Strong in-distribution digital marksheet -> high confidence
    hi = clf.predict(
        "NORTHBRIDGE UNIVERSITY SEMESTER III EXAMINATION MARKSHEET "
        "Course CS301 Algorithms Credits 4 Grade A Total Marks 90/100 SGPA 9.10 CGPA 8.95 Controller of Examinations"
    )
    assert hi.document_type == "semester_marksheet"
    assert hi.confidence_band == "high"
    assert hi.class_train_count >= 3

    # 2. Insufficient / blank text -> insufficient
    ins = clf.predict("Short note", ocr_status="missing")
    assert ins.confidence_band == "insufficient"
    assert ins.reason == "ocr_missing"

    # 3. Under-sampled predicted class support guard forces low confidence
    strict_settings = _settings(AI_SORT_MIN_CLASS_SUPPORT=50)
    gated = clf.predict(
        "NORTHBRIDGE UNIVERSITY SEMESTER III EXAMINATION MARKSHEET "
        "Course CS301 Algorithms Credits 4 Grade A Total Marks 90/100 SGPA 9.10 CGPA 8.95 Controller of Examinations",
        settings=strict_settings,
    )
    assert gated.confidence_band == "low"
    assert gated.reason == "insufficient_training_support_for_predicted_class"


# ---------------------------------------------------------------------------
# B. Preprocessing Fast Path, Mixed/Multi-page PDFs, Images & Edge Cases
# ---------------------------------------------------------------------------


def test_phase3_digital_pdf_skips_image_rendering_and_scanned_runs_ocr() -> None:
    """Digital PDFs never invoke get_pixmap/JPEG rendering; scanned and mixed PDFs OCR only empty pages."""
    settings = _settings()

    digital_pdf = _make_pdf([
        "AETHELGARD INSTITUTE OF TECHNOLOGY\n"
        "OFFICIAL SEMESTER V EXAMINATION MARKSHEET SGPA 9.10 CGPA 8.95 Algorithms Grade S Result PASS"
    ])
    with patch.object(pymupdf.Page, "get_pixmap", side_effect=AssertionError("Must NOT rasterize digital PDFs")):
        total, pages = document_preprocessor.extract_pdf_pages_fast(digital_pdf, settings=settings)
    assert total == 1
    assert len(pages) == 1
    assert pages[0].image_jpeg_bytes is None
    assert pages[0].text_source == "embedded_text"
    assert pages[0].ocr_status == "not_needed"

    # Mixed 2-page PDF: page 1 digital (no render), page 2 scanned blank (renders + OCR)
    mixed_pdf = _make_pdf([
        "COVER PAGE PORTFOLIO RECORD SYSTEM DOCUMENT SUBMISSION REPOSITORY ACADEMIC SEMESTER ARCHIVE",
        "",
    ])
    ocr_calls = 0

    def _ocr(_img: bytes) -> str:
        nonlocal ocr_calls
        ocr_calls += 1
        return "INTERNSHIP COMPLETION LETTER Orion Analytics Labs completed 12-week software engineering internship"

    total_m, mixed_pages = document_preprocessor.extract_pdf_pages_fast(
        mixed_pdf,
        settings=settings,
        ocr_fn=_ocr,
    )
    assert total_m == 2
    assert mixed_pages[0].image_jpeg_bytes is None
    assert mixed_pages[0].text_source == "embedded_text"
    assert mixed_pages[1].image_jpeg_bytes is not None
    assert mixed_pages[1].text_source == "ocr"
    assert ocr_calls == 1

    # 5-page PDF bounded selection with max_pages=3 inspects first, page 2, final page
    five_page_pdf = _make_pdf([f"Page {i} academic record coursework credits GPA" for i in range(1, 6)])
    total_5, pages_5 = document_preprocessor.extract_pdf_pages_fast(five_page_pdf, settings=settings, max_pages=3)
    assert total_5 == 5
    assert [p.page_number for p in pages_5] == [1, 2, 5]

    # Blank 0-text PDF with unavailable OCR fails cleanly to text_source='none' without fabricating text
    blank_pdf = _make_pdf([""])
    with patch("app.services.document_preprocessor._default_ocr_image_bytes", return_value=("", "missing")):
        _, blank_pages = document_preprocessor.extract_pdf_pages_fast(blank_pdf, settings=settings)
    assert blank_pages[0].extracted_text == ""
    assert blank_pages[0].text_source == "none"
    assert blank_pages[0].ocr_status == "missing"

    # Low-resolution & rotated JPEG + PNG image paths
    for raw_img in (
        _make_image_bytes(fmt="PNG", size=(240, 180)),
        _make_image_bytes(fmt="JPEG", size=(600, 300), exif_orientation=6),
    ):
        img_page = document_preprocessor.prepare_image_document(
            raw_img,
            settings=settings,
            ocr_fn=lambda _b: "Official Workshop Certificate Technical Bootcamp Attendance",
        )
        assert img_page.text_source == "ocr"
        assert img_page.ocr_status == "ok"


# ---------------------------------------------------------------------------
# C & D. Hybrid Routing, Zero-Gemini Fast Path, Gemini Fallback, Cooldown & Persistence
# ---------------------------------------------------------------------------


def test_phase3_hybrid_routing_zero_gemini_on_high_confidence_and_preserves_confirmed_fields() -> None:
    """High-confidence digital PDF classifies locally with 0 Gemini calls when explicitly allowlisted, routes via taxonomy, and protects confirmed fields."""
    settings = _settings(
        AI_SORT_PROVIDER="gemini",
        AI_SORT_GEMINI_API_KEY="primary-k",
        AI_SORT_LOCAL_ALLOWED_TYPES=["course_completion_certificate"],
        AI_SORT_LOCAL_MIN_HIGH_CONFIDENCE_FLOOR=0.55,
    )
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf([
        "COURSERA LEARNING PLATFORM COURSE COMPLETION CERTIFICATE\n"
        "Successfully completed 8-week online course Distributed Cloud Architecture and Kubernetes Deployment "
        "Modules Completed 8/8 Graded Labs Passed Verification Code CR-9941 Course Instructor"
    ])
    doc = _make_doc(user_id, pdf_bytes, filename="random_upload.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes
    gemini_mock = MagicMock(spec=GeminiAiSortProvider)

    with patch.object(pymupdf.Page, "get_pixmap", side_effect=AssertionError("Must not render JPEG on fast path")):
        analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=settings,
            storage=storage,
            provider=gemini_mock,
        )

    gemini_mock.classify_pages.assert_not_called()
    assert analysis.ai_sort_provider_name == "local_ml"
    active_clf = ai_sort_service.get_local_quick_sort_classifier(settings)
    assert active_clf is not None
    assert analysis.ai_sort_model_name == active_clf.manifest.model_version
    assert analysis.ai_sort_document_type == "course_completion_certificate"
    assert analysis.suggested_category == "certificate"
    assert analysis.suggested_destination == "certificates"
    assert analysis.needs_review is False
    # Automatic filing remains blocked until user confirmation; existing metadata untouched
    assert doc.category == "other"
    assert doc.upload_destination == "document_vault"
    assert analysis.ai_sort_data["is_verified"] is False

    # Reclassification with allow_reclassify=True preserves historical confirmed_* fields
    confirmed_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
    analysis.confirmed_category = "marksheet"
    analysis.confirmed_destination = "education"
    analysis.confirmed_at = confirmed_at
    updated = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, analysis),
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=gemini_mock,
        allow_reclassify=True,
    )
    assert updated.confirmed_category == "marksheet"
    assert updated.confirmed_destination == "education"
    assert updated.confirmed_at == confirmed_at


def test_phase3_hybrid_medium_policy_low_confidence_fallback_and_quota_cooldown() -> None:
    """Tests medium policy, low-confidence & insufficient-OCR Gemini fallback, 429 cooldown, malformed JSON, and missing model."""
    user_id = uuid.uuid4()

    # 1. Medium-confidence 'review' policy uses local suggestion without calling Gemini
    fake_medium = MagicMock(spec=LocalQuickSortClassifier)
    fake_medium.manifest = MagicMock(model_version="local-med-test")
    fake_medium.predict.return_value = ai_sort_service.LocalPrediction(
        document_type="internship_completion_letter",
        probability=0.46,
        second_best_type="experience_letter",
        second_probability=0.22,
        margin=0.24,
        confidence_band="medium",
        nonzero_features=30,
        token_count=20,
        char_count=160,
        class_train_count=4,
        reason="medium_confidence_or_borderline_margin",
        inference_ms=1.2,
    )
    pdf_bytes = _make_pdf(["Some ambiguous letter text with moderate clarity for internship experience testing document."])
    doc = _make_doc(user_id, pdf_bytes, filename="ambig.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes
    gemini_unused = MagicMock(spec=GeminiAiSortProvider)

    with patch("app.services.ai_sort_service.get_local_quick_sort_classifier", return_value=fake_medium):
        med_analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=_settings(
                AI_SORT_MEDIUM_CONFIDENCE_ACTION="review",
                AI_SORT_LOCAL_ALLOWED_TYPES=["internship_completion_letter"],
            ),
            storage=storage,
            provider=gemini_unused,
        )
    gemini_unused.classify_pages.assert_not_called()
    assert med_analysis.ai_sort_provider_name == "local_ml"
    assert med_analysis.ai_sort_document_type == "internship_completion_letter"
    assert med_analysis.suggested_destination == "experience"
    assert med_analysis.needs_review is True

    # 2. Insufficient OCR invokes Gemini Vision fallback (with lazily rendered JPEG!)
    blank_pdf = _make_pdf([""])
    blank_doc = _make_doc(user_id, blank_pdf, filename="scan.pdf")
    storage_blank = MagicMock()
    storage_blank.read_bytes.return_value = blank_pdf

    ok_payload = json.dumps(
        {
            "document_type": "professional",
            "subcategory": "internship_letter",
            "confidence": 0.91,
            "needs_more_pages": False,
            "needs_review": False,
            "summary": "Internship letter inspected via vision fallback.",
            "extracted_metadata": {"issuer_or_institution": "Acme Labs"},
            "uncertain_fields": [],
            "page_evidence": [{"page_number": 1, "source": "vision", "fields": ["document_type"]}],
        }
    )
    ok_client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _r: httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": ok_payload}]}}]})
        )
    )
    real_gemini_ok = GeminiAiSortProvider(
        api_key="k1",
        backup_api_key="k2",
        model_name="gemini-3.5-flash",
        max_retries=1,
        http_client=ok_client,
    )
    vis_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(blank_doc, None),
        user_id=user_id,
        document_id=blank_doc.id,
        settings=_settings(AI_SORT_PROVIDER="gemini"),
        storage=storage_blank,
        provider=real_gemini_ok,
        ocr_fn=lambda _b: "",
    )
    assert vis_analysis.ai_sort_provider_name == "gemini"
    assert vis_analysis.ai_sort_document_type == "internship_completion_letter"
    assert vis_analysis.suggested_destination == "experience"

    # 3. Both Gemini keys hitting 429 triggers manual review AND activates cooldown so next doc skips Gemini!
    call_count = 0

    def _always_429(_r: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        return httpx.Response(429, json={"error": {"code": 429}})

    gemini_429 = GeminiAiSortProvider(
        api_key="primary-429",
        backup_api_key="backup-429",
        model_name="gemini-3.5-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_always_429)),
    )
    doc_rl1 = _make_doc(user_id, blank_pdf, filename="scan1.pdf")
    storage_blank.read_bytes.return_value = blank_pdf
    rl_analysis1 = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc_rl1, None),
        user_id=user_id,
        document_id=doc_rl1.id,
        settings=_settings(AI_SORT_PROVIDER="gemini", AI_SORT_GEMINI_COOLDOWN_SECONDS=120.0),
        storage=storage_blank,
        provider=gemini_429,
        ocr_fn=lambda _b: "",
    )
    assert call_count == 2  # primary + 1 backup failover attempt
    assert rl_analysis1.ai_sort_provider_name == "manual_review"
    assert rl_analysis1.needs_review is True
    assert rl_analysis1.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_quota_exhausted"
    assert ai_sort_service.is_gemini_fallback_in_cooldown() is True

    # Second document during cooldown makes 0 Gemini HTTP requests
    doc_rl2 = _make_doc(user_id, blank_pdf, filename="scan2.pdf")
    rl_analysis2 = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc_rl2, None),
        user_id=user_id,
        document_id=doc_rl2.id,
        settings=_settings(AI_SORT_PROVIDER="gemini", AI_SORT_GEMINI_COOLDOWN_SECONDS=120.0),
        storage=storage_blank,
        provider=gemini_429,
        ocr_fn=lambda _b: "",
    )
    assert call_count == 2  # unchanged — no repeated hammering during cooldown!
    assert rl_analysis2.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_cooldown_active"

    # 4. Gemini malformed JSON is handled safely as manual review
    ai_sort_service.reset_gemini_fallback_cooldown()
    gemini_bad_json = GeminiAiSortProvider(
        api_key="k-bad",
        model_name="gemini-3.5-flash",
        max_retries=1,
        http_client=httpx.Client(
            transport=httpx.MockTransport(
                lambda _r: httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "not-json"}]}}]})
            )
        ),
    )
    bad_out = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc_rl1, None),
        user_id=user_id,
        document_id=doc_rl1.id,
        settings=_settings(AI_SORT_PROVIDER="gemini"),
        storage=storage_blank,
        provider=gemini_bad_json,
        ocr_fn=lambda _b: "",
    )
    assert bad_out.ai_sort_provider_name == "manual_review"
    assert bad_out.needs_review is True
    assert bad_out.ai_sort_data["extracted_metadata"]["fallback_reason"] == "fallback_AIProviderOutputError"

    # 5. Missing local model + unconfigured Gemini raises 503 AI_SORT_NOT_CONFIGURED
    with pytest.raises(AppException) as exc_none:
        ai_sort_service.classify_and_save_document(
            _db_mock_for(doc_rl1, None),
            user_id=user_id,
            document_id=doc_rl1.id,
            settings=_settings(AI_SORT_PROVIDER="none", AI_SORT_MODEL_DIR=str(blank_pdf[:4])),
            storage=storage_blank,
        )
    assert exc_none.value.status_code == 503
    assert exc_none.value.error_code == "AI_SORT_NOT_CONFIGURED"


def test_phase3_worker_singleton_model_caching_and_safe_startup(tmp_path: Path) -> None:
    """Worker loads model once per process and safely logs/continues when model dir is missing."""
    clear_local_classifier_cache()
    settings = _settings()
    with patch("app.services.quick_sort_classifier.joblib.load", wraps=LocalQuickSortClassifier.load_from_dir) as _:
        pass

    c1 = get_local_quick_sort_classifier(settings)
    c2 = get_local_quick_sort_classifier(settings)
    assert c1 is c2  # process singleton — never reloads per document

    missing_settings = _settings(AI_SORT_MODEL_DIR=str(tmp_path / "missing_model"), AI_SORT_PROVIDER="none")
    with pytest.raises(LocalClassifierUnavailableError):
        get_local_quick_sort_classifier(missing_settings)

    # Worker cycle runs cleanly on empty queue without touching raw text normalization bugs
    db = MagicMock()
    db.execute.return_value = MagicMock(
        scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[]))),
        scalar_one_or_none=MagicMock(return_value=None),
    )
    stats = ai_sort_worker.run_ai_sort_worker_cycle(db, settings=settings)
    assert stats == {"abandoned_recovered": 0, "processed": 0}
    assert normalize_document_text("Hello\x00   World\n\n\n\nLine2") == "Hello World\nLine2"
