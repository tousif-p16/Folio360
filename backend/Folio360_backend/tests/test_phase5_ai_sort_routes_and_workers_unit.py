"""Phase 5 unit tests: TestClient API routes, Stage 6 coexistence, worker fencing, overlap, and confirmation protection."""

from datetime import datetime, timezone
import hashlib
from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient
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
from app.schemas.ai_sort import AiSortConfirmItemRequest, AiSortResultResponse
from app.schemas.document_analysis import DocumentAnalysisResponse
from app.services import ai_sort_service, document_analysis_service
from app.services.ai_analyzer_provider import (
    AIProviderOutputError,
    AIProviderTimeoutError,
    MockDocumentAnalyzer,
)
from app.services.ai_sort_provider import MockAiSortProvider


def _make_pdf(text: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    return doc.tobytes()


def _settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "JWT_SECRET_KEY": "phase5-unit-secret-key-at-least-32-chars",
        "RATE_LIMIT_ENABLED": True,
        "AI_ANALYZER_PROVIDER": "mock",
        "AI_ANALYZER_PROCESSING_MODE": "inline",
        "AI_SORT_PROVIDER": "mock",
        "AI_SORT_MAX_PAGES_PER_DOC": 3,
        "AI_SORT_MAX_REQUESTS_PER_DOC": 3,
        "AI_SORT_BATCH_MAX_DOCS": 20,
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def _user(*, verified: bool = True) -> User:
    return User(
        id=uuid.uuid4(),
        email="student@folio360.test",
        is_active=True,
        is_email_verified=verified,
        auth_version=0,
    )


def _doc(user_id: uuid.UUID, payload: bytes, *, filename: str = "doc.pdf") -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Doc",
        original_filename=filename,
        category="other",
        mime_type="application/pdf",
        size_bytes=len(payload),
        page_count=1,
        sha256=hashlib.sha256(payload).hexdigest(),
        storage_backend="local",
        storage_key=f"trusted/{user_id}/{doc_id}",
        storage_state="trusted",
        primary_provider="local",
        processing_status="ready",
        is_deleted=False,
    )


def test_phase5_stage6_and_ai_sort_coexistence_preserves_both_pipelines() -> None:
    """Running AI Sort and Stage 6 on the same document leaves both payloads intact without 500 validation errors."""
    settings = _settings()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf("Official University Transcript Computer Science Grade A")
    doc = _doc(user_id, pdf_bytes, filename="transcript.pdf")

    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes

    # 1. Run AI Sort first -> populates ai_sort_* while Stage 6 remains pending (attempts=0)
    analysis_holder: list[DocumentAnalysis] = []

    def _add_analysis(obj: object) -> None:
        if isinstance(obj, DocumentAnalysis):
            obj.created_at = obj.created_at or datetime.now(timezone.utc)
            obj.updated_at = obj.updated_at or datetime.now(timezone.utc)
            analysis_holder.append(obj)

    db = MagicMock()
    db.add.side_effect = _add_analysis
    db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),  # doc in classify
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # existing_check
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # locked analysis
    ]
    ai_sort_res = ai_sort_service.classify_and_save_document(
        db,
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=MockAiSortProvider(),
    )
    assert ai_sort_res.ai_sort_status == "completed"
    assert ai_sort_res.ai_sort_document_type == "academic_transcript"
    assert ai_sort_res.suggested_destination == "education"
    assert ai_sort_res.suggested_category == "marksheet"
    assert ai_sort_res.status == "pending"
    assert ai_sort_res.attempts == 0
    assert ai_sort_res.extracted_data is None

    # Stage 6 get_document_analysis treats AI-Sort-only row as not-yet-run (404 ANALYSIS_NOT_FOUND)
    db_s6_get = MagicMock()
    db_s6_get.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=ai_sort_res)),
    ]
    with pytest.raises(ResourceNotFoundError) as exc_nf:
        document_analysis_service.get_document_analysis(db_s6_get, user_id=user_id, document_id=doc.id)
    assert exc_nf.value.error_code == "ANALYSIS_NOT_FOUND"

    # 2. Now run Stage 6 request_document_analysis -> adopts row cleanly without touching ai_sort_*!
    db_s6_req = MagicMock()
    db_s6_req.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),        # _get_owned_document
        MagicMock(scalar_one_or_none=MagicMock(return_value=ai_sort_res)),  # existing check
        MagicMock(scalar_one_or_none=MagicMock(return_value=ai_sort_res)),  # lock in process
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),        # doc in process
        MagicMock(scalar_one_or_none=MagicMock(return_value=ai_sort_res)),  # completed lock
        MagicMock(scalar_one_or_none=MagicMock(return_value=ai_sort_res)),  # refresh select
    ]
    stage6_res = document_analysis_service.request_document_analysis(
        db_s6_req,
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=MockDocumentAnalyzer(),
    )
    # Both Stage 6 AND AI Sort response schemas serialize with zero ValidationError!
    s6_dto = DocumentAnalysisResponse.model_validate(stage6_res, from_attributes=True)
    ai_dto = AiSortResultResponse.from_analysis(stage6_res)
    assert s6_dto.status == "completed"
    assert s6_dto.extracted_data is not None
    assert ai_dto.status == "completed"
    assert ai_dto.document_type == "academic_transcript"
    assert ai_dto.suggested_destination == "education"
    assert ai_dto.suggested_category == "marksheet"


def test_phase5_worker_stale_fencing_retry_exhaustion_and_overlapping_jobs() -> None:
    """Verify attempt fencing discards stale completion, transient retries exhaust cleanly, and overlapping batches are blocked."""
    settings = _settings()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf("Offer Letter Internship")
    doc = _doc(user_id, pdf_bytes, filename="offer.pdf")

    # 1. Overlapping batch protection: existing job has [doc.id, other_id], new request has [doc.id] -> 409 OVERLAPPING_AI_SORT_JOB
    other_id = uuid.uuid4()
    active_job = AiSortJob(id=uuid.uuid4(), user_id=user_id, status="processing", total_documents=2)
    active_job.items = [
        AiSortJobItem(id=uuid.uuid4(), job_id=active_job.id, document_id=doc.id, status="processing"),
        AiSortJobItem(id=uuid.uuid4(), job_id=active_job.id, document_id=other_id, status="pending"),
    ]
    db_ov = MagicMock()
    db_ov.execute.side_effect = [
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[doc])))),
        MagicMock(first=MagicMock(return_value=None)),  # already_confirmed
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[active_job])))),
    ]
    with pytest.raises(AppException) as exc_ov:
        ai_sort_service.create_ai_sort_job(db_ov, user_id=user_id, document_ids=[doc.id], settings=settings)
    assert exc_ov.value.status_code == 409
    assert exc_ov.value.error_code == "OVERLAPPING_AI_SORT_JOB"

    # 2. Stale worker fencing: claimed attempt=1, but DB now shows attempt=2 (reclaimed by recovery) -> discard write
    item = AiSortJobItem(id=uuid.uuid4(), job_id=active_job.id, document_id=doc.id, status="pending", attempt_count=0)
    reclaimed_item = AiSortJobItem(id=item.id, job_id=active_job.id, document_id=doc.id, status="processing", attempt_count=2)

    db_fence = MagicMock()
    db_fence.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=item)),          # claim
        MagicMock(scalar_one_or_none=MagicMock(return_value=active_job)),    # job lock
        MagicMock(scalar_one_or_none=MagicMock(return_value=reclaimed_item)),  # final lock sees newer attempt=2
    ]
    with patch.object(ai_sort_service, "classify_and_save_document", return_value=MagicMock()) as mock_classify:
        assert ai_sort_service.process_next_ai_sort_item(db_fence, settings=settings) is True
    assert mock_classify.call_args.kwargs["commit"] is False
    assert reclaimed_item.attempt_count == 2  # untouched!
    db_fence.rollback.assert_called_once()

    # 3. Retry exhaustion: transient AIProviderTimeoutError on attempt 3/3 marks item & job failed
    item_ex = AiSortJobItem(id=uuid.uuid4(), job_id=active_job.id, document_id=doc.id, status="retrying", attempt_count=2)
    job_ex = AiSortJob(id=active_job.id, user_id=user_id, status="processing", total_documents=1, completed_documents=0, failed_documents=0)
    job_ex.items = [item_ex]
    db_ex = MagicMock()
    db_ex.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=item_ex)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job_ex)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=item_ex)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job_ex)),
    ]
    with patch.object(ai_sort_service, "classify_and_save_document", side_effect=AIProviderTimeoutError("timeout")):
        assert ai_sort_service.process_next_ai_sort_item(db_ex, settings=settings, max_attempts=3) is True
    assert item_ex.status == "failed"
    assert item_ex.attempt_count == 3
    assert job_ex.status == "failed"
    assert job_ex.failed_documents == 1

    # 4. Non-transient AIProviderOutputError marks failed immediately even on attempt 1
    item_bad = AiSortJobItem(id=uuid.uuid4(), job_id=active_job.id, document_id=doc.id, status="pending", attempt_count=0)
    job_bad = AiSortJob(id=active_job.id, user_id=user_id, status="pending", total_documents=1, completed_documents=0, failed_documents=0)
    job_bad.items = [item_bad]
    db_bad = MagicMock()
    db_bad.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=item_bad)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job_bad)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=item_bad)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job_bad)),
    ]
    with patch.object(ai_sort_service, "classify_and_save_document", side_effect=AIProviderOutputError("bad json")):
        assert ai_sort_service.process_next_ai_sort_item(db_bad, settings=settings, max_attempts=3) is True
    assert item_bad.status == "failed"
    assert item_bad.attempt_count == 1
    assert job_bad.status == "failed"


def test_phase5_confirmed_classification_protection_and_explicit_recategorize() -> None:
    """Re-running AI Sort blocks unless allow_reclassify=True, preserves confirmed_at, and requires allow_recategorize=True to overwrite."""
    settings = _settings()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf("Certificate of Completion")
    doc = _doc(user_id, pdf_bytes, filename="cert.pdf")
    doc.category = "certificate"
    confirmed_ts = datetime(2026, 12, 1, tzinfo=timezone.utc)
    analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="completed",
        ai_sort_document_type="certificate",
        suggested_category="certificate",
        confirmed_category="certificate",
        confirmed_at=confirmed_ts,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="mock",
        ai_sort_model_name="mock-v1",
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
        created_at=confirmed_ts,
        updated_at=confirmed_ts,
    )

    # Blocked without allow_reclassify=True
    db_blk = MagicMock()
    db_blk.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]
    with pytest.raises(AppException) as exc_blk:
        ai_sort_service.classify_and_save_document(
            db_blk,
            user_id=user_id,
            document_id=doc.id,
            settings=settings,
            allow_reclassify=False,
        )
    assert exc_blk.value.status_code == 409
    assert exc_blk.value.error_code == "ALREADY_CONFIRMED"

    # With allow_reclassify=True: preserves confirmed_category and confirmed_at intact!
    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes
    db_rec = MagicMock()
    db_rec.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]
    updated = ai_sort_service.classify_and_save_document(
        db_rec,
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=MockAiSortProvider(),
        allow_reclassify=True,
    )
    assert updated.confirmed_category == "certificate"
    assert updated.confirmed_at == confirmed_ts

    # Explicit recategorization succeeds ONLY with allow_recategorize=True, keeping is_verified=False
    db_cat = MagicMock()
    db_cat.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]
    res = ai_sort_service.confirm_ai_sort_results(
        db_cat,
        user_id=user_id,
        confirmations=[AiSortConfirmItemRequest(document_id=doc.id, category="other")],
        settings=settings,
        allow_recategorize=True,
    )
    assert doc.category == "other"
    assert res[0].confirmed_category == "other"
    assert res[0].confirmed_at is not None
    assert AiSortResultResponse.from_analysis(res[0]).is_verified is False


def test_phase5_api_routes_auth_ownership_and_rate_limiting() -> None:
    """Exercise /api/v1/ai-sort/* via FastAPI TestClient for auth, ownership, contracts, and rate limits."""
    settings = _settings(RATE_LIMIT_ENABLED=True)
    app = create_app(settings=settings)
    user = _user(verified=True)
    doc_id = uuid.uuid4()
    job_id = uuid.uuid4()
    now = datetime.now(timezone.utc)

    fake_job = AiSortJob(
        id=job_id,
        user_id=user.id,
        status="pending",
        total_documents=1,
        completed_documents=0,
        failed_documents=0,
        allow_reclassify=False,
        created_at=now,
        updated_at=now,
        items=[
            AiSortJobItem(
                id=uuid.uuid4(),
                job_id=job_id,
                document_id=doc_id,
                status="pending",
                attempt_count=0,
                created_at=now,
                updated_at=now,
            )
        ],
    )

    # 1. Unauthenticated request rejected (401)
    app.dependency_overrides[get_db] = lambda: MagicMock()
    app.dependency_overrides[get_current_settings] = lambda: settings
    try:
        with TestClient(app) as client:
            unauth_resp = client.post("/api/v1/ai-sort/jobs", json={"document_ids": [str(doc_id)]})
            assert unauth_resp.status_code == 401

        # 2. Unverified user cannot bypass get_current_verified_user without override -> check verified user flow
        app.dependency_overrides[get_current_verified_user] = lambda: user
        with TestClient(app) as client:
            # First unauthenticated call already counted 1 hit on this fallback IP bucket; 9 remaining before 429
            with patch.object(ai_sort_service, "create_ai_sort_job", return_value=fake_job):
                for _ in range(9):
                    r = client.post("/api/v1/ai-sort/jobs", json={"document_ids": [str(doc_id)]})
                    assert r.status_code == 201
                    assert r.json()["total_documents"] == 1
                # Next request within 900s hits rate limiter (429)
                rl = client.post("/api/v1/ai-sort/jobs", json={"document_ids": [str(doc_id)]})
                assert rl.status_code == 429

            with patch.object(ai_sort_service, "get_ai_sort_job", return_value=fake_job):
                get_r = client.get(f"/api/v1/ai-sort/jobs/{job_id}")
                assert get_r.status_code == 200
                assert get_r.json()["id"] == str(job_id)

            fake_analysis = DocumentAnalysis(
                id=uuid.uuid4(),
                document_id=doc_id,
                user_id=user.id,
                status="pending",
                provider_name="none",
                model_name="none",
                ai_sort_status="completed",
                ai_sort_document_type="certificate",
                ai_sort_provider_name="mock",
                ai_sort_model_name="mock-v1",
                ai_sort_summary="Cert summary.",
                ai_sort_data={"document_type": "certificate", "is_verified": False},
                suggested_category="certificate",
                subcategory="course_completion",
                pages_inspected=1,
                needs_review=False,
                uncertain_fields=[],
                ai_sort_uncertain_fields=[],
                created_at=now,
                updated_at=now,
                ai_sort_completed_at=now,
            )
            with patch.object(ai_sort_service, "get_ai_sort_result", return_value=fake_analysis):
                res_r = client.get(f"/api/v1/ai-sort/documents/{doc_id}")
                assert res_r.status_code == 200
                body = res_r.json()
                assert body["document_type"] == "certificate"
                assert body["suggested_category"] == "certificate"
                assert body["is_verified"] is False

            with patch.object(ai_sort_service, "confirm_ai_sort_results", return_value=[fake_analysis]):
                conf_r = client.post(
                    "/api/v1/ai-sort/confirm",
                    json={"confirmations": [{"document_id": str(doc_id), "category": "certificate"}]},
                )
                assert conf_r.status_code == 200
                assert conf_r.json()[0]["is_verified"] is False
    finally:
        app.dependency_overrides.clear()


def test_phase5_cancel_ai_sort_job_marks_pending_failed_and_preserves_completed() -> None:
    """cancel_ai_sort_job cancels active/pending/retrying items while leaving completed items intact."""
    user_id = uuid.uuid4()
    job_id = uuid.uuid4()
    now = datetime.now(timezone.utc)
    completed_item = AiSortJobItem(
        id=uuid.uuid4(),
        job_id=job_id,
        document_id=uuid.uuid4(),
        status="completed",
        attempt_count=1,
        created_at=now,
        updated_at=now,
    )
    pending_item = AiSortJobItem(
        id=uuid.uuid4(),
        job_id=job_id,
        document_id=uuid.uuid4(),
        status="processing",
        attempt_count=1,
        locked_at=now,
        created_at=now,
        updated_at=now,
    )
    job = AiSortJob(
        id=job_id,
        user_id=user_id,
        status="processing",
        allow_reclassify=False,
        total_documents=2,
        completed_documents=1,
        failed_documents=0,
        created_at=now,
        updated_at=now,
    )
    job.items = [completed_item, pending_item]

    db = MagicMock()
    db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=job)),
    ]
    out = ai_sort_service.cancel_ai_sort_job(db, user_id=user_id, job_id=job_id)
    assert out is job
    assert completed_item.status == "completed"
    assert pending_item.status == "failed"
    assert pending_item.locked_at is None
    assert pending_item.last_error == "Cancelled by user"
    assert job.status == "partial_failure"
    assert job.error_message == "Cancelled by user"
    db.commit.assert_called_once()
