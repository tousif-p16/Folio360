"""Phase 4 AI Sort orchestration: adaptive inspection, batch jobs, and user confirmation."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import logging
import threading
import time
from typing import Literal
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
)
from app.schemas.document import DocumentUploadDestination
from app.services.document_taxonomy import resolve_classification_routing
from app.services.ai_analyzer_provider import (
    AIAnalyzerConfigError,
    AIProviderOutputError,
    AIProviderRateLimitError,
    AIProviderTimeoutError,
    AIProviderUnavailableError,
)
from app.services.ai_sort_provider import (
    AiSortProvider,
    GeminiAiSortProvider,
    PreparedPage,
    build_ai_sort_provider,
)
from app.services.document_analysis_service import SUPPORTED_DOCUMENT_MIME_TYPES
from app.services.document_preprocessor import (
    OcrCallable,
    extract_pdf_pages_fast,
    get_pdf_page_count,
    prepare_image_document,
    render_pages_for_vision,
    select_pdf_pages_for_inspection,
)
from app.services.quick_sort_classifier import (
    LocalClassifierUnavailableError,
    LocalPrediction,
    LocalQuickSortClassifier,
    get_local_quick_sort_classifier,
)
from app.services.replication_service import compute_backoff_seconds
from app.services.storage_service import (
    StorageBackend,
    is_trusted_storage_key,
    resolve_document_storage,
)

logger = logging.getLogger("folio360.ai_sort.service")

AI_SORT_ANALYZER_VERSION = "quick-sort-hybrid-v3"
# Initial fallback threshold for specialist Gemini provider outputs.
AI_SORT_CONFIDENCE_THRESHOLD = 0.70
DEFAULT_AI_SORT_MAX_ATTEMPTS = 3
DEFAULT_AI_SORT_STALE_SECONDS = 300


class _GeminiFallbackCooldown:
    """Thread-safe cooldown guard preventing repeated calls to quota-exhausted Gemini keys."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._until_monotonic: float = 0.0

    def trigger(self, seconds: float) -> None:
        if seconds <= 0:
            return
        with self._lock:
            self._until_monotonic = max(self._until_monotonic, time.monotonic() + seconds)

    def is_active(self) -> bool:
        with self._lock:
            return time.monotonic() < self._until_monotonic

    def reset(self) -> None:
        with self._lock:
            self._until_monotonic = 0.0


_GEMINI_COOLDOWN = _GeminiFallbackCooldown()


def reset_gemini_fallback_cooldown() -> None:
    """Reset the Gemini quota cooldown state (intended for unit tests and manual recovery)."""
    _GEMINI_COOLDOWN.reset()


def is_gemini_fallback_in_cooldown() -> bool:
    """Return True when Gemini fallback is temporarily paused due to quota exhaustion."""
    return _GEMINI_COOLDOWN.is_active()


def _dominant_ocr_status(pages: list[PreparedPage]) -> Literal["not_needed", "ok", "missing", "failed"]:
    statuses = {p.ocr_status for p in pages}
    if "ok" in statuses:
        return "ok"
    if "failed" in statuses:
        return "failed"
    if "missing" in statuses:
        return "missing"
    return "not_needed"


def _page_evidence_source(page: PreparedPage) -> Literal["embedded_text", "ocr", "vision"]:
    if page.text_source == "embedded_text":
        return "embedded_text"
    if page.text_source == "ocr":
        return "ocr"
    return "vision"


_CANONICAL_TO_SUBCATEGORY: dict[str, str] = {
    "semester_marksheet": "marksheet",
    "grade_card": "grade_card",
    "academic_transcript": "transcript",
    "diploma_certificate": "diploma",
    "degree_certificate": "degree",
    "course_completion_certificate": "course_completion",
    "professional_certification": "professional_certificate",
    "participation_certificate": "participation",
    "achievement_certificate": "achievement",
    "internship_offer_letter": "internship_letter",
    "internship_completion_letter": "internship_letter",
    "internship_experience_letter": "internship_letter",
    "experience_letter": "experience_letter",
    "appointment_letter": "offer_letter",
    "relieving_letter": "relieving_letter",
    "employment_confirmation_letter": "employment_confirmation",
    "academic_record": "academic_record",
    "workshop_certificate": "workshop",
    "identity_document": "identity_document",
    "resume": "resume",
    "project_report": "project_report",
    "personal_document": "personal_document",
}


def _manifest_is_production_sufficient(local_classifier: LocalQuickSortClassifier | None) -> bool:
    """Strict bool check (avoids MagicMock truthiness in unit tests)."""
    if local_classifier is None:
        return False
    return getattr(local_classifier.manifest, "is_production_sufficient", False) is True


def _has_clean_local_text(prepared_pages: list[PreparedPage]) -> bool:
    """Return True when at least one page has non-empty embedded text or successful OCR text."""
    return bool(prepared_pages) and any(
        bool(p.extracted_text.strip())
        and (p.text_source == "embedded_text" or (p.text_source == "ocr" and p.ocr_status == "ok"))
        for p in prepared_pages
    )


def _is_local_suggestion_eligible_for_fallback(
    *,
    local_pred: LocalPrediction | None,
    local_classifier: LocalQuickSortClassifier | None,
    prepared_pages: list[PreparedPage],
    settings: Settings,
) -> bool:
    """Return True when local_pred passes either full production-sufficient rules or Phase 4.4 legacy guardrails."""
    if local_pred is None or local_classifier is None:
        return False
    manifest_sufficient = _manifest_is_production_sufficient(local_classifier)
    if manifest_sufficient:
        raw_supported = getattr(local_classifier.manifest, "supported_document_types", ())
        supported = (
            {str(t).strip().lower() for t in raw_supported if isinstance(t, str) and t.strip()}
            if isinstance(raw_supported, (list, tuple, set, frozenset))
            else set()
        )
        if supported and local_pred.document_type not in supported:
            return False
        if not _has_clean_local_text(prepared_pages):
            return False
        return local_pred.confidence_band in {"high", "medium"}

    raw_allowed = getattr(settings, "AI_SORT_LOCAL_ALLOWED_TYPES", ["project_report"])
    allowed_local_types = {
        str(t).strip().lower() for t in raw_allowed if isinstance(t, str) and t.strip()
    }
    if local_pred.document_type not in allowed_local_types:
        return False
    if not prepared_pages or not all(p.text_source == "embedded_text" for p in prepared_pages):
        return False
    if local_pred.confidence_band == "high":
        explicit_high = getattr(settings, "AI_SORT_CONFIDENCE_HIGH_THRESHOLD", None)
        if explicit_high is not None:
            return True
        min_prob = float(getattr(settings, "AI_SORT_LOCAL_MIN_HIGH_CONFIDENCE_FLOOR", 0.72))
        min_margin = float(getattr(settings, "AI_SORT_LOCAL_MIN_MARGIN_FLOOR", 0.15))
        return local_pred.probability >= min_prob and local_pred.margin >= min_margin
    return local_pred.confidence_band == "medium"


def _is_local_prediction_trusted(
    *,
    local_pred: LocalPrediction,
    local_classifier: LocalQuickSortClassifier,
    prepared_pages: list[PreparedPage],
    fallback_provider: AiSortProvider | None,
    settings: Settings,
) -> tuple[bool, bool]:
    """Return (should_accept_local, needs_review) enforcing production-sufficient or Phase 4.4 guardrails."""
    medium_action = getattr(settings, "AI_SORT_MEDIUM_CONFIDENCE_ACTION", "gemini")
    manifest_sufficient = _manifest_is_production_sufficient(local_classifier)
    if manifest_sufficient:
        raw_supported = getattr(local_classifier.manifest, "supported_document_types", ())
        supported = (
            {str(t).strip().lower() for t in raw_supported if isinstance(t, str) and t.strip()}
            if isinstance(raw_supported, (list, tuple, set, frozenset))
            else set()
        )
        if (supported and local_pred.document_type not in supported) or not _has_clean_local_text(prepared_pages):
            return False, True
        if local_pred.confidence_band == "high":
            return True, False
        if local_pred.confidence_band == "medium" and (
            medium_action == "review" or fallback_provider is None
        ):
            return True, True
        return False, True

    if fallback_provider is None:
        if local_pred.confidence_band == "high":
            return True, False
        if local_pred.confidence_band == "medium" and medium_action == "review":
            return True, True
        return False, True

    raw_allowed = getattr(settings, "AI_SORT_LOCAL_ALLOWED_TYPES", ["project_report"])
    allowed_local_types = {
        str(t).strip().lower() for t in raw_allowed if isinstance(t, str) and t.strip()
    }
    if local_pred.document_type not in allowed_local_types:
        return False, True

    if local_pred.confidence_band == "high":
        all_embedded = bool(prepared_pages) and all(
            p.text_source == "embedded_text" for p in prepared_pages
        )
        if not all_embedded:
            return False, True
        explicit_high = getattr(settings, "AI_SORT_CONFIDENCE_HIGH_THRESHOLD", None)
        if explicit_high is not None:
            return True, False
        min_prob = float(getattr(settings, "AI_SORT_LOCAL_MIN_HIGH_CONFIDENCE_FLOOR", 0.72))
        min_margin = float(getattr(settings, "AI_SORT_LOCAL_MIN_MARGIN_FLOOR", 0.15))
        if local_pred.probability >= min_prob and local_pred.margin >= min_margin:
            return True, False
        return False, True

    if local_pred.confidence_band == "medium" and medium_action == "review":
        return True, True

    return False, True


def _build_hybrid_fallback_output(
    *,
    local_pred: LocalPrediction | None,
    prepared_pages: list[PreparedPage],
    needs_review: bool,
    fallback_reason: str | None = None,
    summary_text: str,
    allow_local_suggestion: bool = False,
    document_title: str | None = None,
    classification_source_override: str | None = None,
) -> AiSortModelOutput:
    use_local = (
        allow_local_suggestion
        and local_pred is not None
        and local_pred.confidence_band != "insufficient"
    )
    doc_type = local_pred.document_type if use_local and local_pred is not None else "other_document"
    conf = local_pred.probability if use_local and local_pred is not None else None
    meta: dict[str, object] = {
        "classification_source": classification_source_override or (
            "manual_review" if fallback_reason else "local_ml"
        ),
    }
    if document_title and document_title.strip():
        meta["document_title"] = document_title.strip()[:160]

    text_chunks = [p.extracted_text.strip() for p in prepared_pages if p.extracted_text.strip()]
    if text_chunks:
        collapsed = " ".join(" ".join(text_chunks).split())
        meta["extracted_text_preview"] = collapsed[:600]
        meta["pages_with_text"] = len(text_chunks)
        meta["extraction_method"] = (
            "embedded_text"
            if any(p.text_source == "embedded_text" and p.extracted_text.strip() for p in prepared_pages)
            else "ocr"
        )

    if use_local and local_pred is not None:
        meta["confidence_band"] = local_pred.confidence_band
        meta["local_margin"] = local_pred.margin
        meta["local_second_best"] = local_pred.second_best_type
    if fallback_reason:
        meta["fallback_reason"] = fallback_reason

    return AiSortModelOutput(
        document_type=doc_type,
        subcategory=_CANONICAL_TO_SUBCATEGORY.get(doc_type) if doc_type != "other_document" else None,
        confidence=conf,
        needs_more_pages=False,
        needs_review=needs_review,
        summary=summary_text,
        extracted_metadata=meta,
        uncertain_fields=["document_type", "subcategory"] if needs_review else [],
        page_evidence=[
            {
                "page_number": p.page_number,
                "source": _page_evidence_source(p),
                "fields": (
                    ["document_type"]
                    if not needs_review
                    else (["extracted_text"] if p.extracted_text.strip() else [])
                ),
            }
            for p in prepared_pages
        ],
        is_verified=False,
    )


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

    local_classifier: LocalQuickSortClassifier | None = None
    if getattr(settings, "AI_SORT_LOCAL_ML_ENABLED", True):
        try:
            local_classifier = get_local_quick_sort_classifier(settings)
        except LocalClassifierUnavailableError as exc:
            logger.warning("Local Quick Sort classifier unavailable: %s", exc)

    fallback_provider: AiSortProvider | None
    if provider is not None:
        fallback_provider = provider
    else:
        try:
            fallback_provider = build_ai_sort_provider(settings)
        except AIAnalyzerConfigError:
            fallback_provider = None

    if local_classifier is None and fallback_provider is None:
        raise AppException(
            message="AI Sort provider and local classifier are not configured",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            public_message="AI Sort is not configured on the server.",
            error_code="AI_SORT_NOT_CONFIGURED",
        )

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
    used_provider_name = "manual_review"
    used_model_name = "hybrid-manual-review-v1"
    local_pred: LocalPrediction | None = None
    max_pages = max(1, settings.AI_SORT_MAX_PAGES_PER_DOC)
    max_requests = max(1, settings.AI_SORT_MAX_REQUESTS_PER_DOC)
    total_pages = 1
    pdf_page_order: list[int] = [1]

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

        pdf_page_order = select_pdf_pages_for_inspection(total_pages, max_pages=max_pages)
        # Fast digital PDF path: extract page 1 first (skips PNG/JPEG rendering when embedded text is sufficient)
        _, first_pages = extract_pdf_pages_fast(
            raw_bytes,
            settings=settings,
            ocr_fn=ocr_fn,
            page_numbers=[pdf_page_order[0]],
        )
        prepared_pages.extend(first_pages)

        if local_classifier is not None:
            local_pred = local_classifier.predict(
                prepared_pages[0].extracted_text,
                settings=settings,
                ocr_status=_dominant_ocr_status(prepared_pages),
            )
            # If page 1 is insufficient/ambiguous and more pages exist, inspect page 2 next
            # (expand further locally only if no external specialist fallback is available, or type is locally allowlisted).
            raw_allowed = getattr(settings, "AI_SORT_LOCAL_ALLOWED_TYPES", ["project_report"])
            allowed_local_types = {
                str(t).strip().lower() for t in raw_allowed if isinstance(t, str) and t.strip()
            }
            manifest_sufficient = _manifest_is_production_sufficient(local_classifier)
            local_probe_limit = (
                len(pdf_page_order)
                if fallback_provider is None
                else (
                    min(2, len(pdf_page_order))
                    if (manifest_sufficient or local_pred.document_type in allowed_local_types)
                    else 1
                )
            )
            idx = 1
            while (
                local_pred.confidence_band in {"low", "insufficient"}
                and idx < local_probe_limit
            ):
                _, next_pages = extract_pdf_pages_fast(
                    raw_bytes,
                    settings=settings,
                    ocr_fn=ocr_fn,
                    page_numbers=[pdf_page_order[idx]],
                )
                prepared_pages.extend(next_pages)
                combined_text = "\n\n".join(
                    p.extracted_text for p in prepared_pages if p.extracted_text
                )
                local_pred = local_classifier.predict(
                    combined_text,
                    settings=settings,
                    ocr_status=_dominant_ocr_status(prepared_pages),
                )
                idx += 1
    else:
        prepared_pages.append(
            prepare_image_document(raw_bytes, settings=settings, ocr_fn=ocr_fn)
        )
        if local_classifier is not None:
            local_pred = local_classifier.predict(
                prepared_pages[0].extracted_text,
                settings=settings,
                ocr_status=_dominant_ocr_status(prepared_pages),
            )

    if local_pred is not None and local_classifier is not None:
        accept_local, local_needs_review = _is_local_prediction_trusted(
            local_pred=local_pred,
            local_classifier=local_classifier,
            prepared_pages=prepared_pages,
            fallback_provider=fallback_provider,
            settings=settings,
        )
        if accept_local:
            used_provider_name = "local_ml"
            used_model_name = local_classifier.manifest.model_version
            summary_text = (
                f"Local Quick Sort suggested {local_pred.document_type.replace('_', ' ')} "
                f"with moderate confidence; review recommended."
                if local_needs_review
                else (
                    f"Classified locally as {local_pred.document_type.replace('_', ' ')} "
                    f"(confidence {local_pred.probability:.2f})."
                )
            )
            result = _build_hybrid_fallback_output(
                local_pred=local_pred,
                prepared_pages=prepared_pages,
                needs_review=local_needs_review,
                summary_text=summary_text,
                allow_local_suggestion=True,
                document_title=doc.title,
            )

    # Specialist Gemini Vision fallback for low/insufficient confidence, medium-gemini policy, or missing local ML
    if result is None:
        is_gemini = isinstance(fallback_provider, GeminiAiSortProvider)
        manifest_sufficient = _manifest_is_production_sufficient(local_classifier)

        def _finalize_fallback(fallback_reason: str) -> AiSortModelOutput:
            nonlocal used_provider_name, used_model_name
            eligible_local = _is_local_suggestion_eligible_for_fallback(
                local_pred=local_pred,
                local_classifier=local_classifier,
                prepared_pages=prepared_pages,
                settings=settings,
            )
            if (
                eligible_local
                and manifest_sufficient
                and local_classifier is not None
                and local_pred is not None
            ):
                used_provider_name = "local_ml"
                used_model_name = local_classifier.manifest.model_version
                return _build_hybrid_fallback_output(
                    local_pred=local_pred,
                    prepared_pages=prepared_pages,
                    needs_review=(local_pred.confidence_band != "high"),
                    fallback_reason=fallback_reason,
                    summary_text=(
                        "Classified locally using Folio360 Quick Sort while cloud AI is temporarily unavailable."
                    ),
                    allow_local_suggestion=True,
                    document_title=doc.title,
                    classification_source_override="local_ml",
                )
            return _build_hybrid_fallback_output(
                local_pred=local_pred,
                prepared_pages=prepared_pages,
                needs_review=True,
                fallback_reason=fallback_reason,
                summary_text=(
                    "AI processing is temporarily unavailable. You can still review and classify this document manually."
                ),
                allow_local_suggestion=eligible_local,
                document_title=doc.title,
            )

        if fallback_provider is None:
            fallback_reason = (
                local_pred.reason
                if local_pred is not None
                else "local_model_and_ai_unavailable"
            )
            result = _finalize_fallback(fallback_reason)
        elif is_gemini and _GEMINI_COOLDOWN.is_active():
            result = _finalize_fallback("gemini_cooldown_active")
        else:
            try:
                if doc.mime_type == "application/pdf":
                    # Preserve single-page adaptive loop when specialist fallback is invoked on Cover/short PDFs
                    requests_made = 0
                    candidate_pages = prepared_pages if prepared_pages else []
                    # If fast local probe inspected only 1 page (or >1) cleanly: run adaptive page inspection
                    vision_pages: list[PreparedPage] = []
                    for page_num in pdf_page_order:
                        if requests_made >= max_requests:
                            break
                        existing = next(
                            (p for p in candidate_pages if p.page_number == page_num),
                            None,
                        )
                        if existing is None:
                            _, fetched = extract_pdf_pages_fast(
                                raw_bytes,
                                settings=settings,
                                ocr_fn=ocr_fn,
                                page_numbers=[page_num],
                            )
                            existing = fetched[0]
                        needs_page_image = (
                            existing.image_jpeg_bytes is None
                            and (
                                existing.text_source != "embedded_text"
                                or len(existing.extracted_text.strip()) < 200
                            )
                        )
                        if needs_page_image:
                            rendered_batch = render_pages_for_vision(
                                raw_bytes,
                                pages=[existing],
                                settings=settings,
                            )
                            vision_pages.append(rendered_batch[0])
                        else:
                            vision_pages.append(existing)
                        # Preserve any pages extracted before calling external AI in case it fails
                        prepared_pages = list(vision_pages)
                        requests_made += 1
                        result = fallback_provider.classify_pages(
                            pages=vision_pages,
                            filename=doc.original_filename,
                            mime_type=doc.mime_type,
                            total_pages=total_pages,
                        )
                        confident_enough = (
                            not result.needs_more_pages
                            and not result.needs_review
                            and (
                                result.confidence is None
                                or result.confidence >= AI_SORT_CONFIDENCE_THRESHOLD
                            )
                        )
                        if confident_enough:
                            break
                    prepared_pages = vision_pages
                else:
                    result = fallback_provider.classify_pages(
                        pages=prepared_pages,
                        filename=doc.original_filename,
                        mime_type=doc.mime_type,
                        total_pages=1,
                    )
                used_provider_name = fallback_provider.provider_name
                used_model_name = fallback_provider.model_name
            except AIProviderRateLimitError:
                cooldown_s = getattr(settings, "AI_SORT_GEMINI_COOLDOWN_SECONDS", 60.0)
                if is_gemini or provider is not None:
                    _GEMINI_COOLDOWN.trigger(cooldown_s)
                logger.warning(
                    "AI Sort specialist fallback hit quota/rate limits; activating cooldown=%.1fs and applying local/manual fallback",
                    cooldown_s,
                )
                result = _finalize_fallback("gemini_quota_exhausted")
            except (AIProviderTimeoutError, AIProviderUnavailableError) as exc:
                cooldown_s = getattr(settings, "AI_SORT_GEMINI_COOLDOWN_SECONDS", 60.0)
                if (is_gemini or provider is not None) and cooldown_s > 0:
                    _GEMINI_COOLDOWN.trigger(min(cooldown_s, 30.0))
                logger.warning(
                    "AI Sort specialist fallback unavailable (%s); activating brief cooldown and applying local/manual fallback",
                    type(exc).__name__,
                )
                reason_code = (
                    "gemini_timeout"
                    if isinstance(exc, AIProviderTimeoutError)
                    else "gemini_unavailable"
                )
                result = _finalize_fallback(reason_code)
            except AIProviderOutputError as exc:
                logger.warning(
                    "AI Sort specialist fallback returned invalid output (%s); applying local/manual fallback",
                    type(exc).__name__,
                )
                result = _finalize_fallback(f"fallback_{type(exc).__name__}")

    assert result is not None
    # Filter any hallucinated page_evidence references outside inspected/valid pages
    max_valid_page = max((p.page_number for p in prepared_pages), default=1)
    valid_evidence = [
        ev for ev in result.page_evidence if 1 <= ev.page_number <= max_valid_page
    ]
    if len(valid_evidence) != len(result.page_evidence):
        result = result.model_copy(update={"page_evidence": valid_evidence})

    routing = resolve_classification_routing(result.document_type, result.subcategory)
    low_confidence = (
        used_provider_name != "local_ml"
        and result.confidence is not None
        and result.confidence < AI_SORT_CONFIDENCE_THRESHOLD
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

    # Write ONLY AI Sort columns; Stage 6 and existing confirmed_* fields stay intact.
    analysis.ai_sort_status = "completed"
    analysis.ai_sort_document_type = routing.document_type
    analysis.ai_sort_provider_name = used_provider_name
    analysis.ai_sort_model_name = used_model_name
    analysis.ai_sort_summary = result.summary
    analysis.ai_sort_data = result.model_dump(mode="json")
    analysis.ai_sort_confidence = (
        Decimal(f"{result.confidence:.3f}") if result.confidence is not None else None
    )
    analysis.ai_sort_uncertain_fields = list(result.uncertain_fields)
    analysis.ai_sort_failure_reason = None
    analysis.ai_sort_completed_at = now
    analysis.suggested_category = routing.suggested_category
    analysis.suggested_destination = routing.suggested_destination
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

        target_destination: DocumentUploadDestination
        if "upload_destination" in item.model_fields_set and item.upload_destination is not None:
            target_destination = item.upload_destination
        elif getattr(analysis, "suggested_destination", None) is not None:
            target_destination = analysis.suggested_destination  # type: ignore[assignment]
        else:
            target_destination = resolve_classification_routing(
                analysis.ai_sort_document_type,
                analysis.subcategory,
            ).suggested_destination

        existing_data = dict(analysis.ai_sort_data) if isinstance(analysis.ai_sort_data, dict) else {}
        existing_confirmed_type = (
            existing_data.get("confirmed_document_type")
            if isinstance(existing_data.get("confirmed_document_type"), str)
            else None
        )
        target_document_type = (
            item.document_type
            if item.document_type is not None
            else (existing_confirmed_type or analysis.ai_sort_document_type)
        )

        # Reject conflicting confirmation if already confirmed under a different category/destination/type unless explicit recategorize
        existing_confirmed_dest = getattr(analysis, "confirmed_destination", None)
        category_conflict = (
            analysis.confirmed_category is not None
            and analysis.confirmed_category != item.category
        )
        destination_conflict = (
            existing_confirmed_dest is not None
            and existing_confirmed_dest != target_destination
        )
        type_conflict = (
            "document_type" in item.model_fields_set
            and item.document_type is not None
            and (
                (existing_confirmed_type is not None and item.document_type != existing_confirmed_type)
                or (
                    existing_confirmed_type is None
                    and analysis.ai_sort_document_type is not None
                    and item.document_type != analysis.ai_sort_document_type
                )
            )
        )
        if (
            analysis.confirmed_at is not None
            and (category_conflict or destination_conflict or type_conflict)
            and not allow_recategorize
        ):
            raise AppException(
                message="Document category, type, or destination was already confirmed differently",
                status_code=status.HTTP_409_CONFLICT,
                public_message=(
                    "Document classification has already been confirmed. "
                    "Enable explicit recategorization to change it."
                ),
                error_code="CONFIRMATION_CONFLICT",
            )

        # Idempotent if already confirmed with the exact same category, destination, and document_type
        # (also preserve idempotency for legacy pre-0029 confirmed rows when caller omits upload_destination/document_type)
        dest_matches = (
            existing_confirmed_dest == target_destination
            and (getattr(doc, "upload_destination", None) or "document_vault") == target_destination
        )
        legacy_idem = (
            "upload_destination" not in item.model_fields_set
            and existing_confirmed_dest is None
        )
        type_matches = not type_conflict and (
            existing_confirmed_type == target_document_type
            or ("document_type" not in item.model_fields_set and existing_confirmed_type is None)
        )
        if (
            analysis.confirmed_at is not None
            and doc.category == item.category
            and analysis.confirmed_category == item.category
            and (dest_matches or legacy_idem)
            and type_matches
        ):
            updated_analyses.append(analysis)
            continue

        doc.category = item.category
        doc.upload_destination = target_destination
        analysis.confirmed_category = item.category
        analysis.confirmed_destination = target_destination
        analysis.confirmed_at = now
        analysis.needs_review = False
        if target_document_type is not None or existing_data:
            updated_data = dict(existing_data)
            if target_document_type is not None:
                updated_data["confirmed_document_type"] = target_document_type
            updated_data["classification_confirmation_mode"] = (
                "manual" if analysis.ai_sort_provider_name == "manual_review" else "ai_assisted"
            )
            updated_data["is_verified"] = False
            analysis.ai_sort_data = updated_data
        updated_analyses.append(analysis)

    db.commit()
    for analysis in updated_analyses:
        db.refresh(analysis)
    return updated_analyses
