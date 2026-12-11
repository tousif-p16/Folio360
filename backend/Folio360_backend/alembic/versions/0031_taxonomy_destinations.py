"""Add taxonomy destination fields to document_analyses and expand ai_sort_document_type check.

Revision ID: 0031_taxonomy_destinations
Revises: 0030_document_visibility
Create Date: 2026-12-10 22:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0031_taxonomy_destinations"
down_revision: Union[str, Sequence[str], None] = "0030_document_visibility"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_DESTINATIONS_SQL = "'education', 'document_vault', 'certificates', 'experience'"

_LEGACY_AI_SORT_TYPES_SQL = (
    "'academic', 'certificate', 'professional', 'identity', 'project', 'other'"
)

_EXPANDED_AI_SORT_TYPES_SQL = (
    "'semester_marksheet', 'grade_card', 'academic_transcript', 'diploma_certificate', "
    "'degree_certificate', 'academic_record', 'other_academic_document', "
    "'course_completion_certificate', 'professional_certification', 'workshop_certificate', "
    "'participation_certificate', 'achievement_certificate', 'other_certificate', "
    "'internship_offer_letter', 'internship_completion_letter', 'internship_experience_letter', "
    "'experience_letter', 'employment_confirmation_letter', 'appointment_letter', "
    "'relieving_letter', 'other_experience_document', "
    "'identity_document', 'resume', 'project_report', 'personal_document', 'other_document', "
    "'academic', 'certificate', 'professional', 'identity', 'project', 'other'"
)


def upgrade() -> None:
    """Persist nullable suggested/confirmed destinations and allow specific canonical taxonomy types."""
    op.add_column(
        "document_analyses",
        sa.Column("suggested_destination", sa.String(length=32), nullable=True),
    )
    op.add_column(
        "document_analyses",
        sa.Column("confirmed_destination", sa.String(length=32), nullable=True),
    )
    op.alter_column(
        "document_analyses",
        "ai_sort_document_type",
        existing_type=sa.String(length=32),
        type_=sa.String(length=64),
        existing_nullable=True,
    )
    op.drop_constraint(
        op.f("ck_document_analyses_ai_sort_document_type_valid"),
        "document_analyses",
        type_="check",
    )
    op.create_check_constraint(
        "ai_sort_document_type_valid",
        "document_analyses",
        f"ai_sort_document_type IS NULL OR ai_sort_document_type IN ({_EXPANDED_AI_SORT_TYPES_SQL})",
    )
    op.create_check_constraint(
        "suggested_destination_valid",
        "document_analyses",
        f"suggested_destination IS NULL OR suggested_destination IN ({_DESTINATIONS_SQL})",
    )
    op.create_check_constraint(
        "confirmed_destination_valid",
        "document_analyses",
        f"confirmed_destination IS NULL OR confirmed_destination IN ({_DESTINATIONS_SQL})",
    )


def downgrade() -> None:
    """Revert destination columns and restore 0026 ai_sort_document_type constraint safely."""
    op.drop_constraint(
        op.f("ck_document_analyses_confirmed_destination_valid"),
        "document_analyses",
        type_="check",
    )
    op.drop_constraint(
        op.f("ck_document_analyses_suggested_destination_valid"),
        "document_analyses",
        type_="check",
    )
    op.drop_constraint(
        op.f("ck_document_analyses_ai_sort_document_type_valid"),
        "document_analyses",
        type_="check",
    )
    op.execute(
        sa.text(
            "UPDATE document_analyses SET ai_sort_document_type = CASE "
            "WHEN ai_sort_document_type IN ('semester_marksheet', 'grade_card', 'academic_transcript', "
            "'diploma_certificate', 'degree_certificate', 'academic_record', 'other_academic_document') THEN 'academic' "
            "WHEN ai_sort_document_type IN ('course_completion_certificate', 'professional_certification', "
            "'workshop_certificate', 'participation_certificate', 'achievement_certificate', 'other_certificate') THEN 'certificate' "
            "WHEN ai_sort_document_type IN ('internship_offer_letter', 'internship_completion_letter', "
            "'internship_experience_letter', 'experience_letter', 'employment_confirmation_letter', "
            "'appointment_letter', 'relieving_letter', 'other_experience_document') THEN 'professional' "
            "WHEN ai_sort_document_type = 'identity_document' THEN 'identity' "
            "WHEN ai_sort_document_type = 'project_report' THEN 'project' "
            "WHEN ai_sort_document_type IN ('resume', 'personal_document', 'other_document') THEN 'other' "
            "ELSE ai_sort_document_type END"
        )
    )
    op.create_check_constraint(
        "ai_sort_document_type_valid",
        "document_analyses",
        f"ai_sort_document_type IS NULL OR ai_sort_document_type IN ({_LEGACY_AI_SORT_TYPES_SQL})",
    )
    op.alter_column(
        "document_analyses",
        "ai_sort_document_type",
        existing_type=sa.String(length=64),
        type_=sa.String(length=32),
        existing_nullable=True,
    )
    op.drop_column("document_analyses", "confirmed_destination")
    op.drop_column("document_analyses", "suggested_destination")
