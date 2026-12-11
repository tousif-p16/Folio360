"""Scope storage_purge_jobs uniqueness by (provider, bucket, storage_key).

Revision ID: 0033_storage_purge_bucket_unique
Revises: 0032_storage_purge_queue
Create Date: 2026-12-11 20:45:00.000000
"""

from typing import Sequence, Union

from alembic import op

revision: str = "0033_storage_purge_bucket_unique"
down_revision: Union[str, Sequence[str], None] = "0032_storage_purge_queue"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Replace (provider, storage_key) uniqueness with (provider, bucket, storage_key)."""
    op.drop_constraint(
        "uq_storage_purge_jobs_provider_key",
        "storage_purge_jobs",
        type_="unique",
    )
    op.create_unique_constraint(
        "uq_storage_purge_jobs_provider_bucket_key",
        "storage_purge_jobs",
        ["provider", "bucket", "storage_key"],
        postgresql_nulls_not_distinct=True,
    )


def downgrade() -> None:
    """Restore (provider, storage_key) unique constraint safely on populated tables."""
    op.drop_constraint(
        "uq_storage_purge_jobs_provider_bucket_key",
        "storage_purge_jobs",
        type_="unique",
    )
    op.execute(
        """
        DELETE FROM storage_purge_jobs a
        USING storage_purge_jobs b
        WHERE a.ctid < b.ctid
          AND a.provider = b.provider
          AND a.storage_key = b.storage_key
        """
    )
    op.create_unique_constraint(
        "uq_storage_purge_jobs_provider_key",
        "storage_purge_jobs",
        ["provider", "storage_key"],
    )
