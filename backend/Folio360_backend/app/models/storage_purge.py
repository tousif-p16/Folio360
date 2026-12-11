"""SQLAlchemy ORM model for independent, user-decoupled durable external storage purge jobs."""

from datetime import datetime
from typing import Optional
import uuid

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Index,
    SmallInteger,
    String,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin

PURGE_PROVIDERS: tuple[str, ...] = ("b2", "tigris", "s3", "local")
PURGE_OBJECT_KINDS: tuple[str, ...] = ("document", "project_image", "avatar")
PURGE_STATUSES: tuple[str, ...] = (
    "pending",
    "processing",
    "retrying",
    "completed",
    "failed",
)

_PURGE_PROVIDERS_SQL = ", ".join(f"'{p}'" for p in PURGE_PROVIDERS)
_PURGE_OBJECT_KINDS_SQL = ", ".join(f"'{k}'" for k in PURGE_OBJECT_KINDS)
_PURGE_STATUSES_SQL = ", ".join(f"'{s}'" for s in PURGE_STATUSES)


class StoragePurgeJob(Base, TimestampMixin):
    """
    Durable external object purge queue decoupled from `users.id` and `documents.id`
    (no cascading foreign keys) so cleanup survives permanent account deletion.
    """

    __tablename__ = "storage_purge_jobs"
    __table_args__ = (
        UniqueConstraint(
            "provider",
            "bucket",
            "storage_key",
            name="uq_storage_purge_jobs_provider_bucket_key",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint(
            f"provider IN ({_PURGE_PROVIDERS_SQL})",
            name="provider_valid",
        ),
        CheckConstraint(
            f"object_kind IN ({_PURGE_OBJECT_KINDS_SQL})",
            name="object_kind_valid",
        ),
        CheckConstraint(
            f"status IN ({_PURGE_STATUSES_SQL})",
            name="status_valid",
        ),
        CheckConstraint(
            "attempt_count >= 0",
            name="attempt_count_non_negative",
        ),
        Index(
            "ix_storage_purge_jobs_status_retry",
            "status",
            "next_retry_at",
            "updated_at",
        ),
        Index("ix_storage_purge_jobs_owner_user_id", "owner_user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    bucket: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    storage_key: Mapped[str] = mapped_column(String(512), nullable=False)
    document_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid(as_uuid=True),
        nullable=True,
    )
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        nullable=False,
    )
    object_kind: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="document",
        server_default=text("'document'"),
    )
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="pending",
        server_default=text("'pending'"),
    )
    attempt_count: Mapped[int] = mapped_column(
        SmallInteger,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    next_retry_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    locked_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    last_error: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    def __repr__(self) -> str:
        return (
            f"StoragePurgeJob(id={self.id!s}, provider={self.provider!r}, "
            f"object_kind={self.object_kind!r}, status={self.status!r})"
        )
