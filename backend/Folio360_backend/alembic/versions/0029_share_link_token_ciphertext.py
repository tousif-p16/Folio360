"""Add encrypted recoverable token_ciphertext column to share_links.

Revision ID: 0029_share_link_token_cipher
Revises: 0028_upload_destination
Create Date: 2026-12-09 20:20:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0029_share_link_token_cipher"
down_revision: Union[str, Sequence[str], None] = "0028_upload_destination"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add nullable token_ciphertext column to share_links."""
    op.add_column(
        "share_links",
        sa.Column("token_ciphertext", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    """Remove token_ciphertext column from share_links."""
    op.drop_column("share_links", "token_ciphertext")
