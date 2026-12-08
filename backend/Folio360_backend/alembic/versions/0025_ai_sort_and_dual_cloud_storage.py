"""Add Phase 2 AI Sort jobs, dual-cloud replicas, recovery events, and recoverable deletion fields.

Revision ID: 0025_ai_sort_dual_cloud
Revises: 0024_stage2b5_perf_indexes
Create Date: 2026-12-07 14:42:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "0025_ai_sort_dual_cloud"
down_revision: Union[str, Sequence[str], None] = "0024_stage2b5_perf_indexes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_VAULT_CATEGORIES_SQL = "'marksheet', 'certificate', 'resume', 'identity', 'project_report', 'other'"
_OLD_STORAGE_STATES_SQL = "'quarantine', 'trusted', 'deleted'"
_NEW_STORAGE_STATES_SQL = "'quarantine', 'trusted', 'pending_delete', 'deleted'"
_OLD_DOC_TYPES_SQL = "'marksheet', 'certificate', 'other'"
_NEW_DOC_TYPES_SQL = (
    "'marksheet', 'certificate', 'academic', 'professional', 'identity', 'project', 'other'"
)


def upgrade() -> None:
    """Apply Phase 2 schema additions cleanly while preserving existing rows."""
    # 1. Extend documents for primary provider metadata & recoverable deletion
    op.add_column("documents", sa.Column("primary_provider", sa.String(length=32), nullable=True))
    op.add_column("documents", sa.Column("primary_bucket", sa.String(length=128), nullable=True))
    op.add_column(
        "documents",
        sa.Column(
            "is_deleted",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.add_column("documents", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("documents", sa.Column("purge_after", sa.DateTime(timezone=True), nullable=True))

    op.execute(
        sa.text(
            "UPDATE documents "
            "SET is_deleted = TRUE, deleted_at = COALESCE(deleted_at, updated_at, now()) "
            "WHERE storage_state = 'deleted' AND (is_deleted IS FALSE OR deleted_at IS NULL)"
        )
    )

    op.drop_constraint(op.f("ck_documents_storage_state_valid"), "documents", type_="check")
    op.create_check_constraint(
        "storage_state_valid",
        "documents",
        f"storage_state IN ({_NEW_STORAGE_STATES_SQL})",
    )
    op.drop_constraint(op.f("ck_documents_status_storage_consistency"), "documents", type_="check")
    op.create_check_constraint(
        "status_storage_consistency",
        "documents",
        "(storage_state = 'pending_delete' AND is_deleted IS TRUE AND deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after >= deleted_at) OR "
        "(storage_state = 'deleted' AND is_deleted IS TRUE AND deleted_at IS NOT NULL AND (purge_after IS NULL OR purge_after >= deleted_at)) OR "
        "(processing_status = 'ready' AND storage_state = 'trusted' AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL) OR "
        "(processing_status IN ('pending_scan', 'scanning', 'rejected', 'scan_failed') AND storage_state = 'quarantine' AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL)",
    )
    op.create_index(
        "ix_documents_pending_purge",
        "documents",
        ["storage_state", "purge_after"],
        unique=False,
    )

    # 2. Extend document_analyses for AI Sort classification & user confirmation
    op.add_column(
        "document_analyses",
        sa.Column("suggested_category", sa.String(length=32), nullable=True),
    )
    op.add_column(
        "document_analyses",
        sa.Column("subcategory", sa.String(length=64), nullable=True),
    )
    op.add_column(
        "document_analyses",
        sa.Column("pages_inspected", sa.SmallInteger(), nullable=True),
    )
    op.add_column(
        "document_analyses",
        sa.Column(
            "needs_review",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.add_column(
        "document_analyses",
        sa.Column("confirmed_category", sa.String(length=32), nullable=True),
    )
    op.add_column(
        "document_analyses",
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.drop_constraint(
        op.f("ck_document_analyses_document_type_valid"),
        "document_analyses",
        type_="check",
    )
    op.create_check_constraint(
        "document_type_valid",
        "document_analyses",
        f"document_type IS NULL OR document_type IN ({_NEW_DOC_TYPES_SQL})",
    )
    op.create_check_constraint(
        "suggested_category_valid",
        "document_analyses",
        f"suggested_category IS NULL OR suggested_category IN ({_VAULT_CATEGORIES_SQL})",
    )
    op.create_check_constraint(
        "confirmed_category_valid",
        "document_analyses",
        f"confirmed_category IS NULL OR confirmed_category IN ({_VAULT_CATEGORIES_SQL})",
    )
    op.create_check_constraint(
        "pages_inspected_non_negative",
        "document_analyses",
        "pages_inspected IS NULL OR pages_inspected >= 0",
    )
    op.create_index(
        "ix_document_analyses_needs_review",
        "document_analyses",
        ["user_id", "needs_review"],
        unique=False,
    )

    # 3. Create document_replicas
    op.create_table(
        "document_replicas",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column(
            "provider",
            sa.String(length=32),
            server_default=sa.text("'tigris'"),
            nullable=False,
        ),
        sa.Column("bucket", sa.String(length=128), nullable=False),
        sa.Column("storage_key", sa.String(length=512), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            server_default=sa.text("'pending'"),
            nullable=False,
        ),
        sa.Column("sha256", sa.String(length=64), nullable=True),
        sa.Column("byte_length", sa.BigInteger(), nullable=True),
        sa.Column(
            "attempt_count",
            sa.SmallInteger(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("next_retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["documents.id"],
            name=op.f("fk_document_replicas_document_id_documents"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_document_replicas")),
        sa.UniqueConstraint(
            "document_id",
            "provider",
            name="uq_document_replicas_document_provider",
        ),
        sa.CheckConstraint("provider IN ('tigris')", name="provider_valid"),
        sa.CheckConstraint(
            "status IN ('pending', 'processing', 'completed', 'retrying', 'failed', 'deleting', 'retained', 'deleted')",
            name="status_valid",
        ),
        sa.CheckConstraint("attempt_count >= 0", name="attempt_count_non_negative"),
        sa.CheckConstraint(
            "byte_length IS NULL OR byte_length > 0",
            name="byte_length_positive",
        ),
        sa.CheckConstraint(
            "sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'",
            name="sha256_hex",
        ),
    )
    op.create_index(
        "ix_document_replicas_document_id",
        "document_replicas",
        ["document_id"],
        unique=False,
    )
    op.create_index(
        "ix_document_replicas_status_retry",
        "document_replicas",
        ["status", "next_retry_at", "updated_at"],
        unique=False,
    )

    # 4. Create ai_sort_jobs
    op.create_table(
        "ai_sort_jobs",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            server_default=sa.text("'pending'"),
            nullable=False,
        ),
        sa.Column("total_documents", sa.Integer(), nullable=False),
        sa.Column(
            "completed_documents",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "failed_documents",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_ai_sort_jobs_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_sort_jobs")),
        sa.CheckConstraint(
            "status IN ('pending', 'processing', 'completed', 'partial_failure', 'failed')",
            name="status_valid",
        ),
        sa.CheckConstraint("total_documents > 0", name="total_documents_positive"),
        sa.CheckConstraint(
            "completed_documents >= 0 AND failed_documents >= 0",
            name="counts_non_negative",
        ),
        sa.CheckConstraint(
            "completed_documents + failed_documents <= total_documents",
            name="counts_bounded",
        ),
    )
    op.create_index(
        "ix_ai_sort_jobs_user_created",
        "ai_sort_jobs",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_ai_sort_jobs_status_updated",
        "ai_sort_jobs",
        ["status", "updated_at"],
        unique=False,
    )

    # 5. Create ai_sort_job_items
    op.create_table(
        "ai_sort_job_items",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("job_id", sa.Uuid(), nullable=False),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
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
        sa.Column("last_error", sa.Text(), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["job_id"],
            ["ai_sort_jobs.id"],
            name=op.f("fk_ai_sort_job_items_job_id_ai_sort_jobs"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["documents.id"],
            name=op.f("fk_ai_sort_job_items_document_id_documents"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_sort_job_items")),
        sa.UniqueConstraint(
            "job_id",
            "document_id",
            name="uq_ai_sort_job_items_job_document",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'processing', 'retrying', 'completed', 'failed')",
            name="status_valid",
        ),
        sa.CheckConstraint(
            "attempt_count >= 0",
            name="attempt_count_non_negative",
        ),
    )
    op.create_index(
        "ix_ai_sort_job_items_status_retry",
        "ai_sort_job_items",
        ["status", "next_retry_at", "locked_at"],
        unique=False,
    )
    op.create_index(
        "ix_ai_sort_job_items_document_id",
        "ai_sort_job_items",
        ["document_id"],
        unique=False,
    )

    # 6. Create storage_recovery_events
    op.create_table(
        "storage_recovery_events",
        sa.Column(
            "id",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("document_id", sa.Uuid(), nullable=True),
        sa.Column("document_id_snapshot", sa.Uuid(), nullable=False),
        sa.Column("storage_key_snapshot", sa.String(length=512), nullable=True),
        sa.Column("source_provider", sa.String(length=32), nullable=False),
        sa.Column("destination_provider", sa.String(length=32), nullable=False),
        sa.Column("original_checksum", sa.String(length=64), nullable=True),
        sa.Column("restored_checksum", sa.String(length=64), nullable=True),
        sa.Column("recovery_status", sa.String(length=24), nullable=False),
        sa.Column("initiated_by", sa.String(length=128), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["documents.id"],
            name=op.f("fk_storage_recovery_events_document_id_documents"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_storage_recovery_events")),
        sa.CheckConstraint(
            "recovery_status IN ('started', 'completed', 'failed', 'checksum_mismatch')",
            name="recovery_status_valid",
        ),
        sa.CheckConstraint(
            "original_checksum IS NULL OR original_checksum ~ '^[0-9a-f]{64}$'",
            name="original_checksum_hex",
        ),
        sa.CheckConstraint(
            "restored_checksum IS NULL OR restored_checksum ~ '^[0-9a-f]{64}$'",
            name="restored_checksum_hex",
        ),
    )
    op.create_index(
        "ix_storage_recovery_events_document_created",
        "storage_recovery_events",
        ["document_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_storage_recovery_events_snapshot_created",
        "storage_recovery_events",
        ["document_id_snapshot", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    """Revert Phase 2 schema additions."""
    op.drop_index("ix_storage_recovery_events_snapshot_created", table_name="storage_recovery_events")
    op.drop_index("ix_storage_recovery_events_document_created", table_name="storage_recovery_events")
    op.drop_table("storage_recovery_events")

    op.drop_index("ix_ai_sort_job_items_document_id", table_name="ai_sort_job_items")
    op.drop_index("ix_ai_sort_job_items_status_retry", table_name="ai_sort_job_items")
    op.drop_table("ai_sort_job_items")

    op.drop_index("ix_ai_sort_jobs_status_updated", table_name="ai_sort_jobs")
    op.drop_index("ix_ai_sort_jobs_user_created", table_name="ai_sort_jobs")
    op.drop_table("ai_sort_jobs")

    op.drop_index("ix_document_replicas_status_retry", table_name="document_replicas")
    op.drop_index("ix_document_replicas_document_id", table_name="document_replicas")
    op.drop_table("document_replicas")

    op.drop_index("ix_document_analyses_needs_review", table_name="document_analyses")
    op.drop_constraint(
        op.f("ck_document_analyses_pages_inspected_non_negative"),
        "document_analyses",
        type_="check",
    )
    op.drop_constraint(
        op.f("ck_document_analyses_confirmed_category_valid"),
        "document_analyses",
        type_="check",
    )
    op.drop_constraint(
        op.f("ck_document_analyses_suggested_category_valid"),
        "document_analyses",
        type_="check",
    )
    op.drop_constraint(
        op.f("ck_document_analyses_document_type_valid"),
        "document_analyses",
        type_="check",
    )
    op.create_check_constraint(
        "document_type_valid",
        "document_analyses",
        f"document_type IS NULL OR document_type IN ({_OLD_DOC_TYPES_SQL})",
    )
    op.drop_column("document_analyses", "confirmed_at")
    op.drop_column("document_analyses", "confirmed_category")
    op.drop_column("document_analyses", "needs_review")
    op.drop_column("document_analyses", "pages_inspected")
    op.drop_column("document_analyses", "subcategory")
    op.drop_column("document_analyses", "suggested_category")

    op.drop_index("ix_documents_pending_purge", table_name="documents")
    op.drop_constraint(op.f("ck_documents_status_storage_consistency"), "documents", type_="check")
    op.create_check_constraint(
        "status_storage_consistency",
        "documents",
        "(processing_status = 'ready' AND storage_state = 'trusted') OR "
        "(processing_status IN ('pending_scan', 'scanning') AND storage_state = 'quarantine') OR "
        "(processing_status IN ('rejected', 'scan_failed') AND storage_state IN ('quarantine', 'deleted'))",
    )
    op.drop_constraint(op.f("ck_documents_storage_state_valid"), "documents", type_="check")
    op.create_check_constraint(
        "storage_state_valid",
        "documents",
        f"storage_state IN ({_OLD_STORAGE_STATES_SQL})",
    )
    op.drop_column("documents", "purge_after")
    op.drop_column("documents", "deleted_at")
    op.drop_column("documents", "is_deleted")
    op.drop_column("documents", "primary_bucket")
    op.drop_column("documents", "primary_provider")
