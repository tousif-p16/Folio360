"""SQLAlchemy ORM model for dual-cloud secondary document replica tracking."""

from datetime import datetime
from typing import Optional
import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin

REPLICA_PROVIDERS: tuple[str, ...] = ("tigris",)
REPLICA_STATUSES: tuple[str, ...] = (
    "pending",
    "processing",
    "completed",
    "retrying",
    "failed",
    "deleting",
    "retained",
    "deleted",
)

_REPLICA_PROVIDERS_SQL = ", ".join(f"'{p}'" for p in REPLICA_PROVIDERS)
_REPLICA_STATUSES_SQL = ", ".join(f"'{s}'" for s in REPLICA_STATUSES)


class DocumentReplica(Base, TimestampMixin):
    """Durable PostgreSQL state for secondary cloud object replication and cleanup."""

    __tablename__ = "document_replicas"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "provider",
            name="uq_document_replicas_document_provider",
        ),
        CheckConstraint(
            f"provider IN ({_REPLICA_PROVIDERS_SQL})",
            name="provider_valid",
        ),
        CheckConstraint(
            f"status IN ({_REPLICA_STATUSES_SQL})",
            name="status_valid",
        ),
        CheckConstraint(
            "attempt_count >= 0",
            name="attempt_count_non_negative",
        ),
        CheckConstraint(
            "byte_length IS NULL OR byte_length > 0",
            name="byte_length_positive",
        ),
        CheckConstraint(
            "sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'",
            name="sha256_hex",
        ),
        Index("ix_document_replicas_document_id", "document_id"),
        Index(
            "ix_document_replicas_status_retry",
            "status",
            "next_retry_at",
            "updated_at",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    provider: Mapped[str] = mapped_column(
        String(32),
        default="tigris",
        server_default=text("'tigris'"),
        nullable=False,
    )
    bucket: Mapped[str] = mapped_column(
        String(128),
        nullable=False,
    )
    storage_key: Mapped[str] = mapped_column(
        String(512),
        nullable=False,
    )
    status: Mapped[str] = mapped_column(
        String(24),
        default="pending",
        server_default=text("'pending'"),
        nullable=False,
    )
    sha256: Mapped[Optional[str]] = mapped_column(
        String(64),
        nullable=True,
    )
    byte_length: Mapped[Optional[int]] = mapped_column(
        BigInteger(),
        nullable=True,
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
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    def __repr__(self) -> str:
        return (
            f"<DocumentReplica id={self.id!r} document_id={self.document_id!r} "
            f"provider={self.provider!r} status={self.status!r}>"
        )
