"""SQLAlchemy ORM models for private sharing links and portfolio view analytics."""

from datetime import date, datetime
from typing import Any, Optional
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin


class ShareLink(Base, TimestampMixin):
    """Expiring private sharing link scoped to specific user-selected items."""

    __tablename__ = "share_links"
    __table_args__ = (
        Index("ix_share_links_user_id", "user_id"),
        Index(
            "ix_share_links_user_created_id",
            "user_id",
            text("created_at DESC"),
            text("id DESC"),
        ),
        Index("ix_share_links_token_hash", "token_hash", unique=True),
        CheckConstraint(
            "label = btrim(label) AND char_length(label) BETWEEN 1 AND 120",
            name="label_valid",
        ),
        CheckConstraint(
            "jsonb_typeof(items) = 'array'",
            name="items_array",
        ),
        CheckConstraint(
            "access_count >= 0",
            name="access_count_non_negative",
        ),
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
    label: Mapped[str] = mapped_column(String(120), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    token_prefix: Mapped[str] = mapped_column(String(16), nullable=False)
    token_ciphertext: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    items: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default=text("'[]'::jsonb"),
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    allow_download: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    access_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    last_accessed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    revoked_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )


class PortfolioViewEvent(Base):
    """Privacy-conscious portfolio view event (no IP address or PII stored)."""

    __tablename__ = "portfolio_view_events"
    __table_args__ = (
        Index("ix_portfolio_view_events_owner_viewed", "owner_user_id", "viewed_at"),
        CheckConstraint(
            "source IN ('public', 'qr', 'share_link')",
            name="source_valid",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    source: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        default="public",
        server_default=text("'public'"),
    )
    referrer_domain: Mapped[Optional[str]] = mapped_column(
        String(120),
        nullable=True,
    )
    viewed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=text("now()"),
    )


class PortfolioViewDailyStat(Base):
    """Per-owner daily aggregate view count preserved independently of pruned recent-view history."""

    __tablename__ = "portfolio_view_daily_stats"
    __table_args__ = (
        UniqueConstraint("owner_user_id", "view_date", name="uq_portfolio_view_daily_owner_date"),
        Index("ix_portfolio_view_daily_stats_owner_date", "owner_user_id", "view_date"),
        CheckConstraint("view_count >= 0", name="view_count_non_negative"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
        nullable=False,
    )
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    view_date: Mapped[date] = mapped_column(Date, nullable=False)
    view_count: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
