"""Add academic summary columns to user_profiles and reconcile Resume Studio constraint names.

Revision ID: 0023_profile_academics_resumes
Revises: 0022_portfolio_daily_view_stats
Create Date: 2026-12-03 22:10:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "0023_profile_academics_resumes"
down_revision: Union[str, Sequence[str], None] = "0022_portfolio_daily_view_stats"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _drop_check_constraints(table_name: str, name_like: str, expr_like: str) -> None:
    """Drop check constraints matching name_like or definition substring regardless of PG truncation."""
    op.execute(
        f"""
        DO $$
        DECLARE
            rec record;
        BEGIN
            FOR rec IN
                SELECT conname
                FROM pg_constraint
                WHERE conrelid = '{table_name}'::regclass
                  AND contype = 'c'
                  AND (
                      conname LIKE '{name_like}'
                      OR pg_get_constraintdef(oid) ILIKE '%{expr_like}%'
                  )
            LOOP
                EXECUTE format('ALTER TABLE {table_name} DROP CONSTRAINT IF EXISTS %I', rec.conname);
            END LOOP;
        END $$;
        """
    )


def upgrade() -> None:
    """Add college/department/academic_year/graduation_year and normalize resume/sharing constraints."""
    op.add_column("user_profiles", sa.Column("college", sa.String(length=200), nullable=True))
    op.add_column("user_profiles", sa.Column("department", sa.String(length=150), nullable=True))
    op.add_column("user_profiles", sa.Column("academic_year", sa.String(length=60), nullable=True))
    op.add_column("user_profiles", sa.Column("graduation_year", sa.SmallInteger(), nullable=True))

    op.create_check_constraint(
        "college_valid",
        "user_profiles",
        "college IS NULL OR (college = btrim(college) AND char_length(college) BETWEEN 1 AND 200)",
    )
    op.create_check_constraint(
        "department_valid",
        "user_profiles",
        "department IS NULL OR (department = btrim(department) AND char_length(department) BETWEEN 1 AND 150)",
    )
    op.create_check_constraint(
        "academic_year_valid",
        "user_profiles",
        "academic_year IS NULL OR (academic_year = btrim(academic_year) AND char_length(academic_year) BETWEEN 1 AND 60)",
    )
    op.create_check_constraint(
        "graduation_year_range",
        "user_profiles",
        "graduation_year IS NULL OR graduation_year BETWEEN 1950 AND 2100",
    )

    # Reconcile double-prefixed check constraints created in 0021 and 0022 so ORM metadata
    # and Alembic `check` match cleanly across fresh and upgraded databases.
    _drop_check_constraints("resumes", "%status_valid%", "status")
    op.create_check_constraint(
        "status_valid",
        "resumes",
        "status IN ('draft', 'ready')",
    )

    _drop_check_constraints("resumes", "%content_object%", "jsonb_typeof")
    op.create_check_constraint(
        "content_object",
        "resumes",
        "jsonb_typeof(content) = 'object'",
    )

    _drop_check_constraints("portfolio_view_daily_stats", "%view_count%", "view_count")
    op.create_check_constraint(
        "view_count_non_negative",
        "portfolio_view_daily_stats",
        "view_count >= 0",
    )


def downgrade() -> None:
    """Revert academic summary columns and restore previous constraint names."""
    _drop_check_constraints("portfolio_view_daily_stats", "%view_count%", "view_count")
    op.create_check_constraint(
        "ck_portfolio_view_daily_stats_view_count_non_negative",
        "portfolio_view_daily_stats",
        "view_count >= 0",
    )

    _drop_check_constraints("resumes", "%content_object%", "jsonb_typeof")
    op.create_check_constraint(
        "ck_resumes_content_object",
        "resumes",
        "jsonb_typeof(content) = 'object'",
    )

    _drop_check_constraints("resumes", "%status_valid%", "status")
    op.create_check_constraint(
        "ck_resumes_status_valid",
        "resumes",
        "status IN ('draft', 'ready')",
    )

    op.drop_constraint(op.f("ck_user_profiles_graduation_year_range"), "user_profiles", type_="check")
    op.drop_constraint(op.f("ck_user_profiles_academic_year_valid"), "user_profiles", type_="check")
    op.drop_constraint(op.f("ck_user_profiles_department_valid"), "user_profiles", type_="check")
    op.drop_constraint(op.f("ck_user_profiles_college_valid"), "user_profiles", type_="check")

    op.drop_column("user_profiles", "graduation_year")
    op.drop_column("user_profiles", "academic_year")
    op.drop_column("user_profiles", "department")
    op.drop_column("user_profiles", "college")
