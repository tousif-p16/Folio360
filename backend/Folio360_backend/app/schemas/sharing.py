"""Pydantic v2 schemas for Sharing & QR and privacy-conscious Portfolio Analytics."""

from datetime import datetime
from typing import Any, Literal
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ShareItemType = Literal[
    "education",
    "certificate",
    "project",
    "experience",
    "achievement",
    "skill",
    "document",
    "resume",
]
ShareLinkStatus = Literal["active", "expired", "revoked"]
PortfolioViewSource = Literal["public", "qr", "share_link"]


class ShareItemInput(BaseModel):
    """Item reference selected when creating a private share link."""

    model_config = ConfigDict(extra="forbid")

    type: ShareItemType
    id: uuid.UUID


class ShareItemSummary(BaseModel):
    """Resolved item reference stored on a share link."""

    type: ShareItemType
    id: uuid.UUID
    label: str


class ShareLinkCreateRequest(BaseModel):
    """Create payload for POST /api/v1/sharing/links."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(min_length=1, max_length=120)
    items: list[ShareItemInput] = Field(default_factory=list, max_length=200)
    expires_at: datetime
    allow_download: bool = False

    @field_validator("label")
    @classmethod
    def validate_label(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Share link label cannot be blank")
        return cleaned


class ShareLinkUpdateRequest(BaseModel):
    """Partial update payload for PATCH /api/v1/sharing/links/{link_id}."""

    model_config = ConfigDict(extra="forbid")

    label: str | None = Field(default=None, min_length=1, max_length=120)
    items: list[ShareItemInput] | None = Field(default=None, max_length=200)
    expires_at: datetime | None = None
    allow_download: bool | None = None

    @field_validator("label")
    @classmethod
    def validate_label(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Share link label cannot be blank")
        return cleaned

    @model_validator(mode="after")
    def ensure_non_empty(self) -> "ShareLinkUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one field must be provided")
        return self


class ShareLinkResponse(BaseModel):
    """Response payload for private share link management."""

    id: uuid.UUID
    label: str
    url: str
    items: list[ShareItemSummary]
    expires_at: datetime
    allow_download: bool
    status: ShareLinkStatus
    access_count: int
    last_accessed_at: datetime | None = None
    created_at: datetime
    revoked_at: datetime | None = None


class ShareLinkListResponse(BaseModel):
    """Paginated response payload for GET /api/v1/sharing/links."""

    items: list[ShareLinkResponse]
    total: int
    page: int
    page_size: int
    total_pages: int


class SharedBundleOwner(BaseModel):
    """Minimal public-safe owner summary for a shared bundle."""

    full_name: str
    headline: str | None = None
    avatar_url: str | None = None


class SharedBundleItem(BaseModel):
    """Single item returned inside an accessed private share bundle."""

    type: ShareItemType
    id: uuid.UUID | None = None
    data: dict[str, Any]


class SharedDocumentUrlResponse(BaseModel):
    """Signed document access URL scoped to a shared bundle."""

    url: str
    expires_at: datetime


class SharedBundleResponse(BaseModel):
    """Public response payload for GET /api/v1/sharing/access/{token}."""

    owner: SharedBundleOwner
    label: str
    expires_at: datetime
    allow_download: bool
    items: list[SharedBundleItem]


class PortfolioViewTrendPoint(BaseModel):
    """Daily aggregated portfolio view count."""

    date: str
    views: int = Field(ge=0)


class PortfolioRecentView(BaseModel):
    """Privacy-conscious recent portfolio view entry."""

    viewed_at: datetime
    source: PortfolioViewSource
    referrer_domain: str | None = None


class PortfolioAnalyticsResponse(BaseModel):
    """Owner-only portfolio view analytics summary."""

    total_views: int = Field(ge=0)
    views_last_7_days: int = Field(ge=0)
    views_last_30_days: int = Field(ge=0)
    trend: list[PortfolioViewTrendPoint]
    recent_views: list[PortfolioRecentView]
