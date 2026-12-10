"""Resume Studio CRUD, configuration, duplication, preview, context, and AI routes under /api/v1/resumes."""

import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.api.deps.auth import (
    get_current_settings,
    get_current_verified_user,
    rate_limit_dependency,
)
from app.core.config import Settings
from app.db.session import get_db
from app.models.user import User
from app.schemas.resume import (
    ResumeAiAssistRequest,
    ResumeAiAssistResponse,
    ResumeAiGenerateRequest,
    ResumeAiGenerateResponse,
    ResumeConfigUpdateRequest,
    ResumeContextResponse,
    ResumeCreateRequest,
    ResumeDocumentExtractRequest,
    ResumeDocumentExtractResponse,
    ResumeDuplicateRequest,
    ResumeGeneratePdfRequest,
    ResumeJobAnalyzeRequest,
    ResumeJobAnalyzeResponse,
    ResumeListResponse,
    ResumePdfResponse,
    ResumePreviewResponse,
    ResumeResponse,
    ResumeTemplateListResponse,
    ResumeUpdateRequest,
)
from app.services import resume_ai_service, resume_document_extract_service, resume_service
from app.services.ai_analyzer_provider import (
    AIAnalyzerConfigError,
    AIProviderOutputError,
    AIProviderRateLimitError,
    AIProviderTimeoutError,
    AIProviderUnavailableError,
)

router = APIRouter(prefix="/resumes", tags=["Resume Studio"])
logger = logging.getLogger("folio360.resumes.routes")


def _raise_ai_http_error(exc: Exception, *, operation: str) -> None:
    logger.warning("%s failed: %s", operation, type(exc).__name__)
    if isinstance(exc, AIAnalyzerConfigError):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="AI assistant is not configured right now.",
        ) from None
    if isinstance(exc, AIProviderTimeoutError):
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="AI request timed out. Please try again.",
        ) from None
    if isinstance(exc, AIProviderRateLimitError):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="AI service is temporarily rate-limited. Please wait and retry.",
        ) from None
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Unable to process AI response right now. Please try again.",
    ) from None


@router.get(
    "/templates",
    response_model=ResumeTemplateListResponse,
    status_code=status.HTTP_200_OK,
    summary="List available Resume Studio templates",
)
def list_resume_templates(
    _current_user: User = Depends(get_current_verified_user),
) -> ResumeTemplateListResponse:
    """Return built-in Resume Studio templates."""
    return ResumeTemplateListResponse(items=resume_service.list_templates())


@router.post(
    "/extract-documents",
    response_model=ResumeDocumentExtractResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:extract-documents", limit=30, window_seconds=900)
        )
    ],
    summary="Extract structured resume entries from selected Document Vault files",
)
def extract_documents_for_resume(
    payload: ResumeDocumentExtractRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ResumeDocumentExtractResponse:
    """Read selected trusted documents and return resume-ready structured entries."""
    items = resume_document_extract_service.extract_documents_for_resume(
        db,
        user_id=current_user.id,
        document_ids=payload.document_ids,
        settings=settings,
    )
    return ResumeDocumentExtractResponse(items=items)


@router.get(
    "/ai/context",
    response_model=ResumeContextResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:ai-context", limit=60, window_seconds=900)
        )
    ],
    summary="Retrieve authorized Folio360 context options for AI resume generation",
)
def get_resume_ai_context(
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeContextResponse:
    """Return selectable Folio360 profile, education, projects, skills, experience, and credentials."""
    return resume_ai_service.get_resume_context(db, user=current_user)


@router.post(
    "/ai/generate-resume",
    response_model=ResumeAiGenerateResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:ai_generate", limit=15, window_seconds=900)
        )
    ],
    summary="Generate a grounded resume draft from selected Folio360 records",
)
def generate_resume_with_ai(
    payload: ResumeAiGenerateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ResumeAiGenerateResponse:
    """Gather authorized Folio360 context and generate a structured, grounded resume draft."""
    try:
        return resume_ai_service.generate_resume_from_context(
            db,
            user=current_user,
            payload=payload,
            settings=settings,
        )
    except (
        AIAnalyzerConfigError,
        AIProviderTimeoutError,
        AIProviderRateLimitError,
        AIProviderUnavailableError,
        AIProviderOutputError,
    ) as exc:
        _raise_ai_http_error(exc, operation="AI resume generation")
        raise


@router.post(
    "/ai/assist",
    response_model=ResumeAiAssistResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:ai_assist", limit=40, window_seconds=900)
        )
    ],
    summary="Grounded AI writing assistance for individual resume sections",
)
def ai_assist_resume_section(
    payload: ResumeAiAssistRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ResumeAiAssistResponse:
    """Improve or restructure resume text strictly using user-provided details and Folio360 context."""
    try:
        return resume_ai_service.assist_resume_section(
            payload,
            db=db,
            user=current_user,
            settings=settings,
        )
    except (
        AIAnalyzerConfigError,
        AIProviderTimeoutError,
        AIProviderRateLimitError,
        AIProviderUnavailableError,
        AIProviderOutputError,
    ) as exc:
        _raise_ai_http_error(exc, operation="AI section assist")
        raise


@router.post(
    "/ai/analyze-job",
    response_model=ResumeJobAnalyzeResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:ai_job", limit=30, window_seconds=900)
        )
    ],
    summary="Analyze a job description against the user's current resume or Folio360 profile",
)
def analyze_job_for_resume(
    payload: ResumeJobAnalyzeRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ResumeJobAnalyzeResponse:
    """Compare a job description against existing resume or Folio360 skills, projects, and bullets."""
    try:
        return resume_ai_service.analyze_job_description(
            payload,
            db=db,
            user=current_user,
            settings=settings,
        )
    except (
        AIAnalyzerConfigError,
        AIProviderTimeoutError,
        AIProviderRateLimitError,
        AIProviderUnavailableError,
        AIProviderOutputError,
    ) as exc:
        _raise_ai_http_error(exc, operation="AI job match")
        raise


@router.get(
    "",
    response_model=ResumeListResponse,
    status_code=status.HTTP_200_OK,
    summary="List resumes owned by the authenticated user",
)
def list_resumes(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeListResponse:
    """Return paginated resumes for the authenticated user."""
    return resume_service.list_resumes(
        db,
        user_id=current_user.id,
        page=page,
        page_size=page_size,
    )


@router.post(
    "",
    response_model=ResumeResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:create", limit=30, window_seconds=900)
        )
    ],
    summary="Create a new resume",
)
def create_resume(
    payload: ResumeCreateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeResponse:
    """Create a resume owned by the authenticated user."""
    return resume_service.create_resume(db, user_id=current_user.id, payload=payload)


@router.get(
    "/{resume_id}",
    response_model=ResumeResponse,
    status_code=status.HTTP_200_OK,
    summary="Get a single resume owned by the authenticated user",
)
def get_resume(
    resume_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeResponse:
    """Fetch a single owned resume."""
    return resume_service.get_resume(db, user_id=current_user.id, resume_id=resume_id)


@router.patch(
    "/{resume_id}",
    response_model=ResumeResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:update", limit=120, window_seconds=900)
        )
    ],
    summary="Update a resume (supports autosave and full edits)",
)
def update_resume(
    resume_id: uuid.UUID,
    payload: ResumeUpdateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeResponse:
    """Update an owned resume."""
    return resume_service.update_resume(
        db,
        user_id=current_user.id,
        resume_id=resume_id,
        payload=payload,
    )


@router.patch(
    "/{resume_id}/config",
    response_model=ResumeResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:update-config", limit=60, window_seconds=900)
        )
    ],
    summary="Update resume template, personal visibility, and section configuration",
)
def update_resume_config(
    resume_id: uuid.UUID,
    payload: ResumeConfigUpdateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeResponse:
    """Update resume layout and section configuration."""
    return resume_service.update_resume_config(
        db,
        user_id=current_user.id,
        resume_id=resume_id,
        payload=payload,
    )


@router.post(
    "/{resume_id}/duplicate",
    response_model=ResumeResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:duplicate", limit=30, window_seconds=900)
        )
    ],
    summary="Duplicate an existing resume",
)
def duplicate_resume(
    resume_id: uuid.UUID,
    payload: ResumeDuplicateRequest | None = None,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumeResponse:
    """Duplicate an owned resume."""
    return resume_service.duplicate_resume(
        db,
        user_id=current_user.id,
        resume_id=resume_id,
        payload=payload,
    )


@router.delete(
    "/{resume_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:delete", limit=30, window_seconds=900)
        )
    ],
    summary="Delete an owned resume",
)
def delete_resume(
    resume_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> Response:
    """Delete an owned resume."""
    resume_service.delete_resume(db, user_id=current_user.id, resume_id=resume_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{resume_id}/preview",
    response_model=ResumePreviewResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:preview", limit=60, window_seconds=900)
        )
    ],
    summary="Render HTML preview for a resume",
)
def preview_resume(
    resume_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumePreviewResponse:
    """Render HTML preview from the resume configuration and Folio360 data."""
    rendered = resume_service.render_resume_html(
        db,
        user=current_user,
        resume_id=resume_id,
    )
    return ResumePreviewResponse(html=rendered)


@router.post(
    "/{resume_id}/generate-pdf",
    response_model=ResumePdfResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("resumes:generate-pdf", limit=20, window_seconds=900)
        )
    ],
    summary="Record PDF generation timestamp for a resume",
)
def generate_resume_pdf(
    resume_id: uuid.UUID,
    _payload: ResumeGeneratePdfRequest | None = None,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> ResumePdfResponse:
    """Record PDF export timestamp for the owned resume."""
    generated_at = resume_service.record_pdf_export(
        db,
        user_id=current_user.id,
        resume_id=resume_id,
    )
    return ResumePdfResponse(generated_at=generated_at, document_id=None)
