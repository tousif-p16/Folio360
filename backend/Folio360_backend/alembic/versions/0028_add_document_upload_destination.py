"""Add upload_destination column to documents table.

Revision ID: 0028_upload_destination
Revises: 0027_rejected_deleted_check
Create Date: 2026-12-08 12:35:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0028_upload_destination"
down_revision: Union[str, Sequence[str], None] = "0027_rejected_deleted_check"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_DESTINATIONS_CHECK = (
    "upload_destination IN ('education', 'document_vault', 'certificates', 'experience')"
)


def upgrade() -> None:
    """Add persistent upload_destination column with safe backward-compatible default."""
    op.add_column(
        "documents",
        sa.Column(
            "upload_destination",
            sa.String(length=32),
            server_default=sa.text("'document_vault'"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "upload_destination_valid",
        "documents",
        _DESTINATIONS_CHECK,
    )
    op.create_index(
        "ix_documents_user_destination",
        "documents",
        ["user_id", "upload_destination"],
        unique=False,
    )


def downgrade() -> None:
    """Remove upload_destination column and its constraints/indexes."""
    op.drop_index("ix_documents_user_destination", table_name="documents")
    op.drop_constraint(
        op.f("ck_documents_upload_destination_valid"),
        "documents",
        type_="check",
    )
    op.drop_column("documents", "upload_destination")
