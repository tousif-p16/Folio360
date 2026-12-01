"""Add composite (user_id, visibility) index on educations for public profile queries.

Revision ID: 0018_education_visibility_idx
Revises: 0017_education_private_default
Create Date: 2026-11-28 21:25:00.000000
"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0018_education_visibility_idx"
down_revision: Union[str, Sequence[str], None] = "0017_education_private_default"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create ix_educations_user_visibility on educations(user_id, visibility)."""
    op.create_index(
        "ix_educations_user_visibility",
        "educations",
        ["user_id", "visibility"],
        unique=False,
    )


def downgrade() -> None:
    """Drop ix_educations_user_visibility."""
    op.drop_index("ix_educations_user_visibility", table_name="educations")
