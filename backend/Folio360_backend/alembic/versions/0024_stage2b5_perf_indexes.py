"""Add Stage 2B-5 additive PostgreSQL performance indexes concurrently.

Revision ID: 0024_stage2b5_perf_indexes
Revises: 0023_profile_academics_resumes
Create Date: 2026-12-06 16:20:00.000000

Migration safety notes:
- Uses `op.get_context().autocommit_block()` with `postgresql_concurrently=True`
  so PostgreSQL builds each index without holding a SHARE write lock.
- Does NOT pass `if_not_exists=True` on create_index: if a previous failed
  concurrent build left an INVALID index (`pg_index.indisvalid = false`),
  failing loudly prevents silently advancing `alembic_version` over a broken index.
- Manual recovery if a concurrent build fails mid-flight:
    1. Inspect `SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE NOT indisvalid;`
    2. Run `DROP INDEX CONCURRENTLY IF EXISTS <invalid_index_name>;`
    3. Re-run `alembic upgrade head`.
- Downgrade uses `DROP INDEX CONCURRENTLY IF EXISTS` so partial rollbacks succeed cleanly.
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "0024_stage2b5_perf_indexes"
down_revision: Union[str, Sequence[str], None] = "0023_profile_academics_resumes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_EXPLORE_PARTIAL_WHERE = (
    "profile_completed IS TRUE "
    "AND slug IS NOT NULL "
    "AND ((visibility_settings -> 'public_enabled') IS NULL "
    "OR (visibility_settings ->> 'public_enabled') = 'true') "
    "AND (visibility_settings ->> 'discoverable') = 'true'"
)


def upgrade() -> None:
    """Create the three additive Stage 2B-5 performance indexes concurrently."""
    with op.get_context().autocommit_block():
        op.create_index(
            "ix_user_profiles_explore_discoverable",
            "user_profiles",
            [sa.text("updated_at DESC"), sa.text("id DESC")],
            unique=False,
            postgresql_concurrently=True,
            postgresql_include=["user_id"],
            postgresql_where=sa.text(_EXPLORE_PARTIAL_WHERE),
        )
        op.create_index(
            "ix_skills_user_created",
            "skills",
            ["user_id", sa.text("created_at DESC")],
            unique=False,
            postgresql_concurrently=True,
        )
        op.create_index(
            "ix_share_links_user_created_id",
            "share_links",
            ["user_id", sa.text("created_at DESC"), sa.text("id DESC")],
            unique=False,
            postgresql_concurrently=True,
        )


def downgrade() -> None:
    """Drop the three Stage 2B-5 performance indexes concurrently."""
    with op.get_context().autocommit_block():
        op.drop_index(
            "ix_share_links_user_created_id",
            table_name="share_links",
            postgresql_concurrently=True,
            if_exists=True,
        )
        op.drop_index(
            "ix_skills_user_created",
            table_name="skills",
            postgresql_concurrently=True,
            if_exists=True,
        )
        op.drop_index(
            "ix_user_profiles_explore_discoverable",
            table_name="user_profiles",
            postgresql_concurrently=True,
            if_exists=True,
        )
