"""Pydantic v2 schemas for Phase 4 AI Sort classification, batch jobs, and confirmation."""

from datetime import datetime
import math
from typing import Any, Literal
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.document import DocumentCategory

AiSortBroadType = Literal[
    "academic",
    "certificate",
    "professional",
    "identity",
    "project",
    "other",
]

AI_SORT_SUBCATEGORIES: frozenset[str] = frozenset(
    {
        "marksheet",
        "transcript",
        "grade_card",
        "diploma",
        "degree",
        "course_completion",
        "participation",
        "achievement",
        "professional_certificate",
        "offer_letter",
        "experience_letter",
        "internship_letter",
        "identity_document",
        "student_id",
        "project_report",
        "publication",
        "research_document",
        "unknown",
        "miscellaneous",
    }
)

AI_TYPE_TO_VAULT_CATEGORY: dict[str, DocumentCategory] = {
    "academic": "marksheet",
    "marksheet": "marksheet",
    "certificate": "certificate",
    "professional": "other",
    "identity": "identity",
    "project": "project_report",
    "other": "other",
}


def map_ai_type_to_vault_category(document_type: str | None) -> DocumentCategory:
    """Deterministically map an AI Sort broad type to an existing Document Vault category."""
    if not document_type:
        return "other"
    return AI_TYPE_TO_VAULT_CATEGORY.get(document_type.strip().lower(), "other")


def _clean_text(value: Any, *, field_name: str, max_length: int) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field_name} must be a string or null")
    cleaned = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        return None
    for ch in cleaned:
        if ord(ch) < 0x20 and ch not in {"\n", "\t"}:
            raise ValueError(f"{field_name} contains disallowed control characters")
        if ord(ch) == 0x7F:
            raise ValueError(f"{field_name} contains disallowed control characters")
    if len(cleaned) > max_length:
        return cleaned[:max_length]
    return cleaned


class AiSortPageEvidence(BaseModel):
    """Tracks which page and extraction source supported extracted fields."""

    model_config = ConfigDict(extra="forbid")

    page_number: int = Field(ge=1, le=500)
    source: Literal["embedded_text", "vision", "ocr"] = "vision"
    fields: list[str] = Field(default_factory=list, max_length=32)


class AiSortModelOutput(BaseModel):
    """Validated structured classification & extraction returned by the AI Sort provider."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    document_type: AiSortBroadType
    subcategory: str | None = None
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    needs_more_pages: bool = False
    needs_review: bool = False
    summary: str
    extracted_metadata: dict[str, Any] = Field(default_factory=dict)
    uncertain_fields: list[str] = Field(default_factory=list, max_length=64)
    page_evidence: list[AiSortPageEvidence] = Field(default_factory=list, max_length=20)
    is_verified: Literal[False] = False

    @field_validator("subcategory", mode="before")
    @classmethod
    def validate_subcategory(cls, value: Any) -> str | None:
        cleaned = _clean_text(value, field_name="subcategory", max_length=64)
        if cleaned is None:
            return None
        normalized = cleaned.lower().replace(" ", "_").replace("-", "_")
        if normalized not in AI_SORT_SUBCATEGORIES:
            return "miscellaneous"
        return normalized

    @field_validator("summary", mode="before")
    @classmethod
    def validate_summary(cls, value: Any) -> str:
        cleaned = _clean_text(value, field_name="summary", max_length=1000)
        if cleaned is None:
            raise ValueError("summary cannot be blank")
        return cleaned

    @field_validator("confidence")
    @classmethod
    def validate_confidence(cls, value: float | None) -> float | None:
        if value is not None and not math.isfinite(value):
            raise ValueError("confidence must be finite")
        return value


class AiSortBatchCreateRequest(BaseModel):
    """Request to enqueue a batch (or single-doc) AI Sort job."""

    model_config = ConfigDict(extra="forbid")

    document_ids: list[uuid.UUID] = Field(min_length=1, max_length=100)
    allow_reclassify: bool = False


class AiSortConfirmItemRequest(BaseModel):
    """User confirmation (or correction) of an AI Sort classification into Vault category."""

    model_config = ConfigDict(extra="forbid")

    document_id: uuid.UUID
    category: DocumentCategory


class AiSortConfirmBatchRequest(BaseModel):
    """Confirm one or multiple AI Sort classifications into Document Vault."""

    model_config = ConfigDict(extra="forbid")

    confirmations: list[AiSortConfirmItemRequest] = Field(min_length=1, max_length=100)
    allow_recategorize: bool = False


class AiSortResultResponse(BaseModel):
    """Owner-scoped AI Sort suggestion and confirmation state for a Document."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_id: uuid.UUID
    status: Literal["pending", "processing", "completed", "failed"]
    document_type: str | None = None
    subcategory: str | None = None
    suggested_category: DocumentCategory | None = None
    confirmed_category: DocumentCategory | None = None
    confirmed_at: datetime | None = None
    pages_inspected: int | None = None
    needs_review: bool = False
    is_verified: Literal[False] = False
    provider_name: str
    model_name: str
    summary: str | None = None
    extracted_data: dict[str, Any] | None = None
    confidence: float | None = None
    uncertain_fields: list[str] = Field(default_factory=list)
    failure_reason: str | None = None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None = None

    @classmethod
    def from_analysis(cls, analysis: Any) -> "AiSortResultResponse":
        """Build AI Sort response strictly from isolated ai_sort_* columns (never Stage 6 fields)."""
        conf = analysis.ai_sort_confidence
        return cls(
            id=analysis.id,
            document_id=analysis.document_id,
            status=analysis.ai_sort_status or "pending",
            document_type=analysis.ai_sort_document_type,
            subcategory=analysis.subcategory,
            suggested_category=analysis.suggested_category,
            confirmed_category=analysis.confirmed_category,
            confirmed_at=analysis.confirmed_at,
            pages_inspected=analysis.pages_inspected,
            needs_review=bool(analysis.needs_review),
            is_verified=False,
            provider_name=analysis.ai_sort_provider_name or "none",
            model_name=analysis.ai_sort_model_name or "none",
            summary=analysis.ai_sort_summary,
            extracted_data=analysis.ai_sort_data,
            confidence=float(conf) if conf is not None else None,
            uncertain_fields=list(analysis.ai_sort_uncertain_fields or []),
            failure_reason=analysis.ai_sort_failure_reason,
            created_at=analysis.created_at,
            updated_at=analysis.updated_at,
            completed_at=analysis.ai_sort_completed_at,
        )


class AiSortJobItemResponse(BaseModel):
    """Per-document item status inside a batch AI Sort job."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    job_id: uuid.UUID
    document_id: uuid.UUID
    status: Literal["pending", "processing", "retrying", "completed", "failed"]
    attempt_count: int
    last_error: str | None = None
    created_at: datetime
    updated_at: datetime


class AiSortJobResponse(BaseModel):
    """Batch AI Sort job status and item-level progress."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    status: Literal["pending", "processing", "completed", "partial_failure", "failed"]
    total_documents: int
    completed_documents: int
    failed_documents: int
    allow_reclassify: bool = False
    started_at: datetime | None = None
    completed_at: datetime | None = None
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime
    items: list[AiSortJobItemResponse] = Field(default_factory=list)
