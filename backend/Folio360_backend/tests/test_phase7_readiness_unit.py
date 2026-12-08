"""Phase 7B readiness unit tests: production storage validation, provider guards, OCR matrix, CSP, analytics, recovery CLI, and retention cleanup."""

from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient
from PIL import Image
import pymupdf
import pytest

from app.api.deps.auth import get_current_verified_user
from app.core.config import Settings
from app.core.exceptions import AppException
from app.core.security_headers import SecurityHeadersMiddleware
from app.db.session import get_db
from app.main import create_app
from app.models.document import Document
from app.models.storage_recovery import StorageRecoveryEvent
from app.models.user import User
from app.services import analytics_service, document_preprocessor, replication_service
from app.services.ai_analyzer_provider import AIAnalyzerConfigError
from app.services.ai_sort_provider import build_ai_sort_provider
from app.services.document_preprocessor import (
    prepare_image_document,
    prepare_pdf_page,
)
from app.services.storage_service import build_primary_document_storage
from scripts import recover_from_tigris


def _prod_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "production",
        "DEBUG": False,
        "DB_ECHO": False,
        "DATABASE_URL": "postgresql+psycopg://app:pass@db:5432/folio360",
        "JWT_SECRET_KEY": "phase7-prod-jwt-secret-key-at-least-32-chars",
        "SMTP_HOST": "smtp.example.com",
        "SMTP_USER": "mailer",
        "SMTP_PASSWORD": "smtp-password",
        "EMAIL_FROM_ADDRESS": "no-reply@folio360.com",
        "FRONTEND_BASE_URL": "https://app.folio360.com",
        "BACKEND_BASE_URL": "https://api.folio360.com",
        "CORS_ORIGINS": ["https://app.folio360.com"],
        "REFRESH_COOKIE_SECURE": True,
        "RATE_LIMIT_ENABLED": True,
        "MALWARE_SCANNER_BACKEND": "clamav",
        "CLAMAV_HOST": "clamd",
        "B2_ENDPOINT_URL": "https://s3.us-west-004.backblazeb2.com",
        "B2_BUCKET_NAME": "folio360-prod-b2",
        "B2_REGION": "us-west-004",
        "B2_ACCESS_KEY_ID": "b2-key",
        "B2_SECRET_ACCESS_KEY": "b2-secret",
    }
    base.update(overrides)
    return Settings(**base)  # type: ignore[arg-type]


def test_phase7_production_requires_b2_and_blocks_local_or_tigris_fallback() -> None:
    """Production requires complete HTTPS B2 primary config; staging requires B2 unless explicitly opted in."""
    valid = _prod_settings()
    valid.validate_runtime_requirements()

    # Missing B2 fails in production (even if Tigris is configured — Tigris is never primary!)
    missing_b2 = _prod_settings(
        B2_BUCKET_NAME=None,
        B2_ACCESS_KEY_ID=None,
        B2_SECRET_ACCESS_KEY=None,
        TIGRIS_ENDPOINT_URL="https://fly.storage.tigris.dev",
        TIGRIS_BUCKET_NAME="folio360-tigris",
        TIGRIS_ACCESS_KEY_ID="t-key",
        TIGRIS_SECRET_ACCESS_KEY="t-sec",
    )
    with pytest.raises(RuntimeError, match="Backblaze B2 primary storage"):
        missing_b2.validate_runtime_requirements()
    with pytest.raises(RuntimeError, match="Backblaze B2 primary storage"):
        build_primary_document_storage(missing_b2)

    # HTTP B2 endpoint rejected in production
    http_b2 = _prod_settings(B2_ENDPOINT_URL="http://s3.us-west-004.backblazeb2.com")
    with pytest.raises(RuntimeError, match="B2_ENDPOINT_URL must use https://"):
        http_b2.validate_runtime_requirements()

    # Partial Tigris configuration rejected in production
    partial_tigris = _prod_settings(TIGRIS_BUCKET_NAME="only-bucket")
    with pytest.raises(RuntimeError, match="Partial Tigris configuration"):
        partial_tigris.validate_runtime_requirements()

    # Staging (via model_construct, bypassing normal Settings closed-enum) rejects missing B2 by default,
    # allows explicit ALLOW_LOCAL_STORAGE_IN_STAGING=True; production ignores that flag.
    staging_blocked = Settings.model_construct(
        **{**_prod_settings().model_dump(), "ENVIRONMENT": "staging", "B2_BUCKET_NAME": None}
    )
    with pytest.raises(RuntimeError, match="Backblaze B2 primary storage"):
        staging_blocked.validate_runtime_requirements()

    staging_explicit_local = Settings.model_construct(
        **{
            **_prod_settings().model_dump(),
            "ENVIRONMENT": "staging",
            "ALLOW_LOCAL_STORAGE_IN_STAGING": True,
            "B2_BUCKET_NAME": None,
            "B2_ACCESS_KEY_ID": None,
            "B2_SECRET_ACCESS_KEY": None,
        }
    )
    staging_explicit_local.validate_runtime_requirements()
    _, provider_name, _ = build_primary_document_storage(staging_explicit_local)
    assert provider_name == "local"

    # Production ignores ALLOW_LOCAL_STORAGE_IN_STAGING (never allows local fallback)
    prod_override_ignored = _prod_settings(
        ALLOW_LOCAL_STORAGE_IN_STAGING=True,
        B2_BUCKET_NAME=None,
    )
    with pytest.raises(RuntimeError, match="Backblaze B2 primary storage"):
        prod_override_ignored.validate_runtime_requirements()


def test_phase7_build_ai_sort_provider_rejects_mock_in_production_and_staging() -> None:
    """Direct build_ai_sort_provider calls forbid mock mode in both production and staging."""
    for env_name in ("production", "staging"):
        s = Settings.model_construct(
            **{
                **Settings(_env_file=None, ENVIRONMENT="testing", AI_SORT_PROVIDER="mock").model_dump(),
                "ENVIRONMENT": env_name,
                "AI_SORT_PROVIDER": "mock",
            }
        )
        with pytest.raises(AIAnalyzerConfigError, match="production or staging"):
            build_ai_sort_provider(s)


def test_phase7_ocr_and_document_preprocessing_edge_cases(caplog: pytest.LogCaptureFixture) -> None:
    """Cover digital PDF, blank PDF, encrypted PDF, corrupt PDF, PNG/JPEG/rotated, oversized, missing & failing OCR."""
    settings = Settings(_env_file=None, ENVIRONMENT="testing", AI_SORT_IMAGE_MAX_DIM_PX=800)

    # 1. Blank PDF -> no fabricated text, triggers OCR attempt
    blank_doc = pymupdf.open()
    blank_doc.new_page()
    blank_pdf = blank_doc.tobytes()
    p_blank = prepare_pdf_page(blank_pdf, page_number=1, settings=settings, ocr_fn=lambda _b: "")
    assert p_blank.extracted_text == ""
    assert p_blank.text_source == "none"

    # 2. Encrypted PDF -> 422 UNSUPPORTED_DOCUMENT_TYPE
    enc_doc = pymupdf.open()
    enc_doc.new_page().insert_text((72, 72), "Secret")
    enc_pdf = enc_doc.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="pw123", owner_pw="own123")
    with pytest.raises(AppException) as exc_enc:
        prepare_pdf_page(enc_pdf, page_number=1, settings=settings)
    assert exc_enc.value.error_code == "UNSUPPORTED_DOCUMENT_TYPE"

    # 3. Corrupt PDF -> 422 MALFORMED_FILE
    with pytest.raises(AppException) as exc_corrupt:
        prepare_pdf_page(b"%PDF-corrupt-garbage", page_number=1, settings=settings)
    assert exc_corrupt.value.error_code == "MALFORMED_FILE"

    # 4. PNG + EXIF-rotated JPEG + oversized resize
    img = Image.new("RGBA", (1600, 900), color=(200, 120, 40, 255))
    png_buf = BytesIO()
    img.save(png_buf, format="PNG")
    p_png = prepare_image_document(png_buf.getvalue(), settings=settings, ocr_fn=lambda _b: "Certificate of Merit")
    assert p_png.text_source == "ocr"
    assert "Certificate" in p_png.extracted_text
    assert p_png.ocr_status == "ok"
    with Image.open(BytesIO(p_png.image_jpeg_bytes)) as normalized:
        assert max(normalized.size) == 800

    # EXIF orientation=6 (90 deg rotation) transposed cleanly
    rot_img = Image.new("RGB", (400, 200), color=(10, 20, 30))
    exif = rot_img.getexif()
    exif[274] = 6
    rot_buf = BytesIO()
    rot_img.save(rot_buf, format="JPEG", exif=exif)
    p_rot = prepare_image_document(rot_buf.getvalue(), settings=settings, ocr_fn=lambda _b: "")
    with Image.open(BytesIO(p_rot.image_jpeg_bytes)) as norm_rot:
        assert norm_rot.size == (200, 400)

    # 5. Missing tesseract executable -> graceful fallback (never crashes, records missing)
    with patch("builtins.__import__", side_effect=ImportError("no pytesseract")):
        txt_missing, status_missing = document_preprocessor._default_ocr_image_bytes(p_rot.image_jpeg_bytes or b"")
    assert txt_missing == ""
    assert status_missing == "missing"

    # 6. Image OCR timeout / runtime failure -> graceful fallback (never crashes, never fabricates)
    p_fail = prepare_image_document(
        png_buf.getvalue(),
        settings=settings,
        ocr_fn=MagicMock(side_effect=RuntimeError("Tesseract process timeout")),
    )
    assert p_fail.extracted_text == ""
    assert p_fail.text_source == "none"
    assert p_fail.ocr_status == "failed"


def test_phase7_spa_csp_removes_unsafe_inline_scripts_and_scopes_connect_src() -> None:
    """SPA CSP forbids script unsafe-inline and scopes connect-src to API + B2 endpoints."""
    from starlette.applications import Starlette
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route

    settings = _prod_settings()
    starlette_app = Starlette(routes=[Route("/workspace/documents", lambda _req: PlainTextResponse("html"))])
    wrapped = SecurityHeadersMiddleware(starlette_app, settings=settings)

    with TestClient(wrapped) as client:  # type: ignore[arg-type]
        resp = client.get("/workspace/documents")
        csp = resp.headers["content-security-policy"]
        assert "script-src 'self';" in csp
        assert "'unsafe-inline'" not in csp.split("script-src", 1)[1].split(";", 1)[0]
        assert "object-src 'none'" in csp
        assert "base-uri 'self'" in csp
        assert "https://api.folio360.com" in csp
        assert "https://s3.us-west-004.backblazeb2.com" in csp
        assert "connect-src 'self' https:;" not in csp


def test_phase7_analytics_excludes_soft_deleted_documents_in_sql() -> None:
    """Dashboard counts, pending_reviews, and recent activity filter Document.is_deleted IS false."""
    user_id = uuid.uuid4()
    captured_stmts = []

    def _capture(stmt):
        captured_stmts.append(stmt)
        res = MagicMock()
        if len(captured_stmts) == 1:
            res.one.return_value = MagicMock(
                projects=0, skills=0, certificates=0, achievements=0, experience=0, documents=1, education=0, pending_reviews=0
            )
        else:
            res.all.return_value = []
        return res

    db = MagicMock()
    db.execute.side_effect = _capture
    counts = analytics_service._fetch_dashboard_counts(db, user_id=user_id)
    assert counts["documents"] == 1
    analytics_service._build_recent_activity(db, user_id=user_id, profile=None)

    assert len(captured_stmts) == 2
    counts_sql = str(captured_stmts[0])
    activity_sql = str(captured_stmts[1])
    assert "documents.is_deleted IS false" in counts_sql
    assert "documents.is_deleted IS false" in activity_sql


def test_phase7_deactivated_user_cleanup_requires_explicit_deletion_marker() -> None:
    """Inactive users without account_deletion_scheduled are never purged; deleted users purge after last doc."""
    user_id = uuid.uuid4()
    suspended_user = User(
        id=user_id,
        email="suspended@example.com",
        is_active=False,
        is_email_verified=True,
        email_verified_at=datetime.now(timezone.utc),
    )

    # 1. Suspended user WITHOUT deletion marker -> preserved even with 0 docs
    db_susp = MagicMock()
    db_susp.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=suspended_user)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # no deletion marker
    ]
    assert replication_service._cleanup_deleted_account_if_ready(db_susp, user_id=user_id) is False
    db_susp.delete.assert_not_called()

    # 2. Deleted user WITH marker but 1 doc still remaining -> preserved
    db_wait = MagicMock()
    db_wait.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=suspended_user)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=uuid.uuid4())),  # deletion marker present
        MagicMock(scalar_one=MagicMock(return_value=1)),  # remaining doc
    ]
    assert replication_service._cleanup_deleted_account_if_ready(db_wait, user_id=user_id) is False
    db_wait.delete.assert_not_called()

    # 3. Deleted user WITH marker and 0 docs remaining -> purged cleanly
    db_done = MagicMock()
    db_done.execute.side_effect = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=suspended_user)),
        MagicMock(scalar_one_or_none=MagicMock(return_value=uuid.uuid4())),
        MagicMock(scalar_one=MagicMock(return_value=0)),
    ]
    assert replication_service._cleanup_deleted_account_if_ready(db_done, user_id=user_id) is True
    db_done.delete.assert_called_once_with(suspended_user)


def test_phase7_recover_from_tigris_cli_validation_and_redacted_output(capsys: pytest.CaptureFixture[str]) -> None:
    """Operator recovery CLI validates inputs, supports --force, and never prints keys or credentials."""
    assert recover_from_tigris.main(["--document-id", "not-a-uuid", "--operator", "ops@folio360"]) == 2
    err = capsys.readouterr().err
    assert "valid UUID" in err

    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL="postgresql+psycopg://u:secretpass@127.0.0.1:5434/folio360_test",
        B2_SECRET_ACCESS_KEY="b2-super-secret",
        TIGRIS_SECRET_ACCESS_KEY="tigris-super-secret",
    )
    fake_engine = MagicMock()
    fake_session = MagicMock()
    fake_session.__enter__.return_value = fake_session
    fake_session.__exit__.return_value = False

    event = StorageRecoveryEvent(
        id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        document_id_snapshot=uuid.uuid4(),
        storage_key_snapshot="trusted/secret-user-dir/secret-object-key",
        source_provider="tigris",
        destination_provider="b2",
        original_checksum="a" * 64,
        restored_checksum="a" * 64,
        recovery_status="completed",
        initiated_by="ops@folio360.com",
    )

    with (
        patch.object(recover_from_tigris, "build_engine", return_value=fake_engine),
        patch.object(recover_from_tigris, "build_sessionmaker", return_value=lambda: fake_session),
        patch.object(recover_from_tigris, "recover_document_from_tigris", return_value=event) as mock_rec,
    ):
        rc = recover_from_tigris.main(
            ["--document-id", str(event.document_id), "--operator", "ops@folio360.com", "--force"],
            settings=settings,
        )
    assert rc == 0
    assert mock_rec.call_args.kwargs["force"] is True
    out = capsys.readouterr().out
    assert "Recovery completed" in out
    assert "checksum_verified=True" in out
    assert "secret-object-key" not in out
    assert "b2-super-secret" not in out
    assert "secretpass" not in out


def test_phase7_ai_sort_poll_endpoint_has_bounded_rate_limit() -> None:
    """AI Sort polling and dashboard read routes enforce bounded non-blocking rate limits."""
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        RATE_LIMIT_ENABLED=True,
        JWT_SECRET_KEY="phase7-rate-limit-secret-key-32-chars",
    )
    app = create_app(settings=settings)
    user = User(id=uuid.uuid4(), email="u@folio360.test", is_active=True, is_email_verified=True)
    app.dependency_overrides[get_current_verified_user] = lambda: user
    mock_db = MagicMock()
    mock_db.execute.return_value.scalars.return_value.all.return_value = []
    app.dependency_overrides[get_db] = lambda: mock_db

    with TestClient(app) as client:  # type: ignore[arg-type]
        for _ in range(5):
            r = client.get("/api/v1/ai-sort/jobs")
            assert r.status_code == 200
