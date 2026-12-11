"""Create user-decoupled storage_purge_jobs table for permanent account deletion cleanup.

Revision ID: 0032_storage_purge_queue
Revises: 0031_taxonomy_destinations
Create Date: 2026-12-11 20:10:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0032_storage_purge_queue"
down_revision: Union[str, Sequence[str], None] = "0031_taxonomy_destinations"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_PROVIDERS_SQL = "'b2', 'tigris', 's3', 'local'"
_OBJECT_KINDS_SQL = "'document', 'project_image', 'avatar'"
_STATUSES_SQL = "'pending', 'processing', 'retrying', 'completed', 'failed'"


def upgrade() -> None:
    """Create storage_purge_jobs without cascading user/document foreign keys."""
    op.create_table(
        "storage_purge_jobs",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("bucket", sa.String(length=255), nullable=True),
        sa.Column("storage_key", sa.String(length=512), nullable=False),
        sa.Column("document_id", sa.Uuid(), nullable=True),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "object_kind",
            sa.String(length=32),
            server_default=sa.text("'document'"),
            nullable=False,
        ),
        sa.Column(
            "status",
            sa.String(length=32),
            server_default=sa.text("'pending'"),
            nullable=False,
        ),
        sa.Column(
            "attempt_count",
            sa.SmallInteger(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(length=500), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.PrimaryKeyConstraint("id", name=op.f("pk_storage_purge_jobs")),
        sa.UniqueConstraint(
            "provider",
            "storage_key",
            name="uq_storage_purge_jobs_provider_key",
        ),
        sa.CheckConstraint(
            f"provider IN ({_PROVIDERS_SQL})",
            name=op.f("ck_storage_purge_jobs_provider_valid"),
        ),
        sa.CheckConstraint(
            f"object_kind IN ({_OBJECT_KINDS_SQL})",
            name=op.f("ck_storage_purge_jobs_object_kind_valid"),
        ),
        sa.CheckConstraint(
            f"status IN ({_STATUSES_SQL})",
            name=op.f("ck_storage_purge_jobs_status_valid"),
        ),
        sa.CheckConstraint(
            "attempt_count >= 0",
            name=op.f("ck_storage_purge_jobs_attempt_count_non_negative"),
        ),
    )
    op.create_index(
        "ix_storage_purge_jobs_status_retry",
        "storage_purge_jobs",
        ["status", "next_retry_at", "updated_at"],
        unique=False,
    )
    op.create_index(
        "ix_storage_purge_jobs_owner_user_id",
        "storage_purge_jobs",
        ["owner_user_id"],
        unique=False,
    )


def downgrade() -> None:
    """Drop storage_purge_jobs table and indexes."""
    op.drop_index("ix_storage_purge_jobs_owner_user_id", table_name="storage_purge_jobs")
    op.drop_index("ix_storage_purge_jobs_status_retry", table_name="storage_purge_jobs")
    op.drop_table("storage_purge_jobs")
