"""Isolate Stage 6 Document Analysis fields from AI Sort result fields cleanly.

Revision ID: 0026_ai_sort_analysis_isolation
Revises: 0025_ai_sort_dual_cloud
Create Date: 2026-12-07 15:21:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0026_ai_sort_analysis_isolation"
down_revision: Union[str, Sequence[str], None] = "0025_ai_sort_dual_cloud"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add dedicated AI Sort result columns on document_analyses and allow_reclassify on ai_sort_jobs."""
    op.add_column("ai_sort_jobs", sa.Column("allow_reclassify", sa.Boolean(), server_default=sa.text("false"), nullable=False))

    op.add_column("document_analyses", sa.Column("ai_sort_status", sa.String(length=24), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_document_type", sa.String(length=32), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_provider_name", sa.String(length=32), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_model_name", sa.String(length=128), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_summary", sa.Text(), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_data", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_confidence", sa.Numeric(precision=4, scale=3), nullable=True))
    op.add_column(
        "document_analyses",
        sa.Column(
            "ai_sort_uncertain_fields",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
    )
    op.add_column("document_analyses", sa.Column("ai_sort_failure_reason", sa.String(length=64), nullable=True))
    op.add_column("document_analyses", sa.Column("ai_sort_completed_at", sa.DateTime(timezone=True), nullable=True))

    op.create_check_constraint(
        "ai_sort_status_valid",
        "document_analyses",
        "ai_sort_status IS NULL OR ai_sort_status IN ('pending', 'processing', 'completed', 'failed')",
    )
    op.create_check_constraint(
        "ai_sort_document_type_valid",
        "document_analyses",
        "ai_sort_document_type IS NULL OR ai_sort_document_type IN ('academic', 'certificate', 'professional', 'identity', 'project', 'other')",
    )
    op.create_check_constraint(
        "ai_sort_confidence_range",
        "document_analyses",
        "ai_sort_confidence IS NULL OR (ai_sort_confidence >= 0 AND ai_sort_confidence <= 1)",
    )
    op.create_check_constraint(
        "ai_sort_uncertain_fields_array",
        "document_analyses",
        "jsonb_typeof(ai_sort_uncertain_fields) = 'array'",
    )
    op.create_check_constraint(
        "ai_sort_failure_reason_valid",
        "document_analyses",
        "ai_sort_failure_reason IS NULL OR ai_sort_failure_reason IN ('provider_not_configured', 'provider_unavailable', 'provider_timeout', 'provider_rate_limited', 'invalid_provider_output', 'unsupported_content', 'analysis_error')",
    )


def downgrade() -> None:
    """Revert isolated AI Sort analysis columns cleanly."""
    op.drop_constraint(op.f("ck_document_analyses_ai_sort_failure_reason_valid"), "document_analyses", type_="check")
    op.drop_constraint(op.f("ck_document_analyses_ai_sort_uncertain_fields_array"), "document_analyses", type_="check")
    op.drop_constraint(op.f("ck_document_analyses_ai_sort_confidence_range"), "document_analyses", type_="check")
    op.drop_constraint(op.f("ck_document_analyses_ai_sort_document_type_valid"), "document_analyses", type_="check")
    op.drop_constraint(op.f("ck_document_analyses_ai_sort_status_valid"), "document_analyses", type_="check")

    op.drop_column("document_analyses", "ai_sort_completed_at")
    op.drop_column("document_analyses", "ai_sort_failure_reason")
    op.drop_column("document_analyses", "ai_sort_uncertain_fields")
    op.drop_column("document_analyses", "ai_sort_confidence")
    op.drop_column("document_analyses", "ai_sort_data")
    op.drop_column("document_analyses", "ai_sort_summary")
    op.drop_column("document_analyses", "ai_sort_model_name")
    op.drop_column("document_analyses", "ai_sort_provider_name")
    op.drop_column("document_analyses", "ai_sort_document_type")
    op.drop_column("document_analyses", "ai_sort_status")

    op.drop_column("ai_sort_jobs", "allow_reclassify")
