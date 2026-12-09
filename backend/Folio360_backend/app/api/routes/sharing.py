"""Sharing & QR and Portfolio Analytics routes under /api/v1/sharing/*."""

from typing import Literal
import uuid

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.api.deps.auth import (
    get_current_settings,
    get_current_verified_user,
    rate_limit_dependency,
)
from app.core.config import Settings
from app.db.session import get_db
from app.models.user import User
from app.schemas.sharing import (
    PortfolioAnalyticsResponse,
    ShareLinkCreateRequest,
    ShareLinkListResponse,
    ShareLinkResponse,
    ShareLinkStatus,
    ShareLinkUpdateRequest,
    SharedBundleResponse,
    SharedDocumentUrlResponse,
)
from app.services import sharing_service

router = APIRouter(prefix="/sharing", tags=["Sharing & QR"])


@router.post(
    "/links",
    response_model=ShareLinkResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[
        Depends(
            rate_limit_dependency("sharing:create", limit=30, window_seconds=900)
        )
    ],
    summary="Create an expiring private sharing link",
)
def create_share_link(
    payload: ShareLinkCreateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ShareLinkResponse:
    """Create a private share link scoped to selected portfolio items."""
    return sharing_service.create_share_link(
        db,
        user_id=current_user.id,
        payload=payload,
        settings=settings,
    )


@router.get(
    "/links",
    response_model=ShareLinkListResponse,
    status_code=status.HTTP_200_OK,
    summary="List private sharing links owned by the authenticated user",
)
def list_share_links(
    status_filter: ShareLinkStatus | None = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ShareLinkListResponse:
    """Return paginated share links owned by the authenticated user."""
    return sharing_service.list_share_links(
        db,
        user_id=current_user.id,
        status_filter=status_filter,
        page=page,
        page_size=page_size,
        settings=settings,
    )


@router.get(
    "/links/{link_id}",
    response_model=ShareLinkResponse,
    status_code=status.HTTP_200_OK,
    summary="Get a single private share link",
)
def get_share_link(
    link_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ShareLinkResponse:
    """Fetch a single owned share link."""
    return sharing_service.get_share_link(
        db,
        user_id=current_user.id,
        link_id=link_id,
        settings=settings,
    )


@router.patch(
    "/links/{link_id}",
    response_model=ShareLinkResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("sharing:update", limit=30, window_seconds=900)
        )
    ],
    summary="Update a private share link",
)
def update_share_link(
    link_id: uuid.UUID,
    payload: ShareLinkUpdateRequest,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> ShareLinkResponse:
    """Update an owned share link."""
    return sharing_service.update_share_link(
        db,
        user_id=current_user.id,
        link_id=link_id,
        payload=payload,
        settings=settings,
    )


@router.delete(
    "/links/{link_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[
        Depends(
            rate_limit_dependency("sharing:revoke", limit=30, window_seconds=900)
        )
    ],
    summary="Revoke a private share link",
)
def revoke_share_link(
    link_id: uuid.UUID,
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> Response:
    """Revoke an owned share link."""
    sharing_service.revoke_share_link(
        db,
        user_id=current_user.id,
        link_id=link_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/access/{token}",
    response_model=SharedBundleResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("sharing:access", limit=60, window_seconds=900)
        )
    ],
    summary="Access a public shared bundle using an opaque token",
)
def access_shared_bundle(
    token: str,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> SharedBundleResponse:
    """Return strictly filtered items for an active share token."""
    return sharing_service.access_shared_bundle(
        db,
        raw_token=token,
        settings=settings,
    )


@router.get(
    "/access/{token}/documents/{document_id}",
    response_model=SharedDocumentUrlResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("sharing:access-doc", limit=120, window_seconds=900)
        )
    ],
    summary="Generate an expiring signed URL for a document explicitly included in a shared bundle",
)
def get_shared_document_url(
    token: str,
    document_id: uuid.UUID,
    disposition: Literal["inline", "attachment"] = Query(default="inline"),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> SharedDocumentUrlResponse:
    """Return a short-lived signed URL for a document inside an active share bundle."""
    url, expires_at = sharing_service.get_shared_document_url(
        db,
        raw_token=token,
        document_id=document_id,
        disposition=disposition,
        settings=settings,
    )
    return SharedDocumentUrlResponse(url=url, expires_at=expires_at)


@router.get(
    "/analytics/portfolio",
    response_model=PortfolioAnalyticsResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(
            rate_limit_dependency("sharing:analytics", limit=60, window_seconds=900)
        )
    ],
    summary="Get owner-only portfolio view analytics",
)
def get_portfolio_analytics(
    current_user: User = Depends(get_current_verified_user),
    db: Session = Depends(get_db),
) -> PortfolioAnalyticsResponse:
    """Return privacy-conscious portfolio view totals, trend, and recent views."""
    return sharing_service.get_portfolio_analytics(db, user_id=current_user.id)
