"""Allow quarantine-rejected or scan-failed documents to clear quarantined storage to deleted.

Revision ID: 0027_rejected_deleted_check
Revises: 0026_ai_sort_analysis_isolation
Create Date: 2026-12-07 20:42:00.000000
"""

from typing import Sequence, Union

from alembic import op

revision: str = "0027_rejected_deleted_check"
down_revision: Union[str, Sequence[str], None] = "0026_ai_sort_analysis_isolation"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_CHECK_0025 = (
    "(storage_state = 'pending_delete' AND is_deleted IS TRUE AND deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after >= deleted_at) OR "
    "(storage_state = 'deleted' AND is_deleted IS TRUE AND deleted_at IS NOT NULL AND (purge_after IS NULL OR purge_after >= deleted_at)) OR "
    "(processing_status = 'ready' AND storage_state = 'trusted' AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL) OR "
    "(processing_status IN ('pending_scan', 'scanning', 'rejected', 'scan_failed') AND storage_state = 'quarantine' AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL)"
)

_CHECK_0027 = (
    "(storage_state = 'pending_delete' AND is_deleted IS TRUE AND deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after >= deleted_at) OR "
    "(storage_state = 'deleted' AND is_deleted IS TRUE AND deleted_at IS NOT NULL AND (purge_after IS NULL OR purge_after >= deleted_at)) OR "
    "(processing_status = 'ready' AND storage_state = 'trusted' AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL) OR "
    "(processing_status IN ('pending_scan', 'scanning') AND storage_state = 'quarantine' AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL) OR "
    "(processing_status IN ('rejected', 'scan_failed') AND storage_state IN ('quarantine', 'deleted') AND is_deleted IS FALSE AND deleted_at IS NULL AND purge_after IS NULL)"
)


def upgrade() -> None:
    """Allow malware-rejected/scan-failed records with deleted quarantine bytes while preserving retention invariants."""
    op.drop_constraint(op.f("ck_documents_status_storage_consistency"), "documents", type_="check")
    op.create_check_constraint(
        "status_storage_consistency",
        "documents",
        _CHECK_0027,
    )


def downgrade() -> None:
    """Restore previous check constraint from 0025."""
    op.drop_constraint(op.f("ck_documents_status_storage_consistency"), "documents", type_="check")
    op.create_check_constraint(
        "status_storage_consistency",
        "documents",
        _CHECK_0025,
    )
