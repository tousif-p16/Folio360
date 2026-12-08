"""SQLAlchemy ORM models for durable PostgreSQL-backed AI Sort batch jobs."""

from datetime import datetime
from typing import Optional
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, TimestampMixin

AI_SORT_JOB_STATUSES: tuple[str, ...] = (
    "pending",
    "processing",
    "completed",
    "partial_failure",
    "failed",
)
AI_SORT_ITEM_STATUSES: tuple[str, ...] = (
    "pending",
    "processing",
    "retrying",
    "completed",
    "failed",
)

_JOB_STATUSES_SQL = ", ".join(f"'{s}'" for s in AI_SORT_JOB_STATUSES)
_ITEM_STATUSES_SQL = ", ".join(f"'{s}'" for s in AI_SORT_ITEM_STATUSES)


class AiSortJob(Base, TimestampMixin):
    """Owner-scoped batch AI Sort job tracking aggregate progress."""

    __tablename__ = "ai_sort_jobs"
    __table_args__ = (
        CheckConstraint(
            f"status IN ({_JOB_STATUSES_SQL})",
            name="status_valid",
        ),
        CheckConstraint(
            "total_documents > 0",
            name="total_documents_positive",
        ),
        CheckConstraint(
            "completed_documents >= 0 AND failed_documents >= 0",
            name="counts_non_negative",
        ),
        CheckConstraint(
            "completed_documents + failed_documents <= total_documents",
            name="counts_bounded",
        ),
        Index("ix_ai_sort_jobs_user_created", "user_id", "created_at"),
        Index("ix_ai_sort_jobs_status_updated", "status", "updated_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(
        String(24),
        default="pending",
        server_default=text("'pending'"),
        nullable=False,
    )
    total_documents: Mapped[int] = mapped_column(
        Integer(),
        nullable=False,
    )
    completed_documents: Mapped[int] = mapped_column(
        Integer(),
        default=0,
        server_default=text("0"),
        nullable=False,
    )
    failed_documents: Mapped[int] = mapped_column(
        Integer(),
        default=0,
        server_default=text("0"),
        nullable=False,
    )
    allow_reclassify: Mapped[bool] = mapped_column(
        Boolean(),
        default=False,
        server_default=text("false"),
        nullable=False,
    )
    started_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    error_message: Mapped[Optional[str]] = mapped_column(
        Text(),
        nullable=True,
    )

    items: Mapped[list["AiSortJobItem"]] = relationship(
        "AiSortJobItem",
        back_populates="job",
        cascade="all, delete-orphan",
    )

    def __repr__(self) -> str:
        return (
            f"<AiSortJob id={self.id!r} user_id={self.user_id!r} "
            f"status={self.status!r}>"
        )


class AiSortJobItem(Base, TimestampMixin):
    """Per-document work item inside an AI Sort batch job (idempotent per job+document)."""

    __tablename__ = "ai_sort_job_items"
    __table_args__ = (
        UniqueConstraint(
            "job_id",
            "document_id",
            name="uq_ai_sort_job_items_job_document",
        ),
        CheckConstraint(
            f"status IN ({_ITEM_STATUSES_SQL})",
            name="status_valid",
        ),
        CheckConstraint(
            "attempt_count >= 0",
            name="attempt_count_non_negative",
        ),
        Index(
            "ix_ai_sort_job_items_status_retry",
            "status",
            "next_retry_at",
            "locked_at",
        ),
        Index("ix_ai_sort_job_items_document_id", "document_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    job_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("ai_sort_jobs.id", ondelete="CASCADE"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(
        String(24),
        default="pending",
        server_default=text("'pending'"),
        nullable=False,
    )
    attempt_count: Mapped[int] = mapped_column(
        SmallInteger(),
        default=0,
        server_default=text("0"),
        nullable=False,
    )
    next_retry_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    locked_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    last_error: Mapped[Optional[str]] = mapped_column(
        Text(),
        nullable=True,
    )

    job: Mapped["AiSortJob"] = relationship(
        "AiSortJob",
        back_populates="items",
    )

    def __repr__(self) -> str:
        return (
            f"<AiSortJobItem id={self.id!r} job_id={self.job_id!r} "
            f"document_id={self.document_id!r} status={self.status!r}>"
        )
