"""Phase 6 unit tests verifying Stage 6 pending_reviews excludes unstarted AI-Sort-only rows."""

from unittest.mock import MagicMock
import uuid

from sqlalchemy.dialects import postgresql

from app.services.analytics_service import _fetch_dashboard_counts


def test_phase6_pending_reviews_sql_excludes_unstarted_ai_sort_only_rows() -> None:
    """_fetch_dashboard_counts compiles a SQL filter distinguishing AI-Sort-only rows from genuine Stage 6 pending reviews."""
    user_id = uuid.uuid4()
    captured_stmt = None

    def _capture_execute(stmt):
        nonlocal captured_stmt
        captured_stmt = stmt
        row = MagicMock(
            projects=1,
            skills=2,
            certificates=0,
            achievements=0,
            experience=0,
            documents=3,
            education=1,
            pending_reviews=1,
        )
        return MagicMock(one=MagicMock(return_value=row))

    db = MagicMock()
    db.execute.side_effect = _capture_execute

    counts = _fetch_dashboard_counts(db, user_id=user_id)
    assert counts["pending_reviews"] == 1
    assert captured_stmt is not None

    compiled = captured_stmt.compile(dialect=postgresql.dialect())
    sql_text = str(compiled)
    params = compiled.params
    # Verify Stage 6 pending/processing filter excludes unstarted AI-Sort-only rows
    assert "document_analyses.status IN" in sql_text
    assert "NOT (document_analyses.status =" in sql_text
    assert "document_analyses.attempts =" in sql_text
    assert "document_analyses.extracted_data IS NULL" in sql_text
    assert "document_analyses.ai_sort_status IS NOT NULL" in sql_text
    assert "document_analyses.provider_name =" in sql_text
    assert 0 in params.values()
    assert "pending" in params.values()
    assert "none" in params.values()
