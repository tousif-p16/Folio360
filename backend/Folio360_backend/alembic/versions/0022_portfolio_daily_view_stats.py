"""add portfolio_view_daily_stats and prune recent view history to 10

Revision ID: 0022_portfolio_daily_view_stats
Revises: 0021_upgrade_resumes_studio
Create Date: 2026-12-01 12:25:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0022_portfolio_daily_view_stats"
down_revision: Union[str, Sequence[str], None] = "0021_upgrade_resumes_studio"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create independent daily aggregate view counters and prune legacy recent events."""
    op.create_table(
        "portfolio_view_daily_stats",
        sa.Column(
            "id",
            sa.Uuid(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("owner_user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("view_date", sa.Date(), nullable=False),
        sa.Column("view_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.CheckConstraint("view_count >= 0", name="ck_portfolio_view_daily_stats_view_count_non_negative"),
        sa.ForeignKeyConstraint(["owner_user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("owner_user_id", "view_date", name="uq_portfolio_view_daily_owner_date"),
    )
    op.create_index(
        "ix_portfolio_view_daily_stats_owner_date",
        "portfolio_view_daily_stats",
        ["owner_user_id", "view_date"],
    )

    # Backfill aggregate daily counts before pruning raw recent-view history
    op.execute(
        """
        INSERT INTO portfolio_view_daily_stats (owner_user_id, view_date, view_count)
        SELECT owner_user_id, (viewed_at AT TIME ZONE 'UTC')::date AS view_date, COUNT(*)::integer AS view_count
        FROM portfolio_view_events
        GROUP BY owner_user_id, (viewed_at AT TIME ZONE 'UTC')::date
        ON CONFLICT (owner_user_id, view_date) DO UPDATE
        SET view_count = portfolio_view_daily_stats.view_count + EXCLUDED.view_count
        """
    )

    # Prune raw recent-view records so at most 10 latest records remain per user
    op.execute(
        """
        DELETE FROM portfolio_view_events
        WHERE id IN (
            SELECT id FROM (
                SELECT id, ROW_NUMBER() OVER (PARTITION BY owner_user_id ORDER BY viewed_at DESC, id DESC) AS rn
                FROM portfolio_view_events
            ) ranked
            WHERE ranked.rn > 10
        )
        """
    )


def downgrade() -> None:
    """Drop independent daily aggregate view counters."""
    op.drop_index("ix_portfolio_view_daily_stats_owner_date", table_name="portfolio_view_daily_stats")
    op.drop_table("portfolio_view_daily_stats")
