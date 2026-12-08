"""Phase 4 AI Sort orchestration: adaptive inspection, batch jobs, and user confirmation."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import logging
import uuid

from fastapi import status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError, ValidationAppError
from app.models.ai_sort_job import AiSortJob, AiSortJobItem
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.schemas.ai_sort import (
    AiSortConfirmItemRequest,
    AiSortModelOutput,
    map_ai_type_to_vault_category,
)
from app.services.ai_analyzer_provider import (
    AIAnalyzerConfigError,
    AIProviderOutputError,
    AIProviderRateLimitError,
    AIProviderTimeoutError,
    AIProviderUnavailableError,
)
from app.services.ai_sort_provider import (
    AiSortProvider,
    PreparedPage,
    build_ai_sort_provider,
)
from app.services.document_analysis_service import SUPPORTED_DOCUMENT_MIME_TYPES
from app.services.document_preprocessor import (
    OcrCallable,
    get_pdf_page_count,
    prepare_image_document,
    prepare_pdf_page,
)
from app.services.replication_service import compute_backoff_seconds
from app.services.storage_service import (
    StorageBackend,
    is_trusted_storage_key,
    resolve_document_storage,
)

logger = logging.getLogger("folio360.ai_sort.service")

AI_SORT_ANALYZER_VERSION = "ai-sort-v1"
# Initial uncalibrated confidence heuristic; calibrate against labeled evaluation data before tightening.
AI_SORT_CONFIDENCE_THRESHOLD = 0.70
DEFAULT_AI_SORT_MAX_ATTEMPTS = 3
DEFAULT_AI_SORT_STALE_SECONDS = 300


def _assert_eligible_for_ai_sort(doc: Document, *, settings: Settings) -> None:
    """Enforce active, non-deleted, ready/trusted storage boundary before AI Sort."""
    if doc.is_deleted or doc.storage_state in {"pending_delete", "deleted"}:
        raise ResourceNotFoundError(
            message="Document not found",
            public_message="Document not found.",
            error_code="DOCUMENT_NOT_FOUND",
        )
    if (
        doc.processing_status != "ready"
        or doc.storage_state != "trusted"
        or not is_trusted_storage_key(
            doc.storage_key,
            trusted_namespace=settings.DOCUMENT_TRUSTED_NAMESPACE,
        )
    ):
        raise AppException(
            message="Document is not in ready trusted storage",
            status_code=status.HTTP_409_CONFLICT,
            public_message="Document must pass security scanning before AI Sort.",
            error_code="DOCUMENT_NOT_READY",
        )
    if doc.mime_type not in SUPPORTED_DOCUMENT_MIME_TYPES:
        raise AppException(
            message=f"Unsupported MIME type for AI Sort: {doc.mime_type!r}",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            public_message="This file type is not supported for AI Sort.",
            error_code="UNSUPPORTED_DOCUMENT_TYPE",
        )
    if doc.size_bytes > settings.AI_ANALYZER_MAX_INPUT_BYTES:
        raise AppException(
            message="Document exceeds AI input byte limit",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            public_message="Document exceeds the maximum size supported for AI Sort.",
            error_code="DOCUMENT_TOO_LARGE_FOR_AI",
        )


def classify_and_save_document(
    db: Session,
    *,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
    settings: Settings,
    storage: StorageBackend | None = None,
    provider: AiSortProvider | None = None,
    ocr_fn: OcrCallable | None = None,
    allow_reclassify: bool = False,
    commit: bool = True,
) -> DocumentAnalysis:
    """
    Read an authorized trusted document from primary storage, run adaptive first-page-first
    inspection with OCR fallback, and save unverified AI Sort suggestions into isolated
    ai_sort_* columns on DocumentAnalysis.
    Never modifies Stage 6 analysis fields or Document.category automatically.
    """
    doc = db.execute(
        select(Document).where(
            Document.id == document_id,
            Document.user_id == user_id,
            Document.is_deleted.is_(False),
        )
    ).scalar_one_or_none()
    if doc is None:
        raise ResourceNotFoundError(
            message="Document not found",
            public_message="Document not found.",
            error_code="DOCUMENT_NOT_FOUND",
        )

    _assert_eligible_for_ai_sort(doc, settings=settings)

    existing_check = db.execute(
        select(DocumentAnalysis).where(DocumentAnalysis.document_id == doc.id)
    ).scalar_one_or_none()
    if existing_check is not None and existing_check.confirmed_at is not None and not allow_reclassify:
        raise AppException(
            message="Document classification is already confirmed",
            status_code=status.HTTP_409_CONFLICT,
            public_message=(
                "Document classification is already confirmed. "
                "Explicitly request reclassification if you want a new suggestion."
            ),
            error_code="ALREADY_CONFIRMED",
        )

    try:
        active_provider = provider or build_ai_sort_provider(settings)
    except AIAnalyzerConfigError:
        raise AppException(
            message="AI Sort provider is not configured",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            public_message="AI Sort is not configured on the server.",
            error_code="AI_SORT_NOT_CONFIGURED",
        ) from None

    backend = storage or resolve_document_storage(
        primary_provider=doc.primary_provider,
        storage_backend=doc.storage_backend,
        settings=settings,
    )
    raw_bytes = backend.read_bytes(storage_key=doc.storage_key)
    actual_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    if actual_sha256 != doc.sha256:
        raise AppException(
            message="Primary document checksum mismatch before AI Sort",
            status_code=status.HTTP_409_CONFLICT,
            public_message="Document integrity verification failed.",
            error_code="DOCUMENT_INTEGRITY_ERROR",
        )

    prepared_pages: list[PreparedPage] = []
    result: AiSortModelOutput | None = None
    max_pages = max(1, settings.AI_SORT_MAX_PAGES_PER_DOC)
    max_requests = max(1, settings.AI_SORT_MAX_REQUESTS_PER_DOC)

    if doc.mime_type == "application/pdf":
        total_pages = get_pdf_page_count(raw_bytes)
        if total_pages < 1:
            raise AppException(
                message="PDF has no pages",
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                public_message="PDF contains no readable pages.",
                error_code="UNSUPPORTED_DOCUMENT_TYPE",
            )
        if doc.page_count is None:
            doc.page_count = total_pages

        requests_made = 0
        page_limit = min(total_pages, max_pages)
        for page_num in range(1, page_limit + 1):
            if requests_made >= max_requests:
                break
            prepared_pages.append(
                prepare_pdf_page(
                    raw_bytes,
                    page_number=page_num,
                    settings=settings,
                    ocr_fn=ocr_fn,
                )
            )
            requests_made += 1
            result = active_provider.classify_pages(
                pages=prepared_pages,
                filename=doc.original_filename,
                mime_type=doc.mime_type,
                total_pages=total_pages,
            )
            confident_enough = (
                not result.needs_more_pages
                and not result.needs_review
                and (result.confidence is None or result.confidence >= AI_SORT_CONFIDENCE_THRESHOLD)
            )
            if confident_enough:
                break
    else:
        prepared_pages.append(
            prepare_image_document(raw_bytes, settings=settings, ocr_fn=ocr_fn)
        )
        result = active_provider.classify_pages(
            pages=prepared_pages,
            filename=doc.original_filename,
            mime_type=doc.mime_type,
            total_pages=1,
        )

    assert result is not None
    # Filter any hallucinated page_evidence references outside inspected/valid pages
    max_valid_page = len(prepared_pages)
    valid_evidence = [
        ev for ev in result.page_evidence if 1 <= ev.page_number <= max_valid_page
    ]
    if len(valid_evidence) != len(result.page_evidence):
        result = result.model_copy(update={"page_evidence": valid_evidence})

    suggested_cat = map_ai_type_to_vault_category(result.document_type)
    low_confidence = (
        result.confidence is not None and result.confidence < AI_SORT_CONFIDENCE_THRESHOLD
    )
    needs_review = bool(result.needs_review or result.needs_more_pages or low_confidence)

    analysis = db.execute(
        select(DocumentAnalysis)
        .where(DocumentAnalysis.document_id == doc.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    now = datetime.now(timezone.utc)
    if analysis is None:
        # Leave Stage 6 fields untouched/pending so Stage 6 analysis can run independently later.
        analysis = DocumentAnalysis(
            id=uuid.uuid4(),
            document_id=doc.id,
            user_id=user_id,
            status="pending",
            provider_name="none",
            model_name="none",
            analyzer_version="stage6-v1",
            attempts=0,
            uncertain_fields=[],
            ai_sort_uncertain_fields=list(result.uncertain_fields),
        )
        db.add(analysis)
    elif analysis.confirmed_at is not None and not allow_reclassify:
        raise AppException(
            message="Document classification is already confirmed",
            status_code=status.HTTP_409_CONFLICT,
            public_message=(
                "Document classification is already confirmed. "
                "Explicitly request reclassification if you want a new suggestion."
            ),
            error_code="ALREADY_CONFIRMED",
        )

    # Write ONLY AI Sort columns; Stage 6 and existing confirmed_category/confirmed_at stay intact.
    analysis.ai_sort_status = "completed"
    analysis.ai_sort_document_type = result.document_type
    analysis.ai_sort_provider_name = active_provider.provider_name
    analysis.ai_sort_model_name = active_provider.model_name
    analysis.ai_sort_summary = result.summary
    analysis.ai_sort_data = result.model_dump(mode="json")
    analysis.ai_sort_confidence = (
        Decimal(f"{result.confidence:.3f}") if result.confidence is not None else None
    )
    analysis.ai_sort_uncertain_fields = list(result.uncertain_fields)
    analysis.ai_sort_failure_reason = None
    analysis.ai_sort_completed_at = now
    analysis.suggested_category = suggested_cat
    analysis.subcategory = result.subcategory
    analysis.pages_inspected = len(prepared_pages)
    analysis.needs_review = needs_review
    if commit:
        db.commit()
        db.refresh(analysis)
    else:
        db.flush()
    return analysis


def create_ai_sort_job(
    db: Session,
    *,
    user_id: uuid.UUID,
    document_ids: list[uuid.UUID],
    settings: Settings,
    allow_reclassify: bool = False,
) -> AiSortJob:
    """Create (or idempotently return existing active) durable AI Sort batch job."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        raise ValidationAppError(
            message="At least one document_id is required",
            public_message="Select at least one document for AI Sort.",
            error_code="VALIDATION_ERROR",
        )
    if len(unique_ids) > settings.AI_SORT_BATCH_MAX_DOCS:
        raise ValidationAppError(
            message="Batch exceeds AI_SORT_BATCH_MAX_DOCS",
            public_message=f"A single AI Sort batch can contain at most {settings.AI_SORT_BATCH_MAX_DOCS} documents.",
            error_code="BATCH_TOO_LARGE",
        )

    docs = list(
        db.execute(
            select(Document).where(
                Document.id.in_(unique_ids),
                Document.user_id == user_id,
                Document.is_deleted.is_(False),
            )
        )
        .scalars()
        .all()
    )
    if len(docs) != len(unique_ids):
        raise ResourceNotFoundError(
            message="One or more documents were not found",
            public_message="One or more selected documents could not be found.",
            error_code="DOCUMENT_NOT_FOUND",
        )
    for doc in docs:
        _assert_eligible_for_ai_sort(doc, settings=settings)

    if not allow_reclassify:
        already_confirmed = db.execute(
            select(DocumentAnalysis.document_id).where(
                DocumentAnalysis.document_id.in_(unique_ids),
                DocumentAnalysis.confirmed_at.is_not(None),
            )
        ).first()
        if already_confirmed is not None:
            raise AppException(
                message="One or more selected documents already have a confirmed classification",
                status_code=status.HTTP_409_CONFLICT,
                public_message=(
                    "One or more documents already have a confirmed classification. "
                    "Set allow_reclassify=true to request a new AI suggestion."
                ),
                error_code="ALREADY_CONFIRMED",
            )

    # Lock active jobs for user_id to prevent concurrent duplicate or overlapping queues.
    target_set = set(unique_ids)
    active_jobs = list(
        db.execute(
            select(AiSortJob)
            .options(selectinload(AiSortJob.items))
            .where(
                AiSortJob.user_id == user_id,
                AiSortJob.status.in_(("pending", "processing")),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        .scalars()
        .all()
    )
    active_doc_ids: set[uuid.UUID] = set()
    for existing_job in active_jobs:
        existing_set = {item.document_id for item in existing_job.items}
        if existing_set == target_set and bool(existing_job.allow_reclassify) == allow_reclassify:
            return existing_job
        active_doc_ids.update(
            item.document_id
            for item in existing_job.items
            if item.status in {"pending", "processing", "retrying"}
        )

    if active_doc_ids & target_set:
        raise AppException(
            message="Overlapping active AI Sort job already processing one or more documents",
            status_code=status.HTTP_409_CONFLICT,
            public_message="One or more selected documents already have an active AI Sort job in progress.",
            error_code="OVERLAPPING_AI_SORT_JOB",
        )

    job = AiSortJob(
        id=uuid.uuid4(),
        user_id=user_id,
        status="pending",
        total_documents=len(unique_ids),
        completed_documents=0,
        failed_documents=0,
        allow_reclassify=allow_reclassify,
    )
    db.add(job)
    db.flush()
    for doc_id in unique_ids:
        db.add(
            AiSortJobItem(
                id=uuid.uuid4(),
                job_id=job.id,
                document_id=doc_id,
                status="pending",
                attempt_count=0,
            )
        )
    db.commit()
    return get_ai_sort_job(db, user_id=user_id, job_id=job.id)


def get_ai_sort_job(
    db: Session,
    *,
    user_id: uuid.UUID,
    job_id: uuid.UUID,
) -> AiSortJob:
    """Return owner-scoped AI Sort batch job with items."""
    job = db.execute(
        select(AiSortJob)
        .options(selectinload(AiSortJob.items))
        .where(AiSortJob.id == job_id, AiSortJob.user_id == user_id)
    ).scalar_one_or_none()
    if job is None:
        raise ResourceNotFoundError(
            message="AI Sort job not found",
            public_message="AI Sort job not found.",
            error_code="AI_SORT_JOB_NOT_FOUND",
        )
    return job


def list_ai_sort_jobs(
    db: Session,
    *,
    user_id: uuid.UUID,
    limit: int = 20,
) -> list[AiSortJob]:
    """List recent AI Sort jobs owned by user_id."""
    return list(
        db.execute(
            select(AiSortJob)
            .options(selectinload(AiSortJob.items))
            .where(AiSortJob.user_id == user_id)
            .order_by(AiSortJob.created_at.desc())
            .limit(limit)
        )
        .scalars()
        .all()
    )


def cancel_ai_sort_job(
    db: Session,
    *,
    user_id: uuid.UUID,
    job_id: uuid.UUID,
) -> AiSortJob:
    """Cancel an active AI Sort job and discard remaining pending/retrying items."""
    job = db.execute(
        select(AiSortJob)
        .options(selectinload(AiSortJob.items))
        .where(AiSortJob.id == job_id, AiSortJob.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if job is None:
        raise ResourceNotFoundError(
            message="AI Sort job not found",
            public_message="The requested AI Sort job could not be found.",
            error_code="AI_SORT_JOB_NOT_FOUND",
        )

    if job.status in {"completed", "partial_failure", "failed"}:
        return job

    for item in job.items:
        if item.status in {"pending", "processing", "retrying"}:
            item.status = "failed"
            item.locked_at = None
            item.next_retry_at = None
            item.last_error = "Cancelled by user"

    job.error_message = "Cancelled by user"
    _refresh_job_aggregate_status(db, job_id=job.id)
    db.commit()
    db.refresh(job)
    return job


def get_ai_sort_result(
    db: Session,
    *,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
) -> DocumentAnalysis:
    """Return owner-scoped DocumentAnalysis AI Sort result for an active document."""
    doc = db.execute(
        select(Document).where(
            Document.id == document_id,
            Document.user_id == user_id,
            Document.is_deleted.is_(False),
        )
    ).scalar_one_or_none()
    if doc is None:
        raise ResourceNotFoundError(
            message="Document not found",
            public_message="Document not found.",
            error_code="DOCUMENT_NOT_FOUND",
        )
    analysis = db.execute(
        select(DocumentAnalysis).where(
            DocumentAnalysis.document_id == document_id,
            DocumentAnalysis.user_id == user_id,
        )
    ).scalar_one_or_none()
    if analysis is None or analysis.ai_sort_status is None:
        raise ResourceNotFoundError(
            message="AI Sort result not found",
            public_message="No AI Sort result exists for this document yet.",
            error_code="ANALYSIS_NOT_FOUND",
        )
    return analysis


def _refresh_job_aggregate_status(db: Session, *, job_id: uuid.UUID) -> None:
    db.flush()
    job = db.execute(
        select(AiSortJob)
        .options(selectinload(AiSortJob.items))
        .where(AiSortJob.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if job is None:
        return
    completed = sum(1 for item in job.items if item.status == "completed")
    failed = sum(1 for item in job.items if item.status == "failed")
    job.completed_documents = completed
    job.failed_documents = failed
    total = job.total_documents
    if completed + failed >= total:
        job.completed_at = datetime.now(timezone.utc)
        if failed == 0:
            job.status = "completed"
        elif completed == 0:
            job.status = "failed"
        else:
            job.status = "partial_failure"
    else:
        job.status = "processing"


def recover_abandoned_ai_sort_items(
    db: Session,
    *,
    stale_seconds: int = DEFAULT_AI_SORT_STALE_SECONDS,
    max_attempts: int = DEFAULT_AI_SORT_MAX_ATTEMPTS,
) -> int:
    """Recover AI Sort job items stuck in processing past stale_seconds."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=stale_seconds)
    stale_items = list(
        db.execute(
            select(AiSortJobItem)
            .where(
                AiSortJobItem.status == "processing",
                AiSortJobItem.locked_at.is_not(None),
                AiSortJobItem.locked_at < cutoff,
            )
            .with_for_update(skip_locked=True)
        )
        .scalars()
        .all()
    )
    touched_jobs: set[uuid.UUID] = set()
    for item in stale_items:
        item.locked_at = None
        if item.attempt_count >= max_attempts:
            item.status = "failed"
            item.next_retry_at = None
            item.last_error = "worker_abandoned_max_attempts"
            touched_jobs.add(item.job_id)
        else:
            item.status = "retrying"
            item.next_retry_at = now + timedelta(
                seconds=compute_backoff_seconds(item.attempt_count)
            )
            item.last_error = "worker_abandoned_recovered"
    for job_id in touched_jobs:
        _refresh_job_aggregate_status(db, job_id=job_id)
    if stale_items:
        db.commit()
    return len(stale_items)


def process_next_ai_sort_item(
    db: Session,
    *,
    settings: Settings,
    max_attempts: int = DEFAULT_AI_SORT_MAX_ATTEMPTS,
    storage: StorageBackend | None = None,
    provider: AiSortProvider | None = None,
    ocr_fn: OcrCallable | None = None,
) -> bool:
    """Claim and process one eligible AiSortJobItem using FOR UPDATE SKIP LOCKED + fencing."""
    now = datetime.now(timezone.utc)
    busy_doc_subq = (
        select(AiSortJobItem.document_id)
        .where(AiSortJobItem.status == "processing")
        .scalar_subquery()
    )
    item = db.execute(
        select(AiSortJobItem)
        .where(
            AiSortJobItem.status.in_(("pending", "retrying")),
            (AiSortJobItem.next_retry_at.is_(None))
            | (AiSortJobItem.next_retry_at <= now),
            AiSortJobItem.document_id.not_in(busy_doc_subq),
        )
        .order_by(AiSortJobItem.created_at.asc(), AiSortJobItem.id.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    ).scalar_one_or_none()
    if item is None:
        return False

    job = db.execute(
        select(AiSortJob)
        .where(AiSortJob.id == item.job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if job is None:
        return False

    item.status = "processing"
    item.attempt_count += 1
    item.locked_at = now
    item.last_error = None
    if job.started_at is None:
        job.started_at = now
    job.status = "processing"

    item_id = item.id
    claimed_attempt = item.attempt_count
    job_id = job.id
    user_id = job.user_id
    document_id = item.document_id
    allow_reclassify = bool(job.allow_reclassify)
    db.commit()

    transient = False
    error_label: str | None = None
    try:
        classify_and_save_document(
            db,
            user_id=user_id,
            document_id=document_id,
            settings=settings,
            storage=storage,
            provider=provider,
            ocr_fn=ocr_fn,
            allow_reclassify=allow_reclassify,
            commit=False,
        )
    except (AIProviderTimeoutError, AIProviderRateLimitError, AIProviderUnavailableError) as exc:
        db.rollback()
        transient = True
        error_label = type(exc).__name__
    except (AIProviderOutputError, AppException, Exception) as exc:
        db.rollback()
        transient = False
        error_label = getattr(exc, "error_code", None) or type(exc).__name__

    locked_item = db.execute(
        select(AiSortJobItem)
        .where(AiSortJobItem.id == item_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if locked_item is not None:
        # Fencing check: refuse to overwrite if a newer attempt/recovery already claimed this item.
        if locked_item.status != "processing" or locked_item.attempt_count != claimed_attempt:
            logger.warning(
                "Stale AI Sort worker completion discarded: item_id=%s claimed_attempt=%s current_attempt=%s status=%s",
                item_id,
                claimed_attempt,
                locked_item.attempt_count,
                locked_item.status,
            )
            db.rollback()
            return True

        locked_item.locked_at = None
        if error_label is None:
            locked_item.status = "completed"
            locked_item.next_retry_at = None
            locked_item.last_error = None
        elif transient and locked_item.attempt_count < max_attempts:
            locked_item.status = "retrying"
            locked_item.next_retry_at = datetime.now(timezone.utc) + timedelta(
                seconds=compute_backoff_seconds(locked_item.attempt_count)
            )
            locked_item.last_error = error_label[:500]
        else:
            locked_item.status = "failed"
            locked_item.next_retry_at = None
            locked_item.last_error = error_label[:500]

        _refresh_job_aggregate_status(db, job_id=job_id)
        db.commit()
    return True


def confirm_ai_sort_results(
    db: Session,
    *,
    user_id: uuid.UUID,
    confirmations: list[AiSortConfirmItemRequest],
    settings: Settings | None = None,
    allow_recategorize: bool = False,
) -> list[DocumentAnalysis]:
    """Apply explicit user confirmation/corrections to Document.category and DocumentAnalysis."""
    now = datetime.now(timezone.utc)
    updated_analyses: list[DocumentAnalysis] = []

    # Deterministic lock ordering by document_id prevents deadlocks on concurrent batch confirmations.
    ordered = sorted(confirmations, key=lambda c: c.document_id)
    for item in ordered:
        doc = db.execute(
            select(Document)
            .where(
                Document.id == item.document_id,
                Document.user_id == user_id,
                Document.is_deleted.is_(False),
            )
            .with_for_update()
        ).scalar_one_or_none()
        if doc is None:
            raise ResourceNotFoundError(
                message="Document not found",
                public_message="Document not found.",
                error_code="DOCUMENT_NOT_FOUND",
            )
        if settings is not None:
            _assert_eligible_for_ai_sort(doc, settings=settings)
        elif doc.processing_status != "ready" or doc.storage_state != "trusted":
            raise AppException(
                message="Document is not in ready trusted storage",
                status_code=status.HTTP_409_CONFLICT,
                public_message="Document must be ready before confirming AI Sort category.",
                error_code="DOCUMENT_NOT_READY",
            )

        analysis = db.execute(
            select(DocumentAnalysis)
            .where(
                DocumentAnalysis.document_id == doc.id,
                DocumentAnalysis.user_id == user_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if analysis is None or analysis.ai_sort_status is None:
            raise ResourceNotFoundError(
                message="AI Sort analysis not found for confirmation",
                public_message="No AI Sort suggestion found for this document.",
                error_code="ANALYSIS_NOT_FOUND",
            )
        if analysis.ai_sort_status != "completed":
            raise AppException(
                message="AI Sort analysis is not completed",
                status_code=status.HTTP_409_CONFLICT,
                public_message="AI Sort analysis must complete before confirming.",
                error_code="ANALYSIS_NOT_COMPLETED",
            )

        # Reject conflicting confirmation if already confirmed under a different category unless explicit recategorize
        if (
            analysis.confirmed_at is not None
            and analysis.confirmed_category is not None
            and analysis.confirmed_category != item.category
            and not allow_recategorize
        ):
            raise AppException(
                message="Document category was already confirmed with a different category",
                status_code=status.HTTP_409_CONFLICT,
                public_message=(
                    "Document category has already been confirmed. "
                    "Enable explicit recategorization to change it."
                ),
                error_code="CONFIRMATION_CONFLICT",
            )

        # Idempotent if already confirmed with the exact same category
        if doc.category == item.category and analysis.confirmed_category == item.category and analysis.confirmed_at is not None:
            updated_analyses.append(analysis)
            continue

        doc.category = item.category
        analysis.confirmed_category = item.category
        analysis.confirmed_at = now
        analysis.needs_review = False
        updated_analyses.append(analysis)

    db.commit()
    for analysis in updated_analyses:
        db.refresh(analysis)
    return updated_analyses
