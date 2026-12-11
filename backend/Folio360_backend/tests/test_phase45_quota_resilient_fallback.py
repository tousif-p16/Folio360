"""Quota-Resilient Quick Sort fallback tests (all 10 required reliability, security & UI-contract checks)."""

from datetime import datetime, timezone
import hashlib
import json
from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient
import httpx
import pymupdf
import pytest

from app.api.deps.auth import get_current_settings, get_current_verified_user
from app.core.config import Settings
from app.core.exceptions import ResourceNotFoundError
from app.db.session import get_db
from app.main import create_app
from app.models.ai_sort_job import AiSortJob, AiSortJobItem
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.models.user import User
from app.schemas.ai_sort import AiSortConfirmItemRequest, AiSortResultResponse
from app.services import ai_sort_service
from app.services.ai_sort_provider import GeminiAiSortProvider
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
        "AI_SORT_GEMINI_MODEL": "gemini-3.5-flash",
        "AI_SORT_MAX_RETRIES": 3,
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


def _make_doc(
    user_id: uuid.UUID,
    payload: bytes,
    *,
    filename: str = "resume_cv.pdf",
    title: str = "Alex Mercer CV",
) -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title=title,
        original_filename=filename,
        category="other",
        upload_destination="document_vault",
        mime_type="application/pdf",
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


def _gemini_json_response(payload: dict[str, object]) -> httpx.Response:
    return httpx.Response(
        200,
        json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]},
    )


def test_quota_primary_429_switches_cleanly_to_backup_key_without_retries() -> None:
    """1. Primary 429 fails fast and succeeds on backup key with exact 2 calls even when max_retries=3."""
    ai_sort_service.reset_gemini_fallback_cooldown()
    user_id = uuid.uuid4()
    settings = _settings(AI_SORT_MAX_RETRIES=3)
    pdf_bytes = _make_pdf([
        "SEMESTER IV GRADE SHEET\nUniversity of Engineering\nAlgorithms A+, Database Systems A, CGPA 9.15"
    ])
    doc = _make_doc(user_id, pdf_bytes, filename="sem4.pdf", title="Semester 4 Marksheet")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes

    calls: list[str] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        key = request.headers.get("x-goog-api-key", "")
        calls.append(key)
        if key == "primary-key":
            return httpx.Response(429, json={"error": {"message": "Quota exhausted"}})
        return _gemini_json_response(
            {
                "document_type": "semester_marksheet",
                "subcategory": "marksheet",
                "confidence": 0.95,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "Official Semester 4 university marksheet.",
                "extracted_metadata": {"issuer_or_institution": "University of Engineering", "grade_or_score": "9.15"},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "embedded_text", "fields": ["document_type"]}],
            }
        )

    provider = GeminiAiSortProvider(
        api_key="primary-key",
        backup_api_key="backup-key",
        model_name="gemini-3.5-flash",
        max_retries=3,
        http_client=httpx.Client(transport=httpx.MockTransport(_handler)),
    )
    analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=provider,
    )
    assert calls == ["primary-key", "backup-key"]
    assert analysis.ai_sort_provider_name == "gemini"
    assert analysis.ai_sort_document_type == "semester_marksheet"
    assert analysis.suggested_category == "marksheet"
    assert analysis.suggested_destination == "education"
    assert analysis.needs_review is False


def test_quota_both_keys_exhausted_no_retry_loop_preserves_text_and_ignores_untrusted_local_ml() -> None:
    """2, 4, 5. Both keys 429 fail fast (no retry loop), activate cooldown, preserve extracted text, and block untrusted local predictions."""
    ai_sort_service.reset_gemini_fallback_cooldown()
    user_id = uuid.uuid4()
    settings = _settings(AI_SORT_MAX_RETRIES=3, AI_SORT_GEMINI_COOLDOWN_SECONDS=120.0)
    assert settings.AI_SORT_LOCAL_ALLOWED_TYPES == ["project_report"]

    resume_text = (
        "ALEX MERCER CURRICULUM VITAE\n"
        "Senior Backend Engineer specializing in Python, FastAPI, PostgreSQL, and distributed queues.\n"
        "Experience: TechCorp Systems (2023-2026). Education: B.Tech Computer Science."
    )
    pdf1 = _make_pdf([resume_text])
    pdf2 = _make_pdf(["COURSE COMPLETION CERTIFICATE Distributed Cloud Architecture Awarded to Alex Mercer."])
    doc1 = _make_doc(user_id, pdf1, filename="cv.pdf", title="Alex Resume")
    doc2 = _make_doc(user_id, pdf2, filename="cert.pdf", title="Cloud Certificate")

    # Even if local seed model falsely guesses an unallowlisted class at 0.85, manual fallback must NOT surface that guess!
    fake_local = MagicMock(spec=LocalQuickSortClassifier)
    fake_local.manifest = MagicMock(model_version="local-tfidf-v1.0.0", is_production_sufficient=False)
    fake_local.predict.return_value = LocalPrediction(
        document_type="experience_letter",
        probability=0.85,
        second_best_type="appointment_letter",
        second_probability=0.05,
        margin=0.80,
        confidence_band="high",
        nonzero_features=30,
        token_count=28,
        char_count=len(resume_text),
        class_train_count=4,
        reason="high_confidence",
        inference_ms=1.0,
    )

    calls: list[str] = []

    def _both_429(request: httpx.Request) -> httpx.Response:
        calls.append(request.headers.get("x-goog-api-key", ""))
        return httpx.Response(429, json={"error": {"message": "Resource exhausted"}})

    provider = GeminiAiSortProvider(
        api_key="primary-429",
        backup_api_key="backup-429",
        model_name="gemini-3.5-flash",
        max_retries=3,
        http_client=httpx.Client(transport=httpx.MockTransport(_both_429)),
    )

    storage = MagicMock()
    storage.read_bytes.side_effect = [pdf1, pdf2]

    with patch("app.services.ai_sort_service.get_local_quick_sort_classifier", return_value=fake_local):
        # Run doc1 through the worker path -> item settles cleanly on attempt 1 (not stuck in processing/retrying!)
        now = datetime.now(timezone.utc)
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

        added_analyses: list[DocumentAnalysis] = []
        db = MagicMock()
        db.add.side_effect = added_analyses.append
        db.execute.side_effect = [
            # item1 claim
            MagicMock(scalar_one_or_none=MagicMock(return_value=item1)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
            # classify doc1
            MagicMock(scalar_one_or_none=MagicMock(return_value=doc1)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            # finalize item1
            MagicMock(scalar_one_or_none=MagicMock(return_value=item1)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
            # item2 claim
            MagicMock(scalar_one_or_none=MagicMock(return_value=item2)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
            # classify doc2 (during cooldown!)
            MagicMock(scalar_one_or_none=MagicMock(return_value=doc2)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=None)),
            # finalize item2
            MagicMock(scalar_one_or_none=MagicMock(return_value=item2)),
            MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
        ]

        with patch("app.services.ai_sort_provider.time.sleep"):
            assert ai_sort_service.process_next_ai_sort_item(
                db, settings=settings, storage=storage, provider=provider
            ) is True
            assert ai_sort_service.process_next_ai_sort_item(
                db, settings=settings, storage=storage, provider=provider
            ) is True

    # Zero infinite retry loop: max_retries=3 made ONLY 2 calls total (1 primary + 1 backup) on doc1, and 0 calls on doc2!
    assert calls == ["primary-429", "backup-429"]
    assert item1.status == "completed"
    assert item1.attempt_count == 1
    assert item2.status == "completed"
    assert item2.attempt_count == 1
    assert job.status == "completed"
    assert job.completed_documents == 2
    assert len(added_analyses) == 2

    a1, a2 = added_analyses
    assert a1.ai_sort_provider_name == "manual_review"
    assert a1.needs_review is True
    # Untrusted local seed guess MUST NOT leak into manual_review classification
    assert a1.ai_sort_document_type == "other_document"
    assert a1.ai_sort_confidence is None
    assert a1.suggested_category == "other"
    assert a1.suggested_destination == "document_vault"
    # Preserved extracted text & metadata for manual review
    assert "Alex Resume" == a1.ai_sort_data["extracted_metadata"]["document_title"]
    assert "ALEX MERCER CURRICULUM VITAE" in a1.ai_sort_data["extracted_metadata"]["extracted_text_preview"]
    assert a1.ai_sort_data["extracted_metadata"]["extraction_method"] == "embedded_text"
    assert a1.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_quota_exhausted"
    assert a2.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_cooldown_active"
    assert a1.ai_sort_data["is_verified"] is False


def test_provider_timeout_and_503_unavailability_degrade_to_manual_review() -> None:
    """3. Provider timeout & 503 unavailability degrade safely to manual_review and activate brief cooldown."""
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf(["INTERNSHIP COMPLETION LETTER Orbit Analytics completed 12-week software internship."])
    doc = _make_doc(user_id, pdf_bytes, filename="internship.pdf", title="Orbit Internship")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes

    # Timeout case
    ai_sort_service.reset_gemini_fallback_cooldown()

    def _timeout(_r: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    to_provider = GeminiAiSortProvider(
        api_key="p",
        backup_api_key="b",
        model_name="gemini-3.5-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_timeout)),
    )
    to_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=_settings(AI_SORT_MAX_RETRIES=1),
        storage=storage,
        provider=to_provider,
    )
    assert to_analysis.ai_sort_provider_name == "manual_review"
    assert to_analysis.needs_review is True
    assert to_analysis.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_timeout"
    assert "AI processing is temporarily unavailable" in to_analysis.ai_sort_summary
    assert "INTERNSHIP COMPLETION LETTER" in to_analysis.ai_sort_data["extracted_metadata"]["extracted_text_preview"]
    assert ai_sort_service.is_gemini_fallback_in_cooldown() is True

    # 503 unavailability case
    ai_sort_service.reset_gemini_fallback_cooldown()
    unavail_provider = GeminiAiSortProvider(
        api_key="p",
        backup_api_key="b",
        model_name="gemini-3.5-flash",
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(503, json={}))),
    )
    unavail_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=_settings(AI_SORT_MAX_RETRIES=1),
        storage=storage,
        provider=unavail_provider,
    )
    assert unavail_analysis.ai_sort_provider_name == "manual_review"
    assert unavail_analysis.needs_review is True
    assert unavail_analysis.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_unavailable"


def test_manual_review_confirmation_cross_user_guard_and_eligible_local_routing_unchanged() -> None:
    """6, 7, 8, 9, 10. Manual confirmation preserves provenance & is_verified=False; cross-user blocked; eligible local project_report unchanged."""
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf(["Alex Mercer Resume"])
    doc = _make_doc(user_id, pdf_bytes, filename="resume.pdf", title="Alex Resume")
    now = datetime.now(timezone.utc)
    analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="completed",
        ai_sort_document_type="other_document",
        suggested_category="other",
        suggested_destination="document_vault",
        confirmed_category=None,
        confirmed_destination=None,
        confirmed_at=None,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="manual_review",
        ai_sort_model_name="hybrid-manual-review-v1",
        ai_sort_summary="AI processing is temporarily unavailable. You can still review and classify this document manually.",
        ai_sort_data={
            "document_type": "other_document",
            "extracted_metadata": {
                "classification_source": "manual_review",
                "fallback_reason": "gemini_quota_exhausted",
                "extracted_text_preview": "Alex Mercer Resume Python",
            },
            "is_verified": False,
        },
        uncertain_fields=["document_type", "subcategory"],
        ai_sort_uncertain_fields=["document_type", "subcategory"],
        needs_review=True,
        created_at=now,
        updated_at=now,
    )

    db = _db_mock_for(doc, analysis)
    updated = ai_sort_service.confirm_ai_sort_results(
        db,
        user_id=user_id,
        confirmations=[
            AiSortConfirmItemRequest(
                document_id=doc.id,
                document_type="resume",
                category="resume",
                upload_destination="document_vault",
            )
        ],
        settings=_settings(),
    )
    assert len(updated) == 1
    assert doc.category == "resume"
    assert doc.upload_destination == "document_vault"
    assert analysis.confirmed_category == "resume"
    assert analysis.confirmed_destination == "document_vault"
    assert analysis.ai_sort_provider_name == "manual_review"
    assert analysis.ai_sort_document_type == "other_document"
    assert analysis.suggested_category == "other"
    assert analysis.ai_sort_data["confirmed_document_type"] == "resume"
    assert analysis.ai_sort_data["classification_confirmation_mode"] == "manual"
    assert analysis.ai_sort_data["extracted_metadata"]["extracted_text_preview"] == "Alex Mercer Resume Python"
    assert analysis.ai_sort_data["is_verified"] is False
    db.add.assert_not_called()

    resp = AiSortResultResponse.from_analysis(analysis)
    assert resp.provider_name == "manual_review"
    assert resp.confirmed_document_type == "resume"
    assert resp.is_verified is False

    # 8. Cross-user access blocked on jobs, results, and confirm
    route_settings = _settings(
        AI_SORT_PROVIDER="mock",
        JWT_SECRET_KEY="phase45-unit-secret-key-at-least-32-chars",
        RATE_LIMIT_ENABLED=False,
    )
    app = create_app(settings=route_settings)
    attacker = User(
        id=uuid.uuid4(),
        email="attacker@example.com",
        is_active=True,
        is_email_verified=True,
        auth_version=0,
    )
    app.dependency_overrides[get_current_verified_user] = lambda: attacker
    app.dependency_overrides[get_current_settings] = lambda: route_settings
    db_nf = MagicMock()
    db_nf.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
    app.dependency_overrides[get_db] = lambda: db_nf

    client = TestClient(app)
    assert client.get(f"/api/v1/ai-sort/jobs/{uuid.uuid4()}").status_code == 404
    assert client.get(f"/api/v1/ai-sort/documents/{doc.id}").status_code == 404
    with patch(
        "app.api.routes.ai_sort.ai_sort_service.confirm_ai_sort_results",
        side_effect=ResourceNotFoundError(message="Document not found", public_message="Document not found."),
    ):
        assert (
            client.post(
                "/api/v1/ai-sort/confirm",
                json={"confirmations": [{"document_id": str(doc.id), "category": "resume"}]},
            ).status_code
            == 404
        )

    # 10. Eligible digital project_report >= 0.72 prob still routes locally with 0 Gemini calls
    ai_sort_service.reset_gemini_fallback_cooldown()
    report_pdf = _make_pdf(["CAPSTONE PROJECT REPORT Methodology Architecture Experimental Results Conclusion"])
    report_doc = _make_doc(user_id, report_pdf, filename="report.pdf", title="Capstone Project")
    storage_rep = MagicMock()
    storage_rep.read_bytes.return_value = report_pdf
    gemini_unused = MagicMock(spec=GeminiAiSortProvider)
    local_ok = MagicMock(spec=LocalQuickSortClassifier)
    local_ok.manifest = MagicMock(model_version="local-tfidf-v1.0.0", is_production_sufficient=False)
    local_ok.predict.return_value = LocalPrediction(
        document_type="project_report",
        probability=0.79,
        second_best_type="academic_record",
        second_probability=0.10,
        margin=0.69,
        confidence_band="high",
        nonzero_features=20,
        token_count=18,
        char_count=90,
        class_train_count=4,
        reason="high_confidence",
        inference_ms=0.9,
    )
    with patch("app.services.ai_sort_service.get_local_quick_sort_classifier", return_value=local_ok):
        rep_analysis = ai_sort_service.classify_and_save_document(
            _db_mock_for(report_doc, None),
            user_id=user_id,
            document_id=report_doc.id,
            settings=_settings(),
            storage=storage_rep,
            provider=gemini_unused,
        )
    gemini_unused.classify_pages.assert_not_called()
    assert rep_analysis.ai_sort_provider_name == "local_ml"
    assert rep_analysis.ai_sort_document_type == "project_report"
    assert rep_analysis.suggested_category == "project_report"


def test_multi_backup_gemini_key_chain_failover_and_config_parsing() -> None:
    """When primary and backup #1 quotas exhaust, failover sequentially tries additional backup keys."""
    from app.core.logging import sanitize_log_text
    from app.services.ai_sort_provider import build_ai_sort_provider

    # Both CSV string and JSON array string parse into SecretStr list without exposing secret material
    csv_settings = _settings(
        AI_SORT_GEMINI_API_KEY="primary-k1",
        AI_SORT_GEMINI_BACKUP_API_KEY="backup-k2",
        AI_SORT_GEMINI_BACKUP_API_KEYS="backup-k3, backup-k4, backup-k5, backup-k2",
    )
    json_settings = _settings(
        AI_SORT_GEMINI_API_KEY="primary-k1",
        AI_SORT_GEMINI_BACKUP_API_KEY="backup-k2",
        AI_SORT_GEMINI_BACKUP_API_KEYS='["backup-k3","backup-k4","backup-k5"]',
    )
    assert [s.get_secret_value() for s in csv_settings.AI_SORT_GEMINI_BACKUP_API_KEYS] == [
        "backup-k3",
        "backup-k4",
        "backup-k5",
        "backup-k2",
    ]
    assert [s.get_secret_value() for s in json_settings.AI_SORT_GEMINI_BACKUP_API_KEYS] == [
        "backup-k3",
        "backup-k4",
        "backup-k5",
    ]
    built = build_ai_sort_provider(csv_settings)
    assert isinstance(built, GeminiAiSortProvider)
    assert built._all_api_keys == ("primary-k1", "backup-k2", "backup-k3", "backup-k4", "backup-k5")
    assert sanitize_log_text("AI_SORT_GEMINI_BACKUP_API_KEYS=secretA,secretB") == "AI_SORT_GEMINI_BACKUP_API_KEYS=[REDACTED]"

    # Case A: Keys 1, 2, and 3 hit HTTP 429; key 4 succeeds using same model without cooldown
    ai_sort_service.reset_gemini_fallback_cooldown()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf([
        "SEMESTER V MARKSHEET\nNorthbridge University\nOperating Systems A, Databases A+, SGPA 9.10"
    ])
    doc = _make_doc(user_id, pdf_bytes, filename="sem5.pdf", title="Sem 5 Marksheet")
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes
    attempted_keys: list[str] = []

    def _handler_k4_succeeds(request: httpx.Request) -> httpx.Response:
        key = request.headers.get("x-goog-api-key", "")
        attempted_keys.append(key)
        if key in {"primary-k1", "backup-k2", "backup-k3"}:
            return httpx.Response(429, json={"error": {"message": "Quota exhausted"}})
        return _gemini_json_response(
            {
                "document_type": "semester_marksheet",
                "subcategory": "marksheet",
                "confidence": 0.96,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "Official Semester 5 marksheet.",
                "extracted_metadata": {"issuer_or_institution": "Northbridge University"},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "embedded_text", "fields": ["document_type"]}],
            }
        )

    provider_k4 = GeminiAiSortProvider(
        api_key="primary-k1",
        backup_api_key="backup-k2",
        backup_api_keys=["backup-k3", "backup-k4", "backup-k5"],
        model_name="gemini-3.5-flash",
        max_retries=3,
        http_client=httpx.Client(transport=httpx.MockTransport(_handler_k4_succeeds)),
    )
    analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=csv_settings,
        storage=storage,
        provider=provider_k4,
    )
    assert attempted_keys == ["primary-k1", "backup-k2", "backup-k3", "backup-k4"]
    assert analysis.ai_sort_status == "completed"
    assert analysis.ai_sort_provider_name == "gemini"
    assert analysis.ai_sort_model_name == "gemini-3.5-flash"
    assert not ai_sort_service.is_gemini_fallback_in_cooldown()

    # Case B: All 5 keys return 429 -> all 5 tried exactly once (fail-fast), cooldown activates, manual review
    ai_sort_service.reset_gemini_fallback_cooldown()
    exhausted_calls: list[str] = []

    def _handler_all_429(request: httpx.Request) -> httpx.Response:
        exhausted_calls.append(request.headers.get("x-goog-api-key", ""))
        return httpx.Response(429, json={"error": {"message": "Quota exhausted"}})

    provider_exhausted = GeminiAiSortProvider(
        api_key="primary-k1",
        backup_api_key="backup-k2",
        backup_api_keys=["backup-k3", "backup-k4", "backup-k5"],
        model_name="gemini-3.5-flash",
        max_retries=3,
        http_client=httpx.Client(transport=httpx.MockTransport(_handler_all_429)),
    )
    manual_analysis = ai_sort_service.classify_and_save_document(
        _db_mock_for(doc, None),
        user_id=user_id,
        document_id=doc.id,
        settings=csv_settings,
        storage=storage,
        provider=provider_exhausted,
    )
    assert exhausted_calls == ["primary-k1", "backup-k2", "backup-k3", "backup-k4", "backup-k5"]
    assert manual_analysis.ai_sort_provider_name == "manual_review"
    assert manual_analysis.needs_review is True
    assert manual_analysis.ai_sort_data["extracted_metadata"]["fallback_reason"] == "gemini_quota_exhausted"
    assert ai_sort_service.is_gemini_fallback_in_cooldown()


def test_fail_fast_across_keys_on_timeout_503_and_403_health_tracker(monkeypatch: pytest.MonkeyPatch) -> None:
    """When backup keys remain, 503 and ReadTimeout fail fast (1 attempt/key) and 403 slots are skipped."""
    from app.services import ai_sort_provider as provider_mod
    from app.services.ai_sort_provider import PreparedPage, reset_gemini_key_slot_health

    ai_sort_service.reset_gemini_fallback_cooldown()
    reset_gemini_key_slot_health()

    calls: list[str] = []

    def _fast_fail_handler(request: httpx.Request) -> httpx.Response:
        k = request.headers.get("x-goog-api-key", "")
        calls.append(k)
        if k == "k1-timeout":
            raise httpx.ReadTimeout("slow slot 1")
        if k == "k2-503":
            return httpx.Response(503, json={"error": {"message": "high demand"}})
        if k == "k3-403":
            return httpx.Response(403, json={"error": {"message": "free tier unavailable"}})
        return _gemini_json_response(
            {
                "document_type": "course_completion_certificate",
                "subcategory": "course_completion",
                "confidence": 0.97,
                "needs_more_pages": False,
                "needs_review": False,
                "summary": "Certificate.",
                "extracted_metadata": {},
                "uncertain_fields": [],
                "page_evidence": [{"page_number": 1, "source": "embedded_text", "fields": ["document_type"]}],
            }
        )

    # 1. Fail-fast verification with max_retries=3: each failing key is tried ONCE (no 3x retry stall!)
    provider = GeminiAiSortProvider(
        api_key="k1-timeout",
        backup_api_key="k2-503",
        backup_api_keys=["k3-403", "k4-healthy"],
        model_name="gemini-3.5-flash-lite",
        max_retries=3,
        http_client=httpx.Client(transport=httpx.MockTransport(_fast_fail_handler)),
    )
    out = provider.classify_pages(
        pages=[PreparedPage(1, None, "Certificate of Completion", "embedded_text")],
        filename="cert.pdf",
        mime_type="application/pdf",
        total_pages=1,
    )
    assert out.document_type == "course_completion_certificate"
    assert calls == ["k1-timeout", "k2-503", "k3-403", "k4-healthy"]

    # 2. Health tracker promotes healthy slot & skips 403 slot across requests when using shared client
    calls.clear()
    fake_shared = httpx.Client(transport=httpx.MockTransport(_fast_fail_handler))
    monkeypatch.setattr(provider_mod, "get_shared_http_client", lambda _s=None: fake_shared)
    shared_provider = GeminiAiSortProvider(
        api_key="k1-timeout",
        backup_api_key="k2-503",
        backup_api_keys=["k3-403", "k4-healthy"],
        model_name="gemini-3.5-flash-lite",
        max_retries=3,
    )
    try:
        shared_provider.classify_pages(
            pages=[PreparedPage(1, None, "Certificate 1", "embedded_text")],
            filename="c1.pdf",
            mime_type="application/pdf",
            total_pages=1,
        )
        assert calls == ["k1-timeout", "k2-503", "k3-403", "k4-healthy"]

        calls.clear()
        shared_provider.classify_pages(
            pages=[PreparedPage(1, None, "Certificate 2", "embedded_text")],
            filename="c2.pdf",
            mime_type="application/pdf",
            total_pages=1,
        )
        # Second request jumps straight to healthy slot 4 in ONE call!
        assert calls == ["k4-healthy"]
    finally:
        fake_shared.close()
        reset_gemini_key_slot_health()

