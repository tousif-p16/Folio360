"""Phase 4 unit tests for isolated AI Sort provider, preprocessing, adaptive loop, jobs, and confirmation."""

from datetime import datetime, timedelta, timezone
import hashlib
from io import BytesIO
import json
from unittest.mock import MagicMock
import uuid

import httpx
from PIL import Image
import pymupdf
import pytest

from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError
from app.models.ai_sort_job import AiSortJob, AiSortJobItem
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.schemas.ai_sort import (
    AiSortConfirmItemRequest,
    map_ai_type_to_vault_category,
)
from app.services import ai_sort_service
from app.services.ai_analyzer_provider import (
    AIAnalyzerConfigError,
    AIProviderOutputError,
    AIProviderRateLimitError,
    AIProviderTimeoutError,
    AIProviderUnavailableError,
)
from app.services.ai_sort_provider import (
    GeminiAiSortProvider,
    MockAiSortProvider,
    PreparedPage,
    build_ai_sort_provider,
)
from app.services.document_preprocessor import (
    get_pdf_page_count,
    prepare_image_document,
    prepare_pdf_page,
)


def _make_pdf_bytes(page_texts: list[str]) -> bytes:
    doc = pymupdf.open()
    for text in page_texts:
        page = doc.new_page()
        if text:
            page.insert_text((72, 72), text)
    return doc.tobytes()


def _make_jpeg_bytes(width: int = 2400, height: int = 1200) -> bytes:
    img = Image.new("RGB", (width, height), color=(240, 240, 240))
    buf = BytesIO()
    img.save(buf, format="JPEG")
    return buf.getvalue()


def _ai_sort_settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "AI_SORT_PROVIDER": "mock",
        "AI_SORT_MAX_PAGES_PER_DOC": 3,
        "AI_SORT_MAX_REQUESTS_PER_DOC": 3,
        "AI_SORT_BATCH_MAX_DOCS": 20,
        "AI_SORT_IMAGE_MAX_DIM_PX": 1200,
        "AI_SORT_IMAGE_JPEG_QUALITY": 80,
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def _make_doc(user_id: uuid.UUID, payload: bytes, *, mime_type: str = "application/pdf", filename: str = "doc.pdf") -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Original Doc",
        original_filename=filename,
        category="other",
        mime_type=mime_type,
        size_bytes=len(payload),
        page_count=None,
        sha256=hashlib.sha256(payload).hexdigest(),
        storage_backend="s3",
        storage_key=f"trusted/{user_id}/{doc_id}",
        storage_state="trusted",
        primary_provider="b2",
        primary_bucket="b2-primary",
        processing_status="ready",
        is_deleted=False,
    )


def test_phase4_provider_isolation_never_falls_back_to_ai_analyzer_key() -> None:
    """build_ai_sort_provider never uses AI_ANALYZER_API_KEY and fails closed when unconfigured."""
    settings = _ai_sort_settings(
        AI_SORT_PROVIDER="gemini",
        AI_SORT_GEMINI_API_KEY=None,
        AI_ANALYZER_PROVIDER="gemini",
        AI_ANALYZER_API_KEY="existing-analyzer-key",
    )
    with pytest.raises(AIAnalyzerConfigError):
        build_ai_sort_provider(settings)

    configured = _ai_sort_settings(
        AI_SORT_PROVIDER="gemini",
        AI_SORT_GEMINI_API_KEY="isolated-ai-sort-key",
        AI_SORT_GEMINI_MODEL="gemini-3.8-flash",
    )
    provider = build_ai_sort_provider(configured)
    assert isinstance(provider, GeminiAiSortProvider)
    assert provider.model_name == "gemini-3.8-flash"


def test_phase4_gemini_provider_parsing_and_error_mapping() -> None:
    """GeminiAiSortProvider sends x-goog-api-key, parses structured JSON, and maps errors."""
    captured_headers: dict[str, str] = {}

    def _handler(request: httpx.Request) -> httpx.Response:
        captured_headers.update(dict(request.headers))
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "document_type": "professional",
                                            "subcategory": "offer_letter",
                                            "confidence": 0.91,
                                            "needs_more_pages": False,
                                            "needs_review": False,
                                            "summary": "Employment offer letter.",
                                            "extracted_metadata": {"issuer_or_institution": "Acme Corp", "issue_date": None},
                                            "uncertain_fields": [],
                                            "page_evidence": [{"page_number": 1, "source": "embedded_text", "fields": ["document_type"]}],
                                            "is_verified": True,  # must be forced False
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    client = httpx.Client(transport=httpx.MockTransport(_handler))
    provider = GeminiAiSortProvider(
        api_key="ai-sort-secret-key",
        model_name="gemini-3.8-flash",
        http_client=client,
    )
    out = provider.classify_pages(
        pages=[PreparedPage(page_number=1, image_jpeg_bytes=b"jpeg", extracted_text="Offer Letter", text_source="embedded_text")],
        filename="offer.pdf",
        mime_type="application/pdf",
        total_pages=1,
    )
    assert captured_headers["x-goog-api-key"] == "ai-sort-secret-key"
    assert out.document_type == "professional"
    assert out.subcategory == "offer_letter"
    assert out.is_verified is False
    assert map_ai_type_to_vault_category(out.document_type) == "other"

    # Malformed output -> AIProviderOutputError
    bad_client = httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "{bad-json"}]}}]})))
    bad_provider = GeminiAiSortProvider(api_key="k", model_name="gemini-3.8-flash", max_retries=1, http_client=bad_client)
    with pytest.raises(AIProviderOutputError):
        bad_provider.classify_pages(pages=[PreparedPage(1, b"j", "", "none")], filename="x.pdf", mime_type="application/pdf", total_pages=1)

    # 429 -> AIProviderRateLimitError
    rl_client = httpx.Client(transport=httpx.MockTransport(lambda _r: httpx.Response(429, json={})))
    rl_provider = GeminiAiSortProvider(api_key="k", model_name="gemini-3.8-flash", max_retries=1, http_client=rl_client)
    with pytest.raises(AIProviderRateLimitError):
        rl_provider.classify_pages(pages=[PreparedPage(1, b"j", "", "none")], filename="x.pdf", mime_type="application/pdf", total_pages=1)

    # Timeout -> AIProviderTimeoutError
    def _timeout(_r: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    to_provider = GeminiAiSortProvider(api_key="k", model_name="gemini-3.8-flash", max_retries=1, http_client=httpx.Client(transport=httpx.MockTransport(_timeout)))
    with pytest.raises(AIProviderTimeoutError):
        to_provider.classify_pages(pages=[PreparedPage(1, b"j", "", "none")], filename="x.pdf", mime_type="application/pdf", total_pages=1)


def test_phase4_gemini_backup_key_failover_uses_same_model() -> None:
    """When primary Gemini key fails (429/503/403/timeout), provider switches to backup key on same model."""
    attempts: list[tuple[str, str]] = []

    def _ok_payload() -> dict[str, object]:
        return {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": json.dumps(
                                    {
                                        "document_type": "academic",
                                        "subcategory": "marksheet",
                                        "confidence": 0.94,
                                        "needs_more_pages": False,
                                        "needs_review": False,
                                        "summary": "University marksheet.",
                                        "extracted_metadata": {"issuer_or_institution": "VTU"},
                                        "uncertain_fields": [],
                                        "page_evidence": [
                                            {"page_number": 1, "source": "embedded_text", "fields": ["document_type"]}
                                        ],
                                    }
                                )
                            }
                        ]
                    }
                }
            ]
        }

    def _failover_handler(request: httpx.Request) -> httpx.Response:
        key = request.headers.get("x-goog-api-key", "")
        attempts.append((key, str(request.url)))
        if key == "primary-rate-limited":
            return httpx.Response(429, json={"error": {"code": 429}})
        if key == "backup-healthy":
            return httpx.Response(200, json=_ok_payload())
        return httpx.Response(403, json={})

    settings = _ai_sort_settings(
        AI_SORT_PROVIDER="gemini",
        AI_SORT_GEMINI_API_KEY="primary-rate-limited",
        AI_SORT_GEMINI_BACKUP_API_KEY="backup-healthy",
        AI_SORT_GEMINI_MODEL="gemini-3.5-flash",
    )
    provider = build_ai_sort_provider(settings)
    assert isinstance(provider, GeminiAiSortProvider)
    provider._http_client = httpx.Client(transport=httpx.MockTransport(_failover_handler))

    out = provider.classify_pages(
        pages=[PreparedPage(1, b"j", "Semester Grade Card", "embedded_text")],
        filename="sem5.pdf",
        mime_type="application/pdf",
        total_pages=1,
    )
    assert out.document_type == "academic"
    assert out.subcategory == "marksheet"
    assert len(attempts) == 2
    assert attempts[0][0] == "primary-rate-limited"
    assert attempts[1][0] == "backup-healthy"
    assert attempts[0][1] == attempts[1][1]
    assert "models/gemini-3.5-flash:generateContent" in attempts[1][1]

    # When BOTH primary and backup fail with 429, raises AIProviderRateLimitError
    both_429_client = httpx.Client(
        transport=httpx.MockTransport(lambda _r: httpx.Response(429, json={}))
    )
    both_provider = GeminiAiSortProvider(
        api_key="primary-key",
        backup_api_key="backup-key",
        model_name="gemini-3.5-flash",
        max_retries=1,
        http_client=both_429_client,
    )
    with pytest.raises(AIProviderRateLimitError):
        both_provider.classify_pages(
            pages=[PreparedPage(1, b"j", "text", "embedded_text")],
            filename="x.pdf",
            mime_type="application/pdf",
            total_pages=1,
        )


def test_phase4_pdf_text_extraction_scanned_ocr_fallback_and_image_resize() -> None:
    """PyMuPDF extracts digital text, triggers OCR fallback on blank scans, and Pillow resizes images."""
    settings = _ai_sort_settings()

    digital_pdf = _make_pdf_bytes(["This is a digital university transcript with semester grades and CGPA."])
    assert get_pdf_page_count(digital_pdf) == 1
    ocr_calls = 0

    def _ocr(_img: bytes) -> str:
        nonlocal ocr_calls
        ocr_calls += 1
        return "OCR Extracted Certificate of Completion"

    p1 = prepare_pdf_page(digital_pdf, page_number=1, settings=settings, ocr_fn=_ocr)
    assert p1.text_source == "embedded_text"
    assert "transcript" in p1.extracted_text.lower()
    assert ocr_calls == 0

    scanned_pdf = _make_pdf_bytes([""])
    p_scan = prepare_pdf_page(scanned_pdf, page_number=1, settings=settings, ocr_fn=_ocr)
    assert p_scan.text_source == "ocr"
    assert "OCR Extracted" in p_scan.extracted_text
    assert ocr_calls == 1

    big_jpeg = _make_jpeg_bytes(2400, 1200)
    img_page = prepare_image_document(big_jpeg, settings=settings, ocr_fn=_ocr)
    with Image.open(BytesIO(img_page.image_jpeg_bytes or b"")) as normalized:
        assert max(normalized.size) <= 1200


def test_phase4_adaptive_page_inspection_limits_and_preserves_existing_category() -> None:
    """Cover page on page 1 expands to page 2; stops before max pages; preserves Document.category."""
    settings = _ai_sort_settings(AI_SORT_MAX_PAGES_PER_DOC=3, AI_SORT_MAX_REQUESTS_PER_DOC=3)
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf_bytes([
        "Cover Page - University Portfolio Submission",
        "Official Semester Transcript - Computer Science - Grade A",
        "Page 3",
        "Page 4",
        "Page 5",
    ])
    doc = _make_doc(user_id, pdf_bytes, filename="portfolio.pdf")
    doc.category = "resume"  # existing user category must NOT be overwritten automatically

    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes
    added: list[object] = []
    db = MagicMock()
    db.add.side_effect = added.append

    def _exec(stmt):
        res = MagicMock()
        if "FROM document_analyses" in str(stmt):
            res.scalar_one_or_none.return_value = None
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec

    analysis = ai_sort_service.classify_and_save_document(
        db,
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=MockAiSortProvider(),
    )
    assert analysis.ai_sort_status == "completed"
    assert analysis.ai_sort_document_type == "academic_transcript"
    assert analysis.status == "pending"  # Stage 6 untouched!
    assert analysis.subcategory == "transcript"
    assert analysis.suggested_category == "marksheet"
    assert analysis.suggested_destination == "education"
    assert analysis.pages_inspected == 2  # stopped after page 2 instead of sending all 5 pages
    assert analysis.needs_review is False
    assert doc.category == "resume"  # untouched until explicit confirmation!
    assert doc.page_count == 5


def test_phase4_batch_jobs_idempotency_concurrency_recovery_and_confirmation() -> None:
    """Test batch job creation, idempotency, worker processing, abandoned recovery, and confirmation."""
    settings = _ai_sort_settings()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf_bytes(["Certificate of Achievement awarded for Hackathon"])
    doc = _make_doc(user_id, pdf_bytes, filename="award.pdf")

    # 1. Deleted/quarantined rejection
    deleted_doc = _make_doc(user_id, pdf_bytes)
    deleted_doc.is_deleted = True
    deleted_doc.storage_state = "pending_delete"
    with pytest.raises(ResourceNotFoundError):
        ai_sort_service._assert_eligible_for_ai_sort(deleted_doc, settings=settings)

    quarantined_doc = _make_doc(user_id, pdf_bytes)
    quarantined_doc.processing_status = "pending_scan"
    quarantined_doc.storage_state = "quarantine"
    with pytest.raises(AppException) as exc_q:
        ai_sort_service._assert_eligible_for_ai_sort(quarantined_doc, settings=settings)
    assert exc_q.value.error_code == "DOCUMENT_NOT_READY"

    # 2. Idempotent job creation returns existing active job
    existing_job = AiSortJob(
        id=uuid.uuid4(),
        user_id=user_id,
        status="pending",
        total_documents=1,
        completed_documents=0,
        failed_documents=0,
    )
    existing_job.items = [AiSortJobItem(id=uuid.uuid4(), job_id=existing_job.id, document_id=doc.id, status="pending")]
    db = MagicMock()
    db.execute.side_effect = [
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[doc])))),
        MagicMock(first=MagicMock(return_value=None)),  # already_confirmed check
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[existing_job])))),
    ]
    reused = ai_sort_service.create_ai_sort_job(db, user_id=user_id, document_ids=[doc.id], settings=settings)
    assert reused.id == existing_job.id

    # 3. Abandoned item recovery
    stale_item = AiSortJobItem(
        id=uuid.uuid4(),
        job_id=existing_job.id,
        document_id=doc.id,
        status="processing",
        attempt_count=1,
        locked_at=datetime.now(timezone.utc) - timedelta(minutes=10),
    )
    db_rec = MagicMock()
    db_rec.execute.return_value = MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[stale_item]))))
    assert ai_sort_service.recover_abandoned_ai_sort_items(db_rec, stale_seconds=300, max_attempts=3) == 1
    assert stale_item.status == "retrying"
    assert stale_item.locked_at is None

    # 4. Explicit confirmation updates Document.category and DocumentAnalysis confirmation fields
    analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="completed",
        ai_sort_document_type="certificate",
        suggested_category="certificate",
        needs_review=True,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="mock",
        ai_sort_model_name="mock-ai-sort-v1",
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
    )
    db_conf = MagicMock()
    db_conf.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]
    confirmed = ai_sort_service.confirm_ai_sort_results(
        db_conf,
        user_id=user_id,
        confirmations=[AiSortConfirmItemRequest(document_id=doc.id, category="certificate")],
    )
    assert doc.category == "certificate"
    assert confirmed[0].confirmed_category == "certificate"
    assert confirmed[0].confirmed_at is not None
    assert confirmed[0].needs_review is False


def test_phase4_audit_corrupt_encrypted_pdf_malformed_image_and_ocr_error() -> None:
    """Corrupt/encrypted PDFs and malformed images fail cleanly with 422; OCR errors do not fabricate text."""
    settings = _ai_sort_settings()

    with pytest.raises(AppException) as exc_bad_pdf:
        get_pdf_page_count(b"%PDF-1.7\ncorrupt-not-a-real-pdf")
    assert exc_bad_pdf.value.error_code == "MALFORMED_FILE"

    with pytest.raises(AppException) as exc_bad_img:
        prepare_image_document(b"not-an-image", settings=settings)
    assert exc_bad_img.value.error_code == "MALFORMED_FILE"

    # Encrypted PDF requiring password
    enc_doc = pymupdf.open()
    enc_doc.new_page()
    enc_bytes = enc_doc.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="user")
    with pytest.raises(AppException) as exc_enc:
        get_pdf_page_count(enc_bytes)
    assert exc_enc.value.error_code == "UNSUPPORTED_DOCUMENT_TYPE"

    # OCR raising an exception must not crash or fabricate text
    blank_pdf = _make_pdf_bytes([""])

    def _failing_ocr(_img: bytes) -> str:
        raise RuntimeError("tesseract crashed")

    page = prepare_pdf_page(blank_pdf, page_number=1, settings=settings, ocr_fn=_failing_ocr)
    assert page.extracted_text == ""
    assert page.text_source == "none"

    # Oversized PDF page stays bounded within AI_SORT_IMAGE_MAX_DIM_PX
    huge_doc = pymupdf.open()
    huge_doc.new_page(width=4000, height=4000)
    huge_page = prepare_pdf_page(huge_doc.tobytes(), page_number=1, settings=settings, ocr_fn=lambda _b: "")
    with Image.open(BytesIO(huge_page.image_jpeg_bytes or b"")) as rendered:
        assert max(rendered.size) <= settings.AI_SORT_IMAGE_MAX_DIM_PX


def test_phase4_audit_adversarial_output_and_confirmation_guards() -> None:
    """Adversarial page_evidence is filtered; confirmation blocks incomplete/ineligible docs and is idempotent."""
    from app.schemas.ai_sort import AiSortModelOutput

    settings = _ai_sort_settings()
    user_id = uuid.uuid4()
    pdf_bytes = _make_pdf_bytes(["Official Transcript Semester 1 Computer Science Grade A"])
    doc = _make_doc(user_id, pdf_bytes, filename="transcript.pdf")

    # Provider returning hallucinated page_number=99 and unknown subcategory
    adversarial_provider = MagicMock()
    adversarial_provider.provider_name = "mock"
    adversarial_provider.model_name = "mock-v1"
    adversarial_provider.classify_pages.return_value = AiSortModelOutput(
        document_type="academic",
        subcategory="weird_custom_subcat",
        confidence=0.95,
        needs_more_pages=False,
        needs_review=False,
        summary="Transcript.",
        extracted_metadata={},
        uncertain_fields=[],
        page_evidence=[
            {"page_number": 1, "source": "embedded_text", "fields": ["document_type"]},
            {"page_number": 99, "source": "vision", "fields": ["grade"]},
        ],
    )
    assert adversarial_provider.classify_pages.return_value.subcategory == "miscellaneous"

    storage = MagicMock()
    storage.read_bytes.return_value = pdf_bytes
    db = MagicMock()
    db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # existing_check
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # locked analysis
    ]
    saved = ai_sort_service.classify_and_save_document(
        db,
        user_id=user_id,
        document_id=doc.id,
        settings=settings,
        storage=storage,
        provider=adversarial_provider,
    )
    assert len(saved.ai_sort_data["page_evidence"]) == 1
    assert saved.ai_sort_data["page_evidence"][0]["page_number"] == 1
    assert saved.ai_sort_data["is_verified"] is False

    # Incomplete AI Sort analysis cannot be confirmed
    pending_analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="processing",
        provider_name="none",
        model_name="none",
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
    )
    db_inc = MagicMock()
    db_inc.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=pending_analysis)),
    ]
    with pytest.raises(AppException) as exc_inc:
        ai_sort_service.confirm_ai_sort_results(
            db_inc,
            user_id=user_id,
            confirmations=[AiSortConfirmItemRequest(document_id=doc.id, category="marksheet")],
            settings=settings,
        )
    assert exc_inc.value.error_code == "ANALYSIS_NOT_COMPLETED"

    # Idempotent repeated confirmation preserves original confirmed_at
    original_confirmed_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
    doc.category = "marksheet"
    done_analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="completed",
        confirmed_category="marksheet",
        confirmed_at=original_confirmed_at,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="mock",
        ai_sort_model_name="mock-v1",
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
    )
    db_idem = MagicMock()
    db_idem.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=done_analysis)),
    ]
    res = ai_sort_service.confirm_ai_sort_results(
        db_idem,
        user_id=user_id,
        confirmations=[AiSortConfirmItemRequest(document_id=doc.id, category="marksheet")],
        settings=settings,
    )
    assert res[0].confirmed_at == original_confirmed_at

    # Conflicting confirmation (already confirmed as marksheet -> submit certificate) must be rejected
    db_conflict = MagicMock()
    db_conflict.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=done_analysis)),
    ]
    with pytest.raises(AppException) as exc_conf:
        ai_sort_service.confirm_ai_sort_results(
            db_conflict,
            user_id=user_id,
            confirmations=[AiSortConfirmItemRequest(document_id=doc.id, category="certificate")],
            settings=settings,
        )
    assert exc_conf.value.status_code == 409
    assert exc_conf.value.error_code == "CONFIRMATION_CONFLICT"
    assert doc.category == "marksheet"
    assert done_analysis.confirmed_category == "marksheet"
    assert done_analysis.confirmed_at == original_confirmed_at
    assert done_analysis.extracted_data is None or done_analysis.extracted_data.get("is_verified") is False


def test_phase7d_gemini_provider_uses_shared_http_client_without_injection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exercise the previously broken http_client=None path using real get_shared_http_client + Settings."""
    import app.services.ai_sort_provider as provider_mod

    recorded_timeouts: list[float] = []
    created_clients: list[httpx.Client] = []
    real_get_shared = provider_mod.get_shared_http_client
    captured_settings_args: list[Settings | None] = []

    def _spy_get_shared_http_client(settings_arg: Settings | None = None) -> httpx.Client:
        captured_settings_args.append(settings_arg)
        return real_get_shared(settings_arg)

    def _handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-goog-api-key"] == "isolated-shared-key"
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "document_type": "academic",
                                            "subcategory": "marksheet",
                                            "confidence": 0.94,
                                            "needs_more_pages": False,
                                            "needs_review": False,
                                            "summary": "Semester 5 marksheet.",
                                            "extracted_metadata": {
                                                "title": "Semester 5 Marksheet",
                                                "issuer_or_institution": "Metro Tech",
                                                "holder_name": "Alex Synthetic",
                                                "issue_date": None,
                                                "credential_id": None,
                                                "grade_or_score": "9.10 CGPA",
                                            },
                                            "uncertain_fields": [],
                                            "page_evidence": [
                                                {
                                                    "page_number": 1,
                                                    "source": "embedded_text",
                                                    "fields": ["document_type", "grade_or_score"],
                                                }
                                            ],
                                            "is_verified": True,
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    class _WrappedClient(httpx.Client):
        def __init__(self, *args, **kwargs):
            kwargs.pop("transport", None)
            super().__init__(*args, transport=httpx.MockTransport(_handler), **kwargs)
            created_clients.append(self)

        def post(self, *args, **kwargs):
            recorded_timeouts.append(kwargs.get("timeout"))
            return super().post(*args, **kwargs)

    monkeypatch.setattr(httpx, "Client", _WrappedClient)
    monkeypatch.setattr(provider_mod, "get_shared_http_client", _spy_get_shared_http_client)

    settings = _ai_sort_settings(
        AI_SORT_PROVIDER="gemini",
        AI_SORT_GEMINI_API_KEY="isolated-shared-key",
        AI_SORT_GEMINI_MODEL="gemini-3.8-flash",
        AI_SORT_TIMEOUT_SECONDS=17.5,
        AI_SORT_MAX_RETRIES=2,
        HTTP_POOL_MAX_CONNECTIONS=32,
        HTTP_POOL_MAX_KEEPALIVE_CONNECTIONS=12,
        HTTP_POOL_KEEPALIVE_EXPIRY_SECONDS=25.0,
    )
    provider = build_ai_sort_provider(settings)
    assert isinstance(provider, GeminiAiSortProvider)
    assert provider._http_client is None
    assert provider._settings is settings

    try:
        out1 = provider.classify_pages(
            pages=[PreparedPage(1, None, "Semester 5 Marksheet", "embedded_text")],
            filename="marksheet.pdf",
            mime_type="application/pdf",
            total_pages=1,
        )
        out2 = provider.classify_pages(
            pages=[PreparedPage(1, None, "Semester 6 Marksheet", "embedded_text")],
            filename="marksheet6.pdf",
            mime_type="application/pdf",
            total_pages=1,
        )
    finally:
        for c in created_clients:
            c.close()

    assert captured_settings_args == [settings, settings]
    assert recorded_timeouts == [17.5, 17.5]
    assert out1.document_type == "academic"
    assert out1.extracted_metadata["issue_date"] is None
    assert out1.extracted_metadata["credential_id"] is None
    assert out1.is_verified is False
    assert out2.is_verified is False


def test_phase7d_gemini_http_client_reuse_and_error_matrix(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify connection pooling reuse when http_client=None, injection isolation, and HTTP error mapping."""
    import app.services.ai_sort_provider as provider_mod

    mock_shared_client = MagicMock(spec=httpx.Client)
    mock_shared_client.post.return_value = httpx.Response(
        200,
        json={
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": json.dumps(
                                    {
                                        "document_type": "certificate",
                                        "subcategory": "completion_certificate",
                                        "confidence": 0.9,
                                        "needs_more_pages": False,
                                        "needs_review": False,
                                        "summary": "Cloud certificate.",
                                        "extracted_metadata": {"issuer_or_institution": "Open Tech"},
                                        "uncertain_fields": [],
                                        "page_evidence": [
                                            {"page_number": 1, "source": "ocr", "fields": ["document_type"]}
                                        ],
                                        "is_verified": False,
                                    }
                                )
                            }
                        ]
                    }
                }
            ]
        },
    )

    shared_factory_calls = 0

    def _fake_shared_factory(settings_arg: Settings | None = None):
        nonlocal shared_factory_calls
        shared_factory_calls += 1
        assert settings_arg is None
        return mock_shared_client

    monkeypatch.setattr(provider_mod, "get_shared_http_client", _fake_shared_factory)

    # Provider without explicit Settings or injected client uses shared factory cleanly
    provider = GeminiAiSortProvider(
        api_key="test-key",
        model_name="gemini-3.8-flash",
        timeout_seconds=12.0,
        max_retries=1,
    )
    provider.classify_pages(pages=[PreparedPage(1, b"jpg", "CERT", "ocr")], filename="cert.pdf", mime_type="application/pdf", total_pages=1)
    provider.classify_pages(pages=[PreparedPage(1, b"jpg", "CERT", "ocr")], filename="cert2.pdf", mime_type="application/pdf", total_pages=1)
    assert shared_factory_calls == 2
    assert mock_shared_client.post.call_count == 2
    assert all(call.kwargs["timeout"] == 12.0 for call in mock_shared_client.post.call_args_list)

    # Injected _http_client bypasses get_shared_http_client completely
    injected_calls = 0

    def _injected_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal injected_calls
        injected_calls += 1
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "document_type": "other",
                                            "subcategory": "unknown",
                                            "confidence": 0.4,
                                            "needs_more_pages": False,
                                            "needs_review": True,
                                            "summary": "Ambiguous.",
                                            "extracted_metadata": {},
                                            "uncertain_fields": ["document_type"],
                                            "page_evidence": [{"page_number": 1, "source": "vision", "fields": []}],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    injected = GeminiAiSortProvider(
        api_key="test-key",
        model_name="gemini-3.8-flash",
        timeout_seconds=9.5,
        max_retries=1,
        http_client=httpx.Client(transport=httpx.MockTransport(_injected_handler)),
    )
    inj_out = injected.classify_pages(pages=[PreparedPage(1, b"jpg", "", "none")], filename="misc.pdf", mime_type="application/pdf", total_pages=1)
    assert injected_calls == 1
    assert shared_factory_calls == 2  # shared factory NOT called when _http_client injected
    assert inj_out.is_verified is False

    # HTTP 401, 403, 503 error mapping without retrying 401/403
    for status_code, expected_attempts in ((401, 1), (403, 1), (503, 2)):
        attempts = 0

        def _err_handler(_r: httpx.Request, code: int = status_code) -> httpx.Response:
            nonlocal attempts
            attempts += 1
            return httpx.Response(code, json={"error": {"message": "denied"}})

        err_provider = GeminiAiSortProvider(
            api_key="bad-key",
            model_name="gemini-3.8-flash",
            max_retries=2,
            http_client=httpx.Client(transport=httpx.MockTransport(_err_handler)),
        )
        with pytest.raises(AIProviderUnavailableError):
            err_provider.classify_pages(pages=[PreparedPage(1, b"j", "X", "embedded_text")], filename="x.pdf", mime_type="application/pdf", total_pages=1)
        assert attempts == expected_attempts

    # Schema validation failure -> AIProviderOutputError
    bad_schema_client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _r: httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps({"document_type": "invalid_enum"})}]}}]})
        )
    )
    bad_schema_provider = GeminiAiSortProvider(
        api_key="test-key",
        model_name="gemini-3.8-flash",
        max_retries=1,
        http_client=bad_schema_client,
    )
    with pytest.raises(AIProviderOutputError):
        bad_schema_provider.classify_pages(pages=[PreparedPage(1, b"j", "X", "embedded_text")], filename="x.pdf", mime_type="application/pdf", total_pages=1)
