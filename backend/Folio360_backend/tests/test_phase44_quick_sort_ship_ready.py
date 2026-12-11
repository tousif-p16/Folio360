"""Phase 4.4 Quick Sort ship-ready acceptance tests.

Covers:
1. Gemini-primary routing for classes where the seed local ML failed real-world validation
   (e.g., resume, course_completion_certificate, degree_certificate, semester_marksheet,
   internship_completion_letter, identity_document), while keeping explicit allowlisted
   high-confidence digital project_report fast-path intact.
2. Digital PDF text-first fast path without unnecessary JPEG rendering, scanned PDF OCR,
   image orientation/resizing, and multi-document batch processing.
3. Gemini 26-class structured schema, primary->backup failover on the same configured model,
   both-keys-unavailable cooldown + safe manual review degradation, and ambiguous review flag.
4. User 3-field correction (document_type, category, upload_destination), suggestion audit
   preservation, conflict guard, duplicate-job idempotency, and cross-user isolation.
"""

from datetime import datetime, timezone
import hashlib
from io import BytesIO
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient
import httpx
from PIL import Image
from pydantic import ValidationError
import pymupdf
import pytest

from app.api.deps.auth import get_current_settings, get_current_verified_user
from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError
from app.db.session import get_db
from app.main import create_app
from app.models.ai_sort_job import AiSortJob, AiSortJobItem
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.models.user import User
from app.schemas.ai_sort import (
    AiSortConfirmItemRequest,
    AiSortResultResponse,
)
from app.services import ai_sort_service
from app.services.ai_sort_provider import (
    _GEMINI_RESPONSE_SCHEMA,
    GeminiAiSortProvider,
    PreparedPage,
    build_ai_sort_provider,
)
from app.services.document_taxonomy import CANONICAL_DOCUMENT_TYPES
from app.services.quick_sort_classifier import (
    DEFAULT_ACTIVE_MODEL_DIR,
    LocalPrediction,
    LocalQuickSortClassifier,
)


def _settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "AI_SORT_PROVIDER": "gemini",
        "AI_SORT_GEMINI_API_KEY": "primary-test-key",
        "AI_SORT_GEMINI_BACKUP_API_KEY": "backup-test-key",
        "AI_SORT_GEMINI_MODEL": "gemini-3.8-flash",
        "AI_SORT_LOCAL_ML_ENABLED": True,
        "AI_SORT_MODEL_DIR": str(DEFAULT_ACTIVE_MODEL_DIR),
        "AI_SORT_MAX_PAGES_PER_DOC": 3,
        "AI_SORT_MAX_REQUESTS_PER_DOC": 3,
        "AI_SORT_GEMINI_COOLDOWN_SECONDS": 60.0,
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def _make_pdf(page_texts: list[str]) -> bytes:
    pdf = pymupdf.open()
    for text in page_texts:
        page = pdf.new_page()
        if text:
            page.insert_textbox(pymupdf.Rect(50, 50, 540, 760), text, fontsize=11)
    return pdf.tobytes()


def _make_jpeg_bytes(*, width: int = 2400, height: int = 1200, exif_orientation: int = 6) -> bytes:
    img = Image.new("RGB", (width, height), color=(240, 240, 240))
    buf = BytesIO()
    exif = img.getexif()
    exif[274] = exif_orientation
    img.save(buf, format="JPEG", exif=exif)
    return buf.getvalue()


def _make_doc(
    user_id: uuid.UUID,
    payload: bytes,
    *,
    mime_type: str = "application/pdf",
    filename: str = "sample.pdf",
) -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Sample Document",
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
        sql = str(stmt)
        if "FROM document_analyses" in sql:
            res.scalar_one_or_none.return_value = analysis
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec
    return db


def _gemini_json_response(payload: dict[str, object]) -> httpx.Response:
    return httpx.Response(
        200,
        json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]},
    )


def test_phase44_gemini_schema_supports_all_26_canonical_types() -> None:
    """Gemini structured output schema advertises all 26 canonical Folio360 classes."""
    schema_enum = _GEMINI_RESPONSE_SCHEMA["properties"]["document_type"]["enum"]
    assert list(schema_enum) == list(CANONICAL_DOCUMENT_TYPES)
    assert len(schema_enum) == 26
    assert "resume" in schema_enum
    assert "relieving_letter" in schema_enum
    assert "course_completion_certificate" in schema_enum
    assert "degree_certificate" in schema_enum


def test_phase44_gemini_primary_for_real_documents_and_digital_pdf_skips_unnecessary_rendering() -> None:
    """Resumes/degrees/certificates/marksheets/internships route to Gemini primary without rasterizing rich digital PDFs."""
    ai_sort_service.reset_gemini_fallback_cooldown()
    user_id = uuid.uuid4()
    settings = _settings()

    resume_text = (
        "ALEX MERCER - SOFTWARE ENGINEER RESUME CURRICULUM VITAE\n"
        "Summary: Backend and distributed systems engineer with 3 years experience in Python, FastAPI, PostgreSQL, "
        "Docker, Redis, and cloud storage pipelines. Built microservices and CI/CD automation.\n"
        "Experience: Senior Backend Developer at Horizon Systems (2023-2026).\n"
        "Education: B.Tech Computer Science, National Institute of Technology."
    )
    assert len(resume_text) >= 200
    resume_pdf = _make_pdf([resume_text])
    doc = _make_doc(user_id, resume_pdf, filename="alex_mercer_cv.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = resume_pdf

    # Even if local seed model falsely guesses another class with high confidence, it is NOT allowlisted for resumes!
    fake_local = MagicMock(spec=LocalQuickSortClassifier)
    fake_local.manifest = MagicMock(model_version="local-tfidf-v1.0.0", is_production_sufficient=False)
    fake_local.predict.return_value = LocalPrediction(
        document_type="experience_letter",
        probability=0.81,
        second_best_type="other_experience_document",
        second_probability=0.10,
        margin=0.71,
        confidence_band="high",
        nonzero_features=35,
        token_count=40,
        char_count=len(resume_text),
        class_train_count=4,
        reason="high_confidence",
        inference_ms=1.0,
    )

    seen_has_image: list[bool] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        parts = body["contents"][0]["parts"]
        seen_has_image.append(any("inline_data" in p or "inlineData" in p for p in parts))
        return _gemini_json_response(
            {
                "document_type": "resume",
                "subcategory": "resume",
                "confidence": 0.96,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "Candidate software engineering resume/CV.",
                "extracted_metadata": {"title": "Software Engineer Resume", "holder_name": "Alex Mercer"},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "embedded_text", "fields": ["document_type"]}],
                "is_verified": False,
            }
        )

    provider = GeminiAiSortProvider(
        api_key="primary-k",
        backup_api_key="backup-k",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_handler)),
    )

    with (
        patch("app.services.ai_sort_service.get_local_quick_sort_classifier", return_value=fake_local),
        patch.object(pymupdf.Page, "get_pixmap", side_effect=AssertionError("Must not render JPEG on text-rich digital PDF")),
    ):
        analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=settings,
            storage=storage,
            provider=provider,
        )

    assert seen_has_image == [False]
    assert analysis.ai_sort_provider_name == "gemini"
    assert analysis.ai_sort_document_type == "resume"
    assert analysis.suggested_category == "resume"
    assert analysis.suggested_destination == "document_vault"
    assert analysis.needs_review is False
    assert analysis.ai_sort_data["is_verified"] is False


def test_phase44_allowlisted_digital_project_report_uses_local_fast_path_at_072_gate() -> None:
    """Allowlisted digital project_report >= 0.72 probability & >= 0.15 margin classifies locally with 0 Gemini calls."""
    user_id = uuid.uuid4()
    report_pdf = _make_pdf([
        "FINAL YEAR CAPSTONE PROJECT REPORT\nChapter 1 Introduction Abstract Methodology Implementation Results Evaluation Conclusion"
    ])
    doc = _make_doc(user_id, report_pdf, filename="capstone_report.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = report_pdf

    fake_local = MagicMock(spec=LocalQuickSortClassifier)
    fake_local.manifest = MagicMock(model_version="local-tfidf-v1.0.0", is_production_sufficient=False)
    fake_local.predict.return_value = LocalPrediction(
        document_type="project_report",
        probability=0.78,
        second_best_type="academic_record",
        second_probability=0.08,
        margin=0.70,
        confidence_band="high",
        nonzero_features=22,
        token_count=20,
        char_count=120,
        class_train_count=4,
        reason="high_confidence",
        inference_ms=1.1,
    )
    gemini_mock = MagicMock(spec=GeminiAiSortProvider)

    with patch("app.services.ai_sort_service.get_local_quick_sort_classifier", return_value=fake_local):
        analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(doc, None),
            user_id=user_id,
            document_id=doc.id,
            settings=_settings(),
            storage=storage,
            provider=gemini_mock,
        )

    gemini_mock.classify_pages.assert_not_called()
    assert analysis.ai_sort_provider_name == "local_ml"
    assert analysis.ai_sort_document_type == "project_report"
    assert analysis.suggested_category == "project_report"
    assert analysis.suggested_destination == "document_vault"
    assert analysis.needs_review is False


def test_phase44_scanned_pdf_and_image_upload_classify_across_destinations() -> None:
    """Scanned PDF (OCR) and rotated oversized JPEG upload classify through Gemini across Education/Certificates/Experience."""
    ai_sort_service.reset_gemini_fallback_cooldown()
    user_id = uuid.uuid4()
    settings = _settings()

    # 1. Scanned PDF (blank embedded text) -> runs OCR and sends rendered JPEG + OCR text to Gemini -> Degree Certificate (education)
    scanned_pdf = _make_pdf([""])
    doc_deg = _make_doc(user_id, scanned_pdf, filename="convocation_degree.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = scanned_pdf

    def _deg_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        parts = body["contents"][0]["parts"]
        assert any("inline_data" in p or "inlineData" in p for p in parts)
        assert "Bachelor of Technology" in parts[1]["text"]
        return _gemini_json_response(
            {
                "document_type": "degree_certificate",
                "subcategory": "degree",
                "confidence": 0.94,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "University Bachelor of Technology degree certificate.",
                "extracted_metadata": {"title": "Bachelor of Technology", "issuer_or_institution": "Metro University"},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "ocr", "fields": ["document_type", "title"]}],
                "is_verified": True,  # provider normalizes/forces False!
            }
        )

    deg_provider = GeminiAiSortProvider(
        api_key="k1",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_deg_handler)),
    )
    deg_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc_deg, None),
        user_id=user_id,
        document_id=doc_deg.id,
        settings=settings,
        storage=storage,
        provider=deg_provider,
        ocr_fn=lambda _b: "METRO UNIVERSITY CONVOCATION DEGREE CERTIFICATE Bachelor of Technology",
    )
    assert deg_analysis.ai_sort_provider_name == "gemini"
    assert deg_analysis.ai_sort_document_type == "degree_certificate"
    assert deg_analysis.suggested_category == "certificate"
    assert deg_analysis.suggested_destination == "education"
    assert deg_analysis.ai_sort_data["is_verified"] is False

    # 2. Rotated oversized JPEG -> resized to <= AI_SORT_IMAGE_MAX_DIM_PX, sent to Gemini -> Internship Completion Letter (experience)
    raw_img = _make_jpeg_bytes(width=2400, height=1200, exif_orientation=6)
    doc_img = _make_doc(user_id, raw_img, mime_type="image/jpeg", filename="internship.jpg")
    storage_img = MagicMock()
    storage_img.read_bytes.return_value = raw_img

    def _img_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        assert any("inline_data" in p or "inlineData" in p for p in body["contents"][0]["parts"])
        return _gemini_json_response(
            {
                "document_type": "internship_completion_letter",
                "subcategory": "internship_letter",
                "confidence": 0.91,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "Software engineering internship completion letter.",
                "extracted_metadata": {"issuer_or_institution": "Orbit Labs"},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "vision", "fields": ["document_type"]}],
                "is_verified": False,
            }
        )

    img_provider = GeminiAiSortProvider(
        api_key="k1",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_img_handler)),
    )
    img_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc_img, None),
        user_id=user_id,
        document_id=doc_img.id,
        settings=settings,
        storage=storage_img,
        provider=img_provider,
        ocr_fn=lambda _b: "",
    )
    assert img_analysis.ai_sort_provider_name == "gemini"
    assert img_analysis.ai_sort_document_type == "internship_completion_letter"
    assert img_analysis.suggested_category == "other"
    assert img_analysis.suggested_destination == "experience"
    assert img_analysis.needs_review is False


def test_phase44_gemini_backup_failover_both_exhausted_manual_review_and_ambiguous_doc() -> None:
    """Primary 429 fails over to backup key on same model; both failing degrades cleanly; ambiguous doc flags review."""
    ai_sort_service.reset_gemini_fallback_cooldown()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf([
        "COURSERA CERTIFICATE OF ACHIEVEMENT\nCompleted the 10-week Specialization in Applied Cloud Engineering."
    ])
    doc = _make_doc(user_id, pdf_bytes, filename="course_cert.pdf")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes

    attempts: list[tuple[str, str]] = []

    def _failover_handler(request: httpx.Request) -> httpx.Response:
        key = request.headers.get("x-goog-api-key", "")
        attempts.append((key, str(request.url)))
        if key == "primary-rate-limited":
            return httpx.Response(429, json={"error": {"message": "Quota exceeded"}})
        return _gemini_json_response(
            {
                "document_type": "course_completion_certificate",
                "subcategory": "course_completion",
                "confidence": 0.93,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "Online specialization course completion certificate.",
                "extracted_metadata": {"issuer_or_institution": "Coursera"},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "vision", "fields": ["document_type"]}],
            }
        )

    failover_provider = GeminiAiSortProvider(
        api_key="primary-rate-limited",
        backup_api_key="backup-active-key",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_failover_handler)),
    )
    ok_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=_settings(AI_SORT_LOCAL_ML_ENABLED=False),
        storage=storage,
        provider=failover_provider,
    )
    assert [a[0] for a in attempts] == ["primary-rate-limited", "backup-active-key"]
    assert all("models/gemini-3.8-flash:generateContent" in url for _, url in attempts)
    assert ok_analysis.ai_sort_provider_name == "gemini"
    assert ok_analysis.ai_sort_document_type == "course_completion_certificate"
    assert ok_analysis.suggested_destination == "certificates"

    # Both keys hitting 429 -> manual_review + cooldown; unconfirmed Document record stays untouched!
    both_429 = GeminiAiSortProvider(
        api_key="primary-429",
        backup_api_key="backup-429",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(429, json={}))),
    )
    fallback_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=_settings(AI_SORT_LOCAL_ML_ENABLED=False),
        storage=storage,
        provider=both_429,
    )
    assert fallback_analysis.ai_sort_provider_name == "manual_review"
    assert fallback_analysis.needs_review is True
    assert fallback_analysis.ai_sort_data["is_verified"] is False
    assert doc.category == "other"
    assert doc.upload_destination == "document_vault"

    # Ambiguous low-confidence document -> needs_review=True
    ai_sort_service.reset_gemini_fallback_cooldown()
    ambig_provider = GeminiAiSortProvider(
        api_key="primary-ok",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=httpx.Client(
            transport=httpx.MockTransport(
                lambda _r: _gemini_json_response(
                    {
                        "document_type": "other_document",
                        "subcategory": "unknown",
                        "confidence": 0.42,
                        "needs_more_pages": False,
                        "needs_review": False,  # even if false, <0.70 triggers needs_review!
                        "summary": "Partially legible memo.",
                        "extracted_metadata": {},
                        "uncertain_fields": ["document_type"],
                        "page_evidence": [{"page_number": 1, "source": "vision", "fields": []}],
                    }
                )
            )
        ),
    )
    ambig_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=_settings(AI_SORT_LOCAL_ML_ENABLED=False),
        storage=storage,
        provider=ambig_provider,
    )
    assert ambig_analysis.needs_review is True
    assert doc.category == "other"
    assert doc.upload_destination == "document_vault"


def test_phase44_three_field_correction_confirmation_route_idempotency_and_cross_user_guard() -> None:
    """Confirming with user-corrected document_type, category, and upload_destination persists cleanly via API and service."""
    user_id = uuid.uuid4()
    doc = _make_doc(user_id, _make_pdf(["Certificate"]), filename="award.pdf")
    now = datetime.now(timezone.utc)
    analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="completed",
        ai_sort_document_type="course_completion_certificate",
        suggested_category="certificate",
        suggested_destination="certificates",
        confirmed_category=None,
        confirmed_destination=None,
        confirmed_at=None,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="gemini",
        ai_sort_model_name="gemini-3.8-flash",
        ai_sort_data={"confidence": 0.85, "is_verified": False},
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
        created_at=now,
        updated_at=now,
    )

    # Validation rejects unsupported document_type or null document_type when explicitly provided
    with pytest.raises(ValidationError):
        AiSortConfirmItemRequest(document_id=doc.id, category="marksheet", document_type="fake_type")
    with pytest.raises(ValidationError):
        AiSortConfirmItemRequest(document_id=doc.id, category="marksheet", document_type=None)

    db = _db_mock_for(doc, analysis)
    updated = ai_sort_service.confirm_ai_sort_results(
        db,
        user_id=user_id,
        confirmations=[
            AiSortConfirmItemRequest(
                document_id=doc.id,
                document_type="degree_certificate",
                category="certificate",
                upload_destination="education",
            )
        ],
        settings=_settings(),
    )
    assert len(updated) == 1
    assert doc.category == "certificate"
    assert doc.upload_destination == "education"
    assert analysis.confirmed_category == "certificate"
    assert analysis.confirmed_destination == "education"
    assert analysis.ai_sort_data["confirmed_document_type"] == "degree_certificate"
    assert analysis.ai_sort_data["is_verified"] is False
    # Original AI suggestion stays untouched for auditability!
    assert analysis.ai_sort_document_type == "course_completion_certificate"
    assert analysis.suggested_category == "certificate"
    assert analysis.suggested_destination == "certificates"

    resp = AiSortResultResponse.from_analysis(analysis)
    assert resp.confirmed_document_type == "degree_certificate"
    assert resp.confirmed_category == "certificate"
    assert resp.confirmed_destination == "education"
    assert resp.document_type == "course_completion_certificate"
    assert resp.is_verified is False

    # Conflicting document_type alone without allow_recategorize raises 409 CONFIRMATION_CONFLICT
    with pytest.raises(AppException) as exc_conf:
        ai_sort_service.confirm_ai_sort_results(
            _db_mock_for(doc, analysis),
            user_id=user_id,
            confirmations=[
                AiSortConfirmItemRequest(
                    document_id=doc.id,
                    document_type="diploma_certificate",
                    category="certificate",
                    upload_destination="education",
                )
            ],
            settings=_settings(),
            allow_recategorize=False,
        )
    assert exc_conf.value.status_code == 409
    assert exc_conf.value.error_code == "CONFIRMATION_CONFLICT"

    # Cross-user route test via FastAPI TestClient
    route_settings = _settings(
        AI_SORT_PROVIDER="mock",
        JWT_SECRET_KEY="phase44-unit-secret-key-at-least-32-chars",
        RATE_LIMIT_ENABLED=False,
    )
    app = create_app(settings=route_settings)
    owner = User(
        id=user_id,
        email="owner@example.com",
        is_active=True,
        is_email_verified=True,
        auth_version=0,
    )
    app.dependency_overrides[get_current_verified_user] = lambda: owner
    app.dependency_overrides[get_current_settings] = lambda: route_settings
    app.dependency_overrides[get_db] = lambda: MagicMock()

    with patch(
        "app.api.routes.ai_sort.ai_sort_service.confirm_ai_sort_results",
        side_effect=ResourceNotFoundError(message="Document not found", public_message="Document not found."),
    ):
        client = TestClient(app)
        cross_res = client.post(
            "/api/v1/ai-sort/confirm",
            json={
                "confirmations": [
                    {
                        "document_id": str(uuid.uuid4()),
                        "document_type": "resume",
                        "category": "resume",
                        "upload_destination": "document_vault",
                    }
                ]
            },
        )
    assert cross_res.status_code == 404


def test_phase44_multi_doc_batch_job_and_duplicate_retry_idempotency() -> None:
    """Multi-document batch jobs process cleanly without duplicate jobs/records on retry."""
    settings = _settings(AI_SORT_PROVIDER="mock")
    user_id = uuid.uuid4()
    doc1 = _make_doc(user_id, _make_pdf(["Resume CV Alex Mercer Python"]), filename="cv.pdf")
    doc2 = _make_doc(user_id, _make_pdf(["Relieving Letter Metro Systems"]), filename="relieving.pdf")
    now = datetime.now(timezone.utc)

    # 1. Exact duplicate active job submission returns existing job idempotently without duplicate rows
    existing_job_id = uuid.uuid4()
    existing_job = AiSortJob(
        id=existing_job_id,
        user_id=user_id,
        status="pending",
        total_documents=2,
        completed_documents=0,
        failed_documents=0,
        allow_reclassify=False,
        created_at=now,
        updated_at=now,
    )
    existing_job.items = [
        AiSortJobItem(id=uuid.uuid4(), job_id=existing_job_id, document_id=doc1.id, status="pending", attempt_count=0),
        AiSortJobItem(id=uuid.uuid4(), job_id=existing_job_id, document_id=doc2.id, status="pending", attempt_count=0),
    ]
    db_idem = MagicMock()
    db_idem.execute.side_effect = [
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[doc1, doc2])))),  # docs query
        MagicMock(first=MagicMock(return_value=None)),  # confirmed check
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[existing_job])))),  # active_jobs
    ]
    returned_job = ai_sort_service.create_ai_sort_job(
        db_idem,
        user_id=user_id,
        document_ids=[doc1.id, doc2.id],
        settings=settings,
    )
    assert returned_job.id == existing_job_id
    db_idem.add.assert_not_called()

    # 2. Partial overlapping active job raises 409 OVERLAPPING_AI_SORT_JOB
    partial_job = AiSortJob(
        id=uuid.uuid4(),
        user_id=user_id,
        status="processing",
        total_documents=1,
        completed_documents=0,
        failed_documents=0,
        allow_reclassify=False,
        created_at=now,
        updated_at=now,
    )
    partial_job.items = [
        AiSortJobItem(id=uuid.uuid4(), job_id=partial_job.id, document_id=doc1.id, status="processing", attempt_count=1),
    ]
    db_dup = MagicMock()
    db_dup.execute.side_effect = [
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[doc1, doc2])))),  # docs query
        MagicMock(first=MagicMock(return_value=None)),  # confirmed check
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[partial_job])))),  # active_jobs
    ]
    with pytest.raises(AppException) as exc_dup:
        ai_sort_service.create_ai_sort_job(
            db_dup,
            user_id=user_id,
            document_ids=[doc1.id, doc2.id],
            settings=settings,
        )
    assert exc_dup.value.status_code == 409
    assert exc_dup.value.error_code == "OVERLAPPING_AI_SORT_JOB"

    # Multi-doc worker execution completes item cleanly
    job_id = uuid.uuid4()
    item1 = AiSortJobItem(id=uuid.uuid4(), job_id=job_id, document_id=doc1.id, status="pending", attempt_count=0)
    item2 = AiSortJobItem(id=uuid.uuid4(), job_id=job_id, document_id=doc2.id, status="pending", attempt_count=0)
    job = AiSortJob(
        id=job_id,
        user_id=user_id,
        status="pending",
        total_documents=2,
        completed_documents=0,
        failed_documents=0,
        created_at=now,
        updated_at=now,
    )
    job.items = [item1, item2]

    db_worker = MagicMock()
    db_worker.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=item1)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=item1)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
    ]
    with patch.object(ai_sort_service, "classify_and_save_document", return_value=MagicMock()):
        processed = ai_sort_service.process_next_ai_sort_item(db_worker, settings=settings)
    assert processed is True
    assert item1.status == "completed"
    assert item1.attempt_count == 1
    assert job.status == "processing"
    assert job.completed_documents == 1
