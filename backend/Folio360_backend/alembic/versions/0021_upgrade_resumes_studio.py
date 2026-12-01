"""upgrade_resumes_studio

Revision ID: 0021_upgrade_resumes_studio
Revises: 0020_add_sharing_and_views
Create Date: 2026-12-01 11:20:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision: str = "0021_upgrade_resumes_studio"
down_revision: Union[str, Sequence[str], None] = "0020_add_sharing_and_views"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add target_role, status, and editable content JSONB column to resumes."""
    op.add_column(
        "resumes",
        sa.Column("target_role", sa.String(length=160), nullable=True),
    )
    op.add_column(
        "resumes",
        sa.Column(
            "status",
            sa.String(length=24),
            server_default=sa.text("'draft'"),
            nullable=False,
        ),
    )
    op.add_column(
        "resumes",
        sa.Column(
            "content",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_resumes_status_valid",
        "resumes",
        "status IN ('draft', 'ready')",
    )
    op.create_check_constraint(
        "ck_resumes_content_object",
        "resumes",
        "jsonb_typeof(content) = 'object'",
    )


def downgrade() -> None:
    """Revert Resume Studio columns."""
    op.drop_constraint("ck_resumes_content_object", "resumes", type_="check")
    op.drop_constraint("ck_resumes_status_valid", "resumes", type_="check")
    op.drop_column("resumes", "content")
    op.drop_column("resumes", "status")
    op.drop_column("resumes", "target_role")
