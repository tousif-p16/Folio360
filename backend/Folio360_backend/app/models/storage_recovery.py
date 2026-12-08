"""SQLAlchemy ORM model for controlled dual-cloud storage recovery audit events."""

from datetime import datetime
from typing import Optional
import uuid

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

RECOVERY_STATUSES: tuple[str, ...] = (
    "started",
    "completed",
    "failed",
    "checksum_mismatch",
)
_RECOVERY_STATUSES_SQL = ", ".join(f"'{s}'" for s in RECOVERY_STATUSES)


class StorageRecoveryEvent(Base):
    """Immutable audit record of controlled Tigris -> Backblaze B2 recovery actions."""

    __tablename__ = "storage_recovery_events"
    __table_args__ = (
        CheckConstraint(
            f"recovery_status IN ({_RECOVERY_STATUSES_SQL})",
            name="recovery_status_valid",
        ),
        CheckConstraint(
            "original_checksum IS NULL OR original_checksum ~ '^[0-9a-f]{64}$'",
            name="original_checksum_hex",
        ),
        CheckConstraint(
            "restored_checksum IS NULL OR restored_checksum ~ '^[0-9a-f]{64}$'",
            name="restored_checksum_hex",
        ),
        Index("ix_storage_recovery_events_document_created", "document_id", "created_at"),
        Index("ix_storage_recovery_events_snapshot_created", "document_id_snapshot", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    document_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("documents.id", ondelete="SET NULL"),
        nullable=True,
    )
    document_id_snapshot: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        nullable=False,
    )
    storage_key_snapshot: Mapped[Optional[str]] = mapped_column(
        String(512),
        nullable=True,
    )
    source_provider: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
    )
    destination_provider: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
    )
    original_checksum: Mapped[Optional[str]] = mapped_column(
        String(64),
        nullable=True,
    )
    restored_checksum: Mapped[Optional[str]] = mapped_column(
        String(64),
        nullable=True,
    )
    recovery_status: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
    )
    initiated_by: Mapped[str] = mapped_column(
        String(128),
        nullable=False,
    )
    error_message: Mapped[Optional[str]] = mapped_column(
        Text(),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<StorageRecoveryEvent id={self.id!r} document_id={self.document_id!r} "
            f"status={self.recovery_status!r}>"
        )
