"""Owner-scoped AI Sort batch job, suggestion retrieval, and confirmation routes."""

import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.api.deps.auth import (
    get_current_settings,
    get_current_verified_user,
    rate_limit_dependency,
)
from app.core.config import Settings
from app.db.session import get_db
from app.models.user import User
from app.schemas.ai_sort import (
    AiSortBatchCreateRequest,
    AiSortConfirmBatchRequest,
    AiSortJobResponse,
    AiSortResultResponse,
)
from app.services import ai_sort_service

router = APIRouter(prefix="/ai-sort", tags=["ai-sort"])


@router.post(
    "/jobs",
    response_model=AiSortJobResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[
        Depends(rate_limit_dependency("ai_sort:create_job", limit=10, window_seconds=900))
    ],
    summary="Create a durable AI Sort job for one or multiple owned documents",
)
def create_sort_job(
    payload: AiSortBatchCreateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> AiSortJobResponse:
    job = ai_sort_service.create_ai_sort_job(
        db,
        user_id=current_user.id,
        document_ids=payload.document_ids,
        settings=settings,
        allow_reclassify=payload.allow_reclassify,
    )
    return AiSortJobResponse.model_validate(job)


@router.get(
    "/jobs",
    response_model=list[AiSortJobResponse],
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("ai_sort:list_jobs", limit=180, window_seconds=900))
    ],
    summary="List recent AI Sort jobs for the authenticated user",
)
def list_sort_jobs(
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> list[AiSortJobResponse]:
    jobs = ai_sort_service.list_ai_sort_jobs(db, user_id=current_user.id)
    return [AiSortJobResponse.model_validate(j) for j in jobs]


@router.get(
    "/jobs/{job_id}",
    response_model=AiSortJobResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("ai_sort:get_job", limit=300, window_seconds=900))
    ],
    summary="Get AI Sort batch job progress and item statuses",
)
def get_sort_job(
    job_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> AiSortJobResponse:
    job = ai_sort_service.get_ai_sort_job(db, user_id=current_user.id, job_id=job_id)
    return AiSortJobResponse.model_validate(job)


@router.post(
    "/jobs/{job_id}/cancel",
    response_model=AiSortJobResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("ai_sort:cancel_job", limit=60, window_seconds=900))
    ],
    summary="Cancel an active AI Sort batch job",
)
def cancel_sort_job(
    job_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> AiSortJobResponse:
    job = ai_sort_service.cancel_ai_sort_job(db, user_id=current_user.id, job_id=job_id)
    return AiSortJobResponse.model_validate(job)


@router.get(
    "/documents/{document_id}",
    response_model=AiSortResultResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("ai_sort:get_result", limit=180, window_seconds=900))
    ],
    summary="Get AI Sort suggestion and confirmation metadata for an owned document",
)
def get_sort_result(
    document_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> AiSortResultResponse:
    analysis = ai_sort_service.get_ai_sort_result(
        db,
        user_id=current_user.id,
        document_id=document_id,
    )
    return AiSortResultResponse.from_analysis(analysis)


@router.post(
    "/confirm",
    response_model=list[AiSortResultResponse],
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("ai_sort:confirm", limit=30, window_seconds=900))
    ],
    summary="Explicitly confirm or correct AI Sort categories into Document Vault",
)
def confirm_sort_results(
    payload: AiSortConfirmBatchRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> list[AiSortResultResponse]:
    analyses = ai_sort_service.confirm_ai_sort_results(
        db,
        user_id=current_user.id,
        confirmations=payload.confirmations,
        settings=settings,
        allow_recategorize=payload.allow_recategorize,
    )
    return [AiSortResultResponse.from_analysis(a) for a in analyses]
