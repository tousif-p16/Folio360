"""add_resumes_table

Revision ID: 0019_add_resumes_table
Revises: 0018_education_visibility_idx
Create Date: 2026-12-01 10:20:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "0019_add_resumes_table"
down_revision: Union[str, Sequence[str], None] = "0018_education_visibility_idx"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create resumes table for Resume Studio."""
    op.create_table(
        "resumes",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("template_id", sa.Uuid(), nullable=False),
        sa.Column(
            "mode",
            sa.String(length=20),
            server_default=sa.text("'standard'"),
            nullable=False,
        ),
        sa.Column(
            "personal",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column(
            "sections",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "custom_sections",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "overrides",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("analysis_id", sa.Uuid(), nullable=True),
        sa.Column("last_pdf_at", sa.DateTime(timezone=True), nullable=True),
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
            "mode IN ('standard', 'tailored')",
            name=op.f("ck_resumes_mode_valid"),
        ),
        sa.CheckConstraint(
            "title = btrim(title) AND char_length(title) BETWEEN 1 AND 160",
            name=op.f("ck_resumes_title_valid"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(personal) = 'object'",
            name=op.f("ck_resumes_personal_object"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(sections) = 'array'",
            name=op.f("ck_resumes_sections_array"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(custom_sections) = 'array'",
            name=op.f("ck_resumes_custom_sections_array"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(overrides) = 'object'",
            name=op.f("ck_resumes_overrides_object"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_resumes_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_resumes")),
    )
    op.create_index("ix_resumes_user_id", "resumes", ["user_id"], unique=False)
    op.create_index(
        "ix_resumes_user_updated",
        "resumes",
        ["user_id", "updated_at"],
        unique=False,
    )


def downgrade() -> None:
    """Drop resumes table."""
    op.drop_index("ix_resumes_user_updated", table_name="resumes")
    op.drop_index("ix_resumes_user_id", table_name="resumes")
    op.drop_table("resumes")
