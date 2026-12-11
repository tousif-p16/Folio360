"""Phase 4.6 tests: Local Quick Sort offline ONNX + hybrid ML reliability across all 4 destinations."""

from __future__ import annotations

import hashlib
import io
from pathlib import Path
from unittest.mock import MagicMock, patch
import uuid

from PIL import Image, ImageDraw
import pymupdf
import pytest

from app.core.config import Settings
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.services import ai_sort_service
from app.services.ai_sort_provider import AIProviderRateLimitError, GeminiAiSortProvider
from app.services.document_preprocessor import is_ocr_available
from app.services.quick_sort_classifier import (
    DEFAULT_ACTIVE_MODEL_DIR,
    LocalPrediction,
    LocalQuickSortClassifier,
    clear_local_classifier_cache,
)


def _settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "AI_SORT_PROVIDER": "gemini",
        "AI_SORT_GEMINI_API_KEY": "primary-test-key",
        "AI_SORT_GEMINI_BACKUP_API_KEY": "backup-test-key",
        "AI_SORT_GEMINI_MODEL": "gemini-3.5-flash-lite",
        "AI_SORT_LOCAL_ML_ENABLED": True,
        "AI_SORT_MODEL_DIR": str(DEFAULT_ACTIVE_MODEL_DIR),
        "AI_SORT_MAX_PAGES_PER_DOC": 3,
        "AI_SORT_MAX_REQUESTS_PER_DOC": 3,
        "AI_SORT_GEMINI_COOLDOWN_SECONDS": 60.0,
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def _make_pdf(text: str) -> bytes:
    pdf = pymupdf.open()
    page = pdf.new_page()
    page.insert_textbox(pymupdf.Rect(50, 50, 540, 760), text, fontsize=11)
    return pdf.tobytes()


def _make_text_png(lines: list[str]) -> bytes:
    img = Image.new("RGB", (1100, 750), "white")
    draw = ImageDraw.Draw(img)
    y = 60
    for line in lines:
        draw.text((60, y), line, fill="black")
        y += 42
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_doc(
    user_id: uuid.UUID,
    payload: bytes,
    *,
    filename: str = "upload.pdf",
    mime_type: str = "application/pdf",
) -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Untitled",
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


def test_active_hybrid_model_integrity_and_full_taxonomy() -> None:
    """Verify the promoted active Quick Sort bundle loads cleanly via SHA256 and covers all 26 types."""
    clear_local_classifier_cache()
    clf = LocalQuickSortClassifier.load_from_dir(DEFAULT_ACTIVE_MODEL_DIR)
    assert clf.manifest.is_production_sufficient is True
    assert len(clf.manifest.supported_document_types) == 26
    assert clf.manifest.artifact_sha256 != "0" * 64


@pytest.mark.parametrize(
    ("filename", "body", "expected_dest"),
    [
        (
            "random_file_1.pdf",
            "OFFICIAL ACADEMIC TRANSCRIPT Student Name Priya Nair University of Technology "
            "Semester I CS101 Data Structures 4.0 A Cumulative GPA 8.94 Registrar Seal",
            "education",
        ),
        (
            "random_file_2.pdf",
            "CERTIFICATE OF COMPLETION This certifies that Rohan Sharma has successfully completed "
            "the 40-hour Deep Learning Specialization Workshop issued on 2025-04-12 Instructor Signature",
            "certificates",
        ),
        (
            "random_file_3.pdf",
            "INTERNSHIP OFFER LETTER Dear Ananya Verma We are pleased to offer you the position of "
            "Software Engineering Intern for 12 weeks with monthly stipend Reporting Manager HR Department",
            "experience",
        ),
        (
            "random_file_4.pdf",
            "CURRICULUM VITAE WORK EXPERIENCE Senior Backend Engineer Python FastAPI PostgreSQL Docker "
            "EDUCATION BTech Computer Science SKILLS Machine Learning GitHub Projects",
            "document_vault",
        ),
    ],
)
def test_offline_quick_sort_routes_all_destinations_without_gemini(
    filename: str,
    body: str,
    expected_dest: str,
) -> None:
    """Even with all Gemini keys on 429 cooldown and opaque filenames, active Quick Sort routes accurately."""
    clear_local_classifier_cache()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf(body)
    doc = _make_doc(user_id, pdf_bytes, filename=filename)
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes

    failing_gemini = MagicMock(spec=GeminiAiSortProvider)
    failing_gemini.classify_pages.side_effect = AIProviderRateLimitError("All keys exhausted")

    ai_sort_service._GEMINI_COOLDOWN.reset()
    try:
        analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=_settings(),
            storage=storage,
            provider=failing_gemini,
        )
    finally:
        ai_sort_service._GEMINI_COOLDOWN.reset()

    assert analysis.ai_sort_provider_name == "local_ml"
    assert analysis.suggested_destination == expected_dest
    assert analysis.ai_sort_data["is_verified"] is False


def test_offline_rapidocr_scanned_image_classification() -> None:
    """RapidOCR extracts image text and classifies cleanly offline when Gemini raises 429."""
    assert is_ocr_available() is True
    clear_local_classifier_cache()
    user_id = uuid.uuid4()
    png_bytes = _make_text_png(
        [
            "CERTIFICATE OF PARTICIPATION",
            "This certificate is awarded to Neha Kulkarni",
            "For completing the International Cloud Architecture Workshop",
            "Organizing Chair and Program Director",
        ]
    )
    doc = _make_doc(user_id, png_bytes, filename="scan_001.png", mime_type="image/png")
    storage = MagicMock()
    storage.read_bytes.return_value = png_bytes

    failing_gemini = MagicMock(spec=GeminiAiSortProvider)
    failing_gemini.classify_pages.side_effect = AIProviderRateLimitError("Quota exceeded")

    ai_sort_service._GEMINI_COOLDOWN.trigger(60.0)
    try:
        analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=_settings(),
            storage=storage,
            provider=failing_gemini,
        )
    finally:
        ai_sort_service._GEMINI_COOLDOWN.reset()

    assert analysis.ai_sort_provider_name == "local_ml"
    assert analysis.suggested_destination == "certificates"
    assert analysis.ai_sort_data["extracted_metadata"].get("extraction_method") == "ocr"
    assert analysis.ai_sort_data["is_verified"] is False


def test_offline_blank_or_unreadable_falls_back_to_manual_review() -> None:
    """Empty or unintelligible text must not fabricate a confident label offline."""
    clear_local_classifier_cache()
    user_id = uuid.uuid4()
    blank_img = _make_text_png(["   "])
    doc = _make_doc(user_id, blank_img, filename="blank.png", mime_type="image/png")
    storage = MagicMock()
    storage.read_bytes.return_value = blank_img

    ai_sort_service._GEMINI_COOLDOWN.trigger(60.0)
    try:
        analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=_settings(),
            storage=storage,
            provider=MagicMock(spec=GeminiAiSortProvider),
        )
    finally:
        ai_sort_service._GEMINI_COOLDOWN.reset()

    assert analysis.ai_sort_provider_name == "manual_review"
    assert analysis.needs_review is True
    assert analysis.suggested_destination == "document_vault"
    assert analysis.ai_sort_data["is_verified"] is False


def test_legacy_non_sufficient_manifest_still_enforces_allowlist() -> None:
    """When is_production_sufficient=False, legacy allowlist restrictions stay enforced."""
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf("OFFICIAL TRANSCRIPT Semester grades credits GPA university registrar")
    doc = _make_doc(user_id, pdf_bytes, filename="t.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes

    fake_legacy = MagicMock(spec=LocalQuickSortClassifier)
    fake_legacy.manifest = MagicMock(
        model_version="legacy-v1",
        is_production_sufficient=False,
        supported_document_types=["project_report"],
    )
    fake_legacy.predict.return_value = LocalPrediction(
        document_type="academic_transcript",
        probability=0.92,
        second_best_type="grade_card",
        second_probability=0.04,
        margin=0.88,
        confidence_band="high",
        nonzero_features=20,
        token_count=15,
        char_count=90,
        class_train_count=10,
        reason="high_confidence_local_match",
        inference_ms=2.0,
    )
    gemini = MagicMock(spec=GeminiAiSortProvider)
    gemini.provider_name = "gemini"
    gemini.model_name = "gemini-test"
    gemini.classify_pages.side_effect = AIProviderRateLimitError("429")

    ai_sort_service._GEMINI_COOLDOWN.reset()
    with patch("app.services.ai_sort_service.get_local_quick_sort_classifier", return_value=fake_legacy):
        try:
            analysis = ai_sort_service.classify_and_save_document(
                _db_mock_for(doc, None),
                user_id=user_id,
                document_id=doc.id,
                settings=_settings(AI_SORT_LOCAL_ALLOWED_TYPES=["project_report"]),
                storage=storage,
                provider=gemini,
            )
        finally:
            ai_sort_service._GEMINI_COOLDOWN.reset()

    assert gemini.classify_pages.called is True
    assert analysis.ai_sort_provider_name == "manual_review"
    assert analysis.ai_sort_document_type == "other_document"
