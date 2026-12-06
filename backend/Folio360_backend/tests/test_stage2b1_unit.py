"""Stage 2B-1 unit tests: selective GZip compression, ETag matching, and DB pool recycle."""

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
import pytest

from app.core.config import Settings
from app.core.http_caching import build_media_etag, if_none_match_matches
from app.db import session as db_session
from app.main import create_app


def _unit_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "DEBUG": False,
        "JWT_SECRET_KEY": "stage2b1-unit-jwt-secret-key-at-least-32-chars",
        "JWT_ISSUER": "folio360",
        "JWT_AUDIENCE": "folio360-api",
        "FRONTEND_BASE_URL": "http://localhost:5173",
        "BACKEND_BASE_URL": "http://localhost:8000",
        "CORS_ORIGINS": ["http://localhost:5173"],
        "EMAIL_FROM_ADDRESS": "no-reply@folio360.com",
        "RATE_LIMIT_ENABLED": False,
        "MALWARE_SCANNER_BACKEND": "mock",
    }
    base.update(overrides)
    return Settings(**base)  # type: ignore[arg-type]


def test_selective_gzip_compresses_large_eligible_json_and_excludes_small_and_sensitive_paths() -> None:
    """Verify >1KB eligible JSON compresses, <1KB skips, /auth & /account never compress, and headers survive."""
    settings = _unit_settings()
    app = create_app(settings=settings)

    probe = APIRouter(prefix="/api/v1")

    @probe.get("/_probe/large")
    def _probe_large() -> JSONResponse:
        return JSONResponse(
            content={"items": ["folio360-portfolio-entry-" + str(i) for i in range(80)]},
            headers={"Cache-Control": "no-store"},
        )

    @probe.get("/_probe/small")
    def _probe_small() -> JSONResponse:
        return JSONResponse(content={"ok": True})

    @probe.get("/auth/_probe-large")
    def _probe_auth_large() -> JSONResponse:
        return JSONResponse(
            content={"secret_context": ["token-meta-" + str(i) for i in range(80)]},
        )

    @probe.get("/account/_probe-large")
    def _probe_account_large() -> JSONResponse:
        return JSONResponse(
            content={"export_data": ["private-field-" + str(i) for i in range(80)]},
        )

    app.include_router(probe)

    with TestClient(app) as client:  # type: ignore[arg-type]
        # 1. Eligible >1KB response with Accept-Encoding: gzip -> compressed, headers preserved
        res_gz = client.get("/api/v1/_probe/large", headers={"Accept-Encoding": "gzip"})
        assert res_gz.status_code == 200
        assert res_gz.headers.get("content-encoding") == "gzip"
        assert "accept-encoding" in res_gz.headers.get("vary", "").lower()
        assert res_gz.headers.get("cache-control") == "no-store"
        assert res_gz.headers.get("x-content-type-options") == "nosniff"
        assert res_gz.headers.get("x-frame-options") == "DENY"
        assert len(res_gz.json()["items"]) == 80

        # 2. Eligible >1KB response without gzip -> uncompressed and valid
        res_plain = client.get("/api/v1/_probe/large", headers={"Accept-Encoding": "identity"})
        assert res_plain.status_code == 200
        assert res_plain.headers.get("content-encoding") is None
        assert len(res_plain.json()["items"]) == 80

        # 3. Small (<1KB) response -> not compressed even when gzip accepted
        res_small = client.get("/api/v1/_probe/small", headers={"Accept-Encoding": "gzip"})
        assert res_small.status_code == 200
        assert res_small.headers.get("content-encoding") is None
        assert res_small.json() == {"ok": True}

        # 4. /api/v1/auth/* and /api/v1/account/* -> NEVER compressed, retain no-store
        for sensitive_path in ("/api/v1/auth/_probe-large", "/api/v1/account/_probe-large"):
            res_sens = client.get(sensitive_path, headers={"Accept-Encoding": "gzip"})
            assert res_sens.status_code == 200
            assert res_sens.headers.get("content-encoding") is None, f"Compressed {sensitive_path}"
            assert "no-store" in res_sens.headers.get("cache-control", "").lower()
            assert res_sens.headers.get("x-content-type-options") == "nosniff"


def test_media_etag_generation_and_if_none_match_semantics() -> None:
    """Verify deterministic quoted ETag generation and RFC 9110 If-None-Match matching."""
    etag1 = build_media_etag("profile_avatars/u1/img1", "image/png")
    etag2 = build_media_etag("profile_avatars/u1/img1", "image/png")
    etag_other_key = build_media_etag("profile_avatars/u1/img2", "image/png")
    etag_other_mime = build_media_etag("profile_avatars/u1/img1", "image/webp")

    assert etag1 == etag2
    assert etag1.startswith('"') and etag1.endswith('"')
    assert etag1 != etag_other_key
    assert etag1 != etag_other_mime

    assert if_none_match_matches(etag1, etag1) is True
    assert if_none_match_matches(f"W/{etag1}", etag1) is True
    assert if_none_match_matches(f'"other", W/{etag1}, "third"', etag1) is True
    assert if_none_match_matches("*", etag1) is True
    assert if_none_match_matches('"different"', etag1) is False
    assert if_none_match_matches(None, etag1) is False
    assert if_none_match_matches("   ", etag1) is False
    assert if_none_match_matches("unquoted-garbage", etag1) is False


def test_db_pool_recycle_default_and_override(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify DB_POOL_RECYCLE_SECONDS defaults to 1800, honors overrides, and preserves other pool args."""
    captured_calls: list[dict[str, object]] = []

    def _fake_create_engine(url: str, **kwargs: object) -> object:
        captured_calls.append({"url": url, **kwargs})
        return object()

    monkeypatch.setattr(db_session, "create_engine", _fake_create_engine)

    default_settings = _unit_settings(
        DATABASE_URL="postgresql+psycopg://u:p@localhost:5432/folio360_test",
    )
    assert default_settings.DB_POOL_RECYCLE_SECONDS == 1800
    db_session.build_engine(default_settings)

    override_settings = _unit_settings(
        DATABASE_URL="postgresql+psycopg://u:p@localhost:5432/folio360_test",
        DB_POOL_RECYCLE_SECONDS=900,
        DB_POOL_SIZE=8,
        DB_MAX_OVERFLOW=12,
        DB_POOL_TIMEOUT=45,
        DB_CONNECT_TIMEOUT=7,
    )
    db_session.build_engine(override_settings)

    assert len(captured_calls) == 2
    first = captured_calls[0]
    assert first["pool_recycle"] == 1800
    assert first["pool_size"] == 5
    assert first["max_overflow"] == 10
    assert first["pool_timeout"] == 30
    assert first["pool_pre_ping"] is True
    assert first["connect_args"] == {"connect_timeout": 5}

    second = captured_calls[1]
    assert second["pool_recycle"] == 900
    assert second["pool_size"] == 8
    assert second["max_overflow"] == 12
    assert second["pool_timeout"] == 45
    assert second["pool_pre_ping"] is True
    assert second["connect_args"] == {"connect_timeout": 7}
