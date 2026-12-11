"""Phase 2 unit tests for ORM models, constraints, retention config, and Alembic 0025 DDL."""

from io import StringIO
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
import pytest
from sqlalchemy import create_mock_engine
from sqlalchemy.schema import CreateIndex, CreateTable

from app.core.config import Settings, get_settings
from app.db.base import Base
from app.models import (
    AiSortJob,
    AiSortJobItem,
    Document,
    DocumentAnalysis,
    DocumentReplica,
    StorageRecoveryEvent,
)
from app.models.document import DOCUMENT_CATEGORIES, DOCUMENT_STORAGE_STATES
from app.models.document_analysis import ANALYZED_DOCUMENT_TYPES

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def test_phase2_retention_days_config_default_and_bounds() -> None:
    """DOCUMENT_DELETE_RETENTION_DAYS defaults to 30 and rejects invalid bounds."""
    settings = Settings(_env_file=None, ENVIRONMENT="testing")
    assert settings.DOCUMENT_DELETE_RETENTION_DAYS == 30

    custom = Settings(_env_file=None, ENVIRONMENT="testing", DOCUMENT_DELETE_RETENTION_DAYS=14)
    assert custom.DOCUMENT_DELETE_RETENTION_DAYS == 14

    with pytest.raises(ValueError):
        Settings(_env_file=None, ENVIRONMENT="testing", DOCUMENT_DELETE_RETENTION_DAYS=0)


def test_phase2_category_and_analysis_type_distinction_preserved() -> None:
    """Document.category remains distinct from DocumentAnalysis.document_type."""
    assert DOCUMENT_CATEGORIES == (
        "marksheet",
        "certificate",
        "resume",
        "identity",
        "project_report",
        "other",
    )
    assert "pending_delete" in DOCUMENT_STORAGE_STATES
    assert "academic" in ANALYZED_DOCUMENT_TYPES
    assert "professional" in ANALYZED_DOCUMENT_TYPES
    assert "marksheet" in ANALYZED_DOCUMENT_TYPES


def test_phase2_models_compile_postgres_ddl_with_constraints() -> None:
    """All Phase 2 tables, unique constraints, FKs, and indexes compile cleanly for PostgreSQL."""
    rendered: list[str] = []

    def _dump(sql, *multiparams, **params) -> None:  # type: ignore[no-untyped-def]
        del multiparams, params
        rendered.append(str(sql.compile(dialect=mock_engine.dialect)))

    mock_engine = create_mock_engine("postgresql+psycopg://", _dump)

    for model in (
        Document,
        DocumentAnalysis,
        DocumentReplica,
        AiSortJob,
        AiSortJobItem,
        StorageRecoveryEvent,
    ):
        table = model.__table__
        ddl = str(CreateTable(table).compile(dialect=mock_engine.dialect))
        assert table.name in ddl
        for idx in table.indexes:
            idx_ddl = str(CreateIndex(idx).compile(dialect=mock_engine.dialect))
            assert idx.name in idx_ddl

    replicas_ddl = str(CreateTable(DocumentReplica.__table__).compile(dialect=mock_engine.dialect))
    assert "uq_document_replicas_document_provider" in replicas_ddl
    assert "ON DELETE CASCADE" in replicas_ddl

    job_items_ddl = str(CreateTable(AiSortJobItem.__table__).compile(dialect=mock_engine.dialect))
    assert "uq_ai_sort_job_items_job_document" in job_items_ddl
    assert "ON DELETE CASCADE" in job_items_ddl

    recovery_ddl = str(CreateTable(StorageRecoveryEvent.__table__).compile(dialect=mock_engine.dialect))
    assert "ON DELETE SET NULL" in recovery_ddl
    assert "document_id_snapshot" in recovery_ddl
    assert "storage_key_snapshot" in recovery_ddl

    doc_ddl = str(CreateTable(Document.__table__).compile(dialect=mock_engine.dialect))
    assert "is_deleted IS TRUE" in doc_ddl
    assert "purge_after >= deleted_at" in doc_ddl

    # Ensure Base.metadata includes all new tables
    assert {
        "document_replicas",
        "ai_sort_jobs",
        "ai_sort_job_items",
        "storage_recovery_events",
    }.issubset(set(Base.metadata.tables.keys()))


def test_phase2_alembic_0025_chain_and_offline_sql(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Alembic 0025 is a single head on top of 0024 and renders reversible upgrade/downgrade SQL."""
    monkeypatch.setenv(
        "MIGRATION_DATABASE_URL",
        "postgresql+psycopg://folio360_test_migrator:pass@127.0.0.1:5434/folio360_test",
    )
    get_settings.cache_clear()
    try:
        cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
        cfg.set_main_option("script_location", str(PROJECT_ROOT / "alembic"))
        script = ScriptDirectory.from_config(cfg)

        heads = script.get_heads()
        assert heads == ["0033_storage_purge_bucket_unique"]

        rev33 = script.get_revision("0033_storage_purge_bucket_unique")
        assert rev33 is not None
        assert rev33.down_revision == "0032_storage_purge_queue"

        rev32 = script.get_revision("0032_storage_purge_queue")
        assert rev32 is not None
        assert rev32.down_revision == "0031_taxonomy_destinations"

        rev31 = script.get_revision("0031_taxonomy_destinations")
        assert rev31 is not None
        assert rev31.down_revision == "0030_document_visibility"

        rev30 = script.get_revision("0030_document_visibility")
        assert rev30 is not None
        assert rev30.down_revision == "0029_share_link_token_cipher"

        rev29 = script.get_revision("0029_share_link_token_cipher")
        assert rev29 is not None
        assert rev29.down_revision == "0028_upload_destination"

        rev28 = script.get_revision("0028_upload_destination")
        assert rev28 is not None
        assert rev28.down_revision == "0027_rejected_deleted_check"

        rev27 = script.get_revision("0027_rejected_deleted_check")
        assert rev27 is not None
        assert rev27.down_revision == "0026_ai_sort_analysis_isolation"

        rev26 = script.get_revision("0026_ai_sort_analysis_isolation")
        assert rev26 is not None
        assert rev26.down_revision == "0025_ai_sort_dual_cloud"

        rev = script.get_revision("0025_ai_sort_dual_cloud")
        assert rev is not None
        assert len(rev.revision) <= 32
        assert len(rev26.revision) <= 32
        assert len(rev27.revision) <= 32
        assert len(rev28.revision) <= 32
        assert len(rev29.revision) <= 32
        assert all(len(r.revision) <= 32 for r in script.walk_revisions())
        assert rev.down_revision == "0024_stage2b5_perf_indexes"

        command.upgrade(cfg, "0024_stage2b5_perf_indexes:0025_ai_sort_dual_cloud", sql=True)
        up_sql = capsys.readouterr().out
        assert "CREATE TABLE document_replicas" in up_sql
        assert "CREATE TABLE ai_sort_jobs" in up_sql
        assert "CREATE TABLE ai_sort_job_items" in up_sql
        assert "CREATE TABLE storage_recovery_events" in up_sql
        assert "uq_document_replicas_document_provider" in up_sql
        assert "uq_ai_sort_job_items_job_document" in up_sql
        assert "is_deleted" in up_sql
        assert "suggested_category" in up_sql
        assert "document_id_snapshot" in up_sql
        assert "purge_after >= deleted_at" in up_sql

        command.downgrade(cfg, "0025_ai_sort_dual_cloud:0024_stage2b5_perf_indexes", sql=True)
        down_sql = capsys.readouterr().out
        assert "DROP TABLE storage_recovery_events" in down_sql
        assert "DROP TABLE ai_sort_job_items" in down_sql
        assert "DROP TABLE ai_sort_jobs" in down_sql
        assert "DROP TABLE document_replicas" in down_sql
        assert "DROP COLUMN purge_after" in down_sql
        assert "DROP COLUMN deleted_at" in down_sql
        assert "DROP COLUMN is_deleted" in down_sql
        assert "DROP COLUMN confirmed_at" in down_sql
        assert "DROP COLUMN suggested_category" in down_sql
        assert "ck_documents_ck_documents_" not in up_sql
        assert "ck_document_analyses_ck_document_analyses_" not in up_sql
        assert "ck_documents_ck_documents_" not in down_sql
        assert "ck_document_analyses_ck_document_analyses_" not in down_sql
        assert "DROP CONSTRAINT ck_documents_storage_state_valid" in up_sql
        assert "DROP CONSTRAINT ck_documents_status_storage_consistency" in up_sql
        assert "DROP CONSTRAINT ck_document_analyses_document_type_valid" in up_sql
        assert "DROP CONSTRAINT ck_document_analyses_pages_inspected_non_negative" in down_sql
        assert "DROP CONSTRAINT ck_document_analyses_confirmed_category_valid" in down_sql
        assert "DROP CONSTRAINT ck_document_analyses_suggested_category_valid" in down_sql
        assert "DROP CONSTRAINT ck_document_analyses_document_type_valid" in down_sql
        assert "DROP CONSTRAINT ck_documents_status_storage_consistency" in down_sql
        assert "DROP CONSTRAINT ck_documents_storage_state_valid" in down_sql

        command.upgrade(cfg, "0025_ai_sort_dual_cloud:0026_ai_sort_analysis_isolation", sql=True)
        up26_sql = capsys.readouterr().out
        assert "ADD COLUMN allow_reclassify" in up26_sql
        assert "ADD COLUMN ai_sort_status" in up26_sql
        assert "ck_document_analyses_ck_document_analyses_" not in up26_sql

        command.downgrade(cfg, "0026_ai_sort_analysis_isolation:0025_ai_sort_dual_cloud", sql=True)
        down26_sql = capsys.readouterr().out
        assert "ck_document_analyses_ck_document_analyses_" not in down26_sql
        assert "DROP CONSTRAINT ck_document_analyses_ai_sort_status_valid" in down26_sql
        assert "DROP CONSTRAINT ck_document_analyses_ai_sort_failure_reason_valid" in down26_sql
        assert "DROP COLUMN ai_sort_status" in down26_sql
        assert "DROP COLUMN allow_reclassify" in down26_sql
    finally:
        get_settings.cache_clear()


def test_phase2_recovery_table_new_in_0025_and_backfill_preserves_deleted_at(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """storage_recovery_events is created in 0025 (no prior table) and backfill preserves deleted_at."""
    monkeypatch.setenv(
        "MIGRATION_DATABASE_URL",
        "postgresql+psycopg://folio360_test_migrator:pass@127.0.0.1:5434/folio360_test",
    )
    get_settings.cache_clear()
    try:
        cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
        cfg.set_main_option("script_location", str(PROJECT_ROOT / "alembic"))
        # Verify storage_recovery_events did not exist before 0025 in Base/0024 SQL
        command.upgrade(cfg, "0024_stage2b5_perf_indexes:0025_ai_sort_dual_cloud", sql=True)
        up_sql = capsys.readouterr().out
        assert "CREATE TABLE storage_recovery_events" in up_sql
        assert "document_id_snapshot UUID NOT NULL" in up_sql
        assert "COALESCE(deleted_at, updated_at, now())" in up_sql
        assert "WHERE storage_state = 'deleted'" in up_sql
    finally:
        get_settings.cache_clear()


def test_phase2_deletion_state_constraint_logic_edge_cases() -> None:
    """Verify deletion-state CHECK expression covers all valid states and rejects contradictions."""
    from sqlalchemy.dialects import postgresql

    ck = next(
        c for c in Document.__table__.constraints if c.name == "ck_documents_status_storage_consistency"
    )
    sql_text = str(ck.sqltext.compile(dialect=postgresql.dialect()))
    assert "is_deleted IS TRUE" in sql_text
    assert "is_deleted IS FALSE" in sql_text
    assert "deleted_at IS NULL AND purge_after IS NULL" in sql_text
    assert "purge_after IS NOT NULL AND purge_after >= deleted_at" in sql_text
    assert "'pending_scan', 'scanning'" in sql_text
    assert "'rejected', 'scan_failed'" in sql_text
    assert "'quarantine', 'deleted'" in sql_text
