"""Add visibility column to documents table.

Revision ID: 0030_document_visibility
Revises: 0029_share_link_token_cipher
Create Date: 2026-12-10 20:10:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0030_document_visibility"
down_revision: Union[str, Sequence[str], None] = "0029_share_link_token_cipher"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_VISIBILITY_CHECK = "visibility IN ('private', 'public')"


def upgrade() -> None:
    """Add private-by-default visibility column to documents table."""
    op.add_column(
        "documents",
        sa.Column(
            "visibility",
            sa.String(length=16),
            server_default=sa.text("'private'"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "visibility_valid",
        "documents",
        _VISIBILITY_CHECK,
    )
    op.create_index(
        "ix_documents_user_visibility",
        "documents",
        ["user_id", "visibility"],
        unique=False,
    )


def downgrade() -> None:
    """Remove visibility column, check constraint, and index."""
    op.drop_index("ix_documents_user_visibility", table_name="documents")
    op.drop_constraint(
        op.f("ck_documents_visibility_valid"),
        "documents",
        type_="check",
    )
    op.drop_column("documents", "visibility")
