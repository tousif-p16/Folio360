"""add_sharing_and_portfolio_views

Revision ID: 0020_add_sharing_and_views
Revises: 0019_add_resumes_table
Create Date: 2026-12-01 10:25:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "0020_add_sharing_and_views"
down_revision: Union[str, Sequence[str], None] = "0019_add_resumes_table"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create share_links and portfolio_view_events tables."""
    op.create_table(
        "share_links",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("label", sa.String(length=120), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("token_prefix", sa.String(length=16), nullable=False),
        sa.Column(
            "items",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "allow_download",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column(
            "access_count",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("last_accessed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "label = btrim(label) AND char_length(label) BETWEEN 1 AND 120",
            name=op.f("ck_share_links_label_valid"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(items) = 'array'",
            name=op.f("ck_share_links_items_array"),
        ),
        sa.CheckConstraint(
            "access_count >= 0",
            name=op.f("ck_share_links_access_count_non_negative"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_share_links_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_share_links")),
    )
    op.create_index("ix_share_links_user_id", "share_links", ["user_id"], unique=False)
    op.create_index(
        "ix_share_links_token_hash", "share_links", ["token_hash"], unique=True
    )

    op.create_table(
        "portfolio_view_events",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "source",
            sa.String(length=24),
            server_default=sa.text("'public'"),
            nullable=False,
        ),
        sa.Column("referrer_domain", sa.String(length=120), nullable=True),
        sa.Column(
            "viewed_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('public', 'qr', 'share_link')",
            name=op.f("ck_portfolio_view_events_source_valid"),
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"],
            ["users.id"],
            name=op.f("fk_portfolio_view_events_owner_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_portfolio_view_events")),
    )
    op.create_index(
        "ix_portfolio_view_events_owner_viewed",
        "portfolio_view_events",
        ["owner_user_id", "viewed_at"],
        unique=False,
    )


def downgrade() -> None:
    """Drop portfolio_view_events and share_links tables."""
    op.drop_index(
        "ix_portfolio_view_events_owner_viewed", table_name="portfolio_view_events"
    )
    op.drop_table("portfolio_view_events")
    op.drop_index("ix_share_links_token_hash", table_name="share_links")
    op.drop_index("ix_share_links_user_id", table_name="share_links")
    op.drop_table("share_links")
