"""Default Education visibility and result sharing to private (server_default only).

Revision ID: 0017_education_private_default
Revises: 0016_profile_details_avatar
Create Date: 2026-11-28 20:30:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "0017_education_private_default"
down_revision: Union[str, Sequence[str], None] = "0016_profile_details_avatar"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Change server_default for educations.visibility and show_result_publicly without altering existing rows."""
    op.alter_column(
        "educations",
        "visibility",
        existing_type=sa.String(length=32),
        server_default=sa.text("'private'"),
        existing_nullable=False,
    )
    op.alter_column(
        "educations",
        "show_result_publicly",
        existing_type=sa.Boolean(),
        server_default=sa.text("false"),
        existing_nullable=False,
    )


def downgrade() -> None:
    """Restore original server_default values on educations."""
    op.alter_column(
        "educations",
        "show_result_publicly",
        existing_type=sa.Boolean(),
        server_default=sa.text("true"),
        existing_nullable=False,
    )
    op.alter_column(
        "educations",
        "visibility",
        existing_type=sa.String(length=32),
        server_default=sa.text("'public'"),
        existing_nullable=False,
    )
