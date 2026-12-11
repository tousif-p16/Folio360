"""Phase 2 Quick Sort unit tests: canonical taxonomy, deterministic routing, 0029 migration DDL, and confirmation sync."""

from datetime import datetime, timezone
import hashlib
from pathlib import Path
from unittest.mock import MagicMock
import uuid

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from pydantic import ValidationError
import pytest

from app.core.config import Settings, get_settings
from app.core.exceptions import AppException, ResourceNotFoundError
from app.models.document import DOCUMENT_CATEGORIES, DOCUMENT_UPLOAD_DESTINATIONS, Document
from app.models.document_analysis import DocumentAnalysis
from app.schemas.ai_sort import AiSortConfirmItemRequest, AiSortResultResponse
from app.services import ai_sort_service
from app.services.document_taxonomy import (
    CANONICAL_DOCUMENT_TYPES,
    resolve_classification_routing,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _settings() -> Settings:
    return Settings(_env_file=None, ENVIRONMENT="testing", AI_SORT_PROVIDER="mock")


def _make_doc(
    user_id: uuid.UUID,
    *,
    category: str = "other",
    upload_destination: str = "document_vault",
) -> Document:
    doc_id = uuid.uuid4()
    payload = b"%PDF-1.4\n%%EOF\n"
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Test Doc",
        original_filename="test.pdf",
        category=category,
        upload_destination=upload_destination,
        mime_type="application/pdf",
        size_bytes=len(payload),
        page_count=1,
        sha256=hashlib.sha256(payload).hexdigest(),
        storage_backend="local",
        storage_key=f"trusted/{user_id}/{doc_id}",
        storage_state="trusted",
        primary_provider="local",
        processing_status="ready",
        is_deleted=False,
    )


def test_phase2_taxonomy_covers_every_canonical_type_and_routing_rules() -> None:
    """Every canonical type maps deterministically to valid (category, upload_destination)."""
    expected: dict[str, tuple[str, str]] = {
        # Education
        "semester_marksheet": ("marksheet", "education"),
        "grade_card": ("marksheet", "education"),
        "academic_transcript": ("marksheet", "education"),
        "diploma_certificate": ("certificate", "education"),
        "degree_certificate": ("certificate", "education"),
        "academic_record": ("marksheet", "education"),
        "other_academic_document": ("marksheet", "education"),
        # Certificates
        "course_completion_certificate": ("certificate", "certificates"),
        "professional_certification": ("certificate", "certificates"),
        "workshop_certificate": ("certificate", "certificates"),
        "participation_certificate": ("certificate", "certificates"),
        "achievement_certificate": ("certificate", "certificates"),
        "other_certificate": ("certificate", "certificates"),
        # Experience
        "internship_offer_letter": ("other", "experience"),
        "internship_completion_letter": ("other", "experience"),
        "internship_experience_letter": ("other", "experience"),
        "experience_letter": ("other", "experience"),
        "employment_confirmation_letter": ("other", "experience"),
        "appointment_letter": ("other", "experience"),
        "relieving_letter": ("other", "experience"),
        "other_experience_document": ("other", "experience"),
        # Document Vault
        "identity_document": ("identity", "document_vault"),
        "resume": ("resume", "document_vault"),
        "project_report": ("project_report", "document_vault"),
        "personal_document": ("other", "document_vault"),
        "other_document": ("other", "document_vault"),
    }
    assert set(expected.keys()) == set(CANONICAL_DOCUMENT_TYPES)
    for doc_type, (exp_cat, exp_dest) in expected.items():
        decision = resolve_classification_routing(doc_type)
        assert decision.document_type == doc_type
        assert decision.suggested_category == exp_cat
        assert decision.suggested_destination == exp_dest
        assert decision.suggested_category in DOCUMENT_CATEGORIES
        assert decision.suggested_destination in DOCUMENT_UPLOAD_DESTINATIONS


def test_phase2_legacy_broad_types_and_unknown_fallback_and_certificate_disambiguation() -> None:
    """Legacy broad types + subcategories map safely; unknown types (even with 'certificate') fall back safely."""
    legacy_cases: list[tuple[str | None, str | None, str, str, str]] = [
        ("academic", "degree", "degree_certificate", "certificate", "education"),
        ("academic", "marksheet", "semester_marksheet", "marksheet", "education"),
        ("certificate", "course_completion", "course_completion_certificate", "certificate", "certificates"),
        ("certificate", "degree", "degree_certificate", "certificate", "education"),
        ("professional", "internship", "internship_experience_letter", "other", "experience"),
        ("professional", "experience", "experience_letter", "other", "experience"),
        ("identity", "unknown", "identity_document", "identity", "document_vault"),
        ("project", "unknown", "project_report", "project_report", "document_vault"),
        ("other", "unknown", "other_document", "other", "document_vault"),
        (None, None, "other_document", "other", "document_vault"),
        ("", "", "other_document", "other", "document_vault"),
        ("unmapped_custom_type", None, "other_document", "other", "document_vault"),
        ("birth_certificate", None, "other_document", "other", "document_vault"),
    ]
    for raw_type, raw_sub, exp_type, exp_cat, exp_dest in legacy_cases:
        res = resolve_classification_routing(raw_type, raw_sub)
        assert res.document_type == exp_type, (raw_type, raw_sub, res)
        assert res.suggested_category == exp_cat, (raw_type, raw_sub, res)
        assert res.suggested_destination == exp_dest, (raw_type, raw_sub, res)

    assert resolve_classification_routing("academic", "transcript") == resolve_classification_routing("academic_transcript")
    assert resolve_classification_routing("certificate", "degree_certificate") == resolve_classification_routing("degree_certificate")
    assert resolve_classification_routing("professional", "internship_letter") == resolve_classification_routing("internship_completion_letter")
    assert resolve_classification_routing("professional", "offer_letter") == resolve_classification_routing("appointment_letter")
    assert resolve_classification_routing("identity", "student_id") == resolve_classification_routing("identity_document")
    assert resolve_classification_routing("project", "research_document") == resolve_classification_routing("project_report")


def test_phase2_migration_0029_offline_sql_upgrade_and_downgrade(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Alembic 0031 renders reversible DDL adding nullable destination columns cleanly."""
    monkeypatch.setenv(
        "MIGRATION_DATABASE_URL",
        "postgresql+psycopg://folio360_test_migrator:pass@127.0.0.1:5434/folio360_test",
    )
    get_settings.cache_clear()
    try:
        cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
        cfg.set_main_option("script_location", str(PROJECT_ROOT / "alembic"))
        script = ScriptDirectory.from_config(cfg)
        assert script.get_heads() == ["0033_storage_purge_bucket_unique"]

        command.upgrade(cfg, "0030_document_visibility:0031_taxonomy_destinations", sql=True)
        up_sql = capsys.readouterr().out
        assert "ADD COLUMN suggested_destination VARCHAR(32)" in up_sql
        assert "ADD COLUMN confirmed_destination VARCHAR(32)" in up_sql
        assert "suggested_destination_valid" in up_sql
        assert "confirmed_destination_valid" in up_sql
        assert "internship_completion_letter" in up_sql

        command.downgrade(cfg, "0031_taxonomy_destinations:0030_document_visibility", sql=True)
        down_sql = capsys.readouterr().out
        assert "DROP COLUMN confirmed_destination" in down_sql
        assert "DROP COLUMN suggested_destination" in down_sql
    finally:
        get_settings.cache_clear()


def test_phase2_confirmation_updates_category_and_destination_and_preserves_suggestions() -> None:
    """confirm_ai_sort_results persists both category and upload_destination together, preserving AI suggestions."""
    settings = _settings()
    user_id = uuid.uuid4()
    doc = _make_doc(user_id, category="other", upload_destination="document_vault")
    analysis = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc.id,
        user_id=user_id,
        status="pending",
        ai_sort_status="completed",
        ai_sort_document_type="internship_completion_letter",
        suggested_category="other",
        suggested_destination="experience",
        confirmed_category=None,
        confirmed_destination=None,
        confirmed_at=None,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="gemini",
        ai_sort_model_name="gemini-3.5-flash",
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
    )

    db = MagicMock()
    db.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]

    # User overrides category/destination explicitly -> original suggestions stay intact!
    updated = ai_sort_service.confirm_ai_sort_results(
        db,
        user_id=user_id,
        confirmations=[
            AiSortConfirmItemRequest(
                document_id=doc.id,
                category="certificate",
                upload_destination="certificates",
            )
        ],
        settings=settings,
    )
    assert len(updated) == 1
    assert doc.category == "certificate"
    assert doc.upload_destination == "certificates"
    assert analysis.confirmed_category == "certificate"
    assert analysis.confirmed_destination == "certificates"
    assert analysis.confirmed_at is not None
    assert analysis.suggested_category == "other"
    assert analysis.suggested_destination == "experience"
    assert analysis.ai_sort_document_type == "internship_completion_letter"
    # No verified credential/experience/education records created and no verification status modified
    db.add.assert_not_called()
    assert not hasattr(doc, "is_verified")

    # Repeated identical confirmation is idempotent and does not corrupt state or overwrite confirmed_at
    first_confirmed_at = analysis.confirmed_at
    db_repeat = MagicMock()
    db_repeat.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]
    repeated = ai_sort_service.confirm_ai_sort_results(
        db_repeat,
        user_id=user_id,
        confirmations=[
            AiSortConfirmItemRequest(
                document_id=doc.id,
                category="certificate",
                upload_destination="certificates",
            )
        ],
        settings=settings,
    )
    assert len(repeated) == 1
    assert doc.category == "certificate"
    assert doc.upload_destination == "certificates"
    assert analysis.confirmed_category == "certificate"
    assert analysis.confirmed_destination == "certificates"
    assert analysis.confirmed_at == first_confirmed_at
    assert analysis.suggested_category == "other"
    assert analysis.suggested_destination == "experience"
    db_repeat.add.assert_not_called()

    # Attempting to change destination alone triggers 409 CONFIRMATION_CONFLICT unless allow_recategorize=True
    db_conflict = MagicMock()
    db_conflict.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=analysis)),
    ]
    with pytest.raises(AppException) as exc:
        ai_sort_service.confirm_ai_sort_results(
            db_conflict,
            user_id=user_id,
            confirmations=[
                AiSortConfirmItemRequest(
                    document_id=doc.id,
                    category="certificate",
                    upload_destination="experience",
                )
            ],
            settings=settings,
            allow_recategorize=False,
        )
    assert exc.value.status_code == 409
    assert exc.value.error_code == "CONFIRMATION_CONFLICT"


def test_phase2_confirmation_validation_cross_user_and_legacy_response_safety() -> None:
    """Rejects invalid destination/category/null destination, enforces ownership, and handles legacy analyses."""
    doc_id = uuid.uuid4()

    with pytest.raises(ValidationError):
        AiSortConfirmItemRequest(
            document_id=doc_id,
            category="marksheet",
            upload_destination="invalid_dest",  # type: ignore[arg-type]
        )
    with pytest.raises(ValidationError):
        AiSortConfirmItemRequest(
            document_id=doc_id,
            category="invalid_cat",  # type: ignore[arg-type]
            upload_destination="education",
        )
    with pytest.raises(ValidationError):
        AiSortConfirmItemRequest(
            document_id=doc_id,
            category="marksheet",
            upload_destination=None,
        )

    # Cross-user confirmation rejected with 404 DOCUMENT_NOT_FOUND
    other_db = MagicMock()
    other_db.execute.return_value = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
    with pytest.raises(ResourceNotFoundError) as nf:
        ai_sort_service.confirm_ai_sort_results(
            other_db,
            user_id=uuid.uuid4(),
            confirmations=[
                AiSortConfirmItemRequest(
                    document_id=doc_id,
                    category="other",
                    upload_destination="experience",
                )
            ],
            settings=_settings(),
        )
    assert nf.value.status_code == 404

    # Legacy DocumentAnalysis without destination fields serializes cleanly
    now = datetime.now(timezone.utc)
    legacy = DocumentAnalysis(
        id=uuid.uuid4(),
        document_id=doc_id,
        user_id=uuid.uuid4(),
        status="pending",
        ai_sort_status="completed",
        ai_sort_document_type="professional",
        subcategory="internship_letter",
        suggested_category="other",
        suggested_destination=None,
        confirmed_category=None,
        confirmed_destination=None,
        provider_name="none",
        model_name="none",
        ai_sort_provider_name="gemini",
        ai_sort_model_name="gemini-2.5-flash",
        uncertain_fields=[],
        ai_sort_uncertain_fields=[],
        created_at=now,
        updated_at=now,
    )
    dto = AiSortResultResponse.from_analysis(legacy)
    assert dto.suggested_destination is None
    assert dto.confirmed_destination is None
    assert dto.document_type == "professional"
