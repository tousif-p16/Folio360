"""Unit tests for Folio360 security hardening across headers, CORS, auth, schemas, and rate limits."""

from datetime import datetime, timedelta, timezone
import uuid

from fastapi.testclient import TestClient
import pytest

from app.core.config import Settings
from app.core.logging import sanitize_log_text
from app.core.oauth_middleware import _build_delete_cookie_header
from app.core.security import create_access_token
from app.core.security_headers import SecurityHeadersMiddleware
from app.db.base import escape_like
from app.db.session import get_db
from app.main import create_app
from app.schemas.certificate import AchievementCreate, CertificateCreate
from app.schemas.education import EducationCreate
from app.schemas.experience import ExperienceCreate
from app.schemas.github import GitHubRepoImportItem
from app.schemas.project import ProjectCreate, ProjectImageUpdate
from app.schemas.skill import GapAnalysisRequest, SkillBulkCreateRequest, SkillCreate, SkillUpdate
from app.services import account_service
from app.services.storage_service import S3CompatibleStorage, _resolve_signing_secret


def _build_unit_settings(*, environment: str = "testing", rate_limit_enabled: bool = True) -> Settings:
    is_prod = environment == "production"
    return Settings(
        _env_file=None,
        ENVIRONMENT=environment,
        DEBUG=False,
        DATABASE_URL="postgresql+psycopg://user:pass@127.0.0.1:5432/folio360_test" if is_prod else None,
        JWT_SECRET_KEY="unit-security-hardening-jwt-secret-key-at-least-32-chars",
        JWT_ISSUER="folio360",
        JWT_AUDIENCE="folio360-api",
        FRONTEND_BASE_URL="https://folio360.in" if is_prod else "http://localhost:5173",
        BACKEND_BASE_URL="https://api.folio360.in" if is_prod else "http://localhost:8000",
        CORS_ORIGINS=["https://folio360.in"] if is_prod else ["http://localhost:5173"],
        SMTP_HOST="smtp.example.com",
        SMTP_USER="mailer@folio360.in",
        SMTP_PASSWORD="smtp-secret-value-for-tests",
        EMAIL_FROM_ADDRESS="no-reply@folio360.in",
        REFRESH_COOKIE_SECURE=is_prod,
        RATE_LIMIT_ENABLED=rate_limit_enabled,
        MALWARE_SCANNER_BACKEND="clamav" if is_prod else "mock",
        B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com" if is_prod else None,
        B2_BUCKET_NAME="folio360-prod-b2" if is_prod else None,
        B2_REGION="us-west-004",
        B2_ACCESS_KEY_ID="b2-key-id" if is_prod else None,
        B2_SECRET_ACCESS_KEY="b2-secret-key" if is_prod else None,
        GOOGLE_CLIENT_ID=None,
        GOOGLE_CLIENT_SECRET=None,
        GITHUB_CLIENT_ID=None,
        GITHUB_CLIENT_SECRET=None,
        GITHUB_PORTFOLIO_CLIENT_ID=None,
        GITHUB_PORTFOLIO_CLIENT_SECRET=None,
        OAUTH_ALLOWED_WEB_REDIRECT_URIS=[],
    )


def test_global_security_headers_and_cache_control() -> None:
    """Verify baseline security headers and strict no-store cache headers on API responses."""
    settings = _build_unit_settings(environment="testing", rate_limit_enabled=False)
    app = create_app(settings=settings)
    app.dependency_overrides[get_db] = lambda: object()
    with TestClient(app, raise_server_exceptions=False) as client:  # type: ignore[arg-type]
        health = client.get("/api/v1/health")
        assert health.status_code == 200
        assert health.headers["x-content-type-options"] == "nosniff"
        assert health.headers["x-frame-options"] == "DENY"
        assert health.headers["referrer-policy"] == "no-referrer"
        assert "geolocation=()" in health.headers["permissions-policy"]
        assert "frame-ancestors 'none'" in health.headers["content-security-policy"]
        assert health.headers["cache-control"] == "private, no-store"
        assert health.headers["pragma"] == "no-cache"

        # Auth endpoints must enforce Cache-Control: no-store
        auth_me = client.get("/api/v1/auth/me")
        assert auth_me.status_code == 401
        assert auth_me.headers["cache-control"] == "no-store"
        assert auth_me.headers["pragma"] == "no-cache"


def test_production_disables_docs_sets_hsts_and_rejects_debug() -> None:
    """Verify production mode disables OpenAPI/Swagger/ReDoc, adds HSTS, and blocks DEBUG=True."""
    from starlette.applications import Starlette
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route

    prod_settings = _build_unit_settings(environment="production")
    prod_settings.validate_runtime_requirements()
    app = create_app(settings=prod_settings)
    assert app.docs_url is None
    assert app.redoc_url is None
    assert app.openapi_url is None

    starlette_app = Starlette(
        routes=[Route("/api/v1/health", lambda req: PlainTextResponse("ok"))]
    )
    wrapped = SecurityHeadersMiddleware(starlette_app, settings=prod_settings)
    with TestClient(wrapped) as client:  # type: ignore[arg-type]
        health = client.get("/api/v1/health")
        assert health.status_code == 200
        assert health.headers["strict-transport-security"] == "max-age=31536000; includeSubDomains"
        assert health.headers["x-content-type-options"] == "nosniff"
        assert health.headers["x-frame-options"] == "DENY"

    bad_debug = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        DEBUG=True,
        DATABASE_URL="postgresql+psycopg://user:pass@127.0.0.1:5432/folio360_test",
        JWT_SECRET_KEY="unit-security-hardening-jwt-secret-key-at-least-32-chars",
        FRONTEND_BASE_URL="https://folio360.in",
        CORS_ORIGINS=["https://folio360.in"],
        SMTP_HOST="smtp.example.com",
        SMTP_USER="mailer@folio360.in",
        SMTP_PASSWORD="smtp-secret-value-for-tests",
        EMAIL_FROM_ADDRESS="no-reply@folio360.in",
        REFRESH_COOKIE_SECURE=True,
        MALWARE_SCANNER_BACKEND="clamav",
        GOOGLE_CLIENT_ID=None,
        GOOGLE_CLIENT_SECRET=None,
        GITHUB_CLIENT_ID=None,
        GITHUB_CLIENT_SECRET=None,
        GITHUB_PORTFOLIO_CLIENT_ID=None,
        GITHUB_PORTFOLIO_CLIENT_SECRET=None,
        OAUTH_ALLOWED_WEB_REDIRECT_URIS=[],
    )
    with pytest.raises(RuntimeError, match="DEBUG must be False"):
        bad_debug.validate_runtime_requirements()


def test_cors_explicit_methods_and_headers_no_wildcards() -> None:
    """Verify CORS rejects disallowed origins and does not reflect arbitrary headers."""
    settings = _build_unit_settings(environment="testing")
    app = create_app(settings=settings)
    with TestClient(app) as client:  # type: ignore[arg-type]
        allowed_preflight = client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization, Content-Type, X-CSRF-Token",
            },
        )
        assert allowed_preflight.status_code == 200
        assert allowed_preflight.headers["access-control-allow-origin"] == "http://localhost:5173"
        assert "*" not in allowed_preflight.headers.get("access-control-allow-methods", "")
        assert "*" not in allowed_preflight.headers.get("access-control-allow-headers", "")

        blocked_preflight = client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": "https://evil.example.com",
                "Access-Control-Request-Method": "POST",
            },
        )
        assert "access-control-allow-origin" not in {
            k.lower() for k in blocked_preflight.headers.keys()
        }


def test_unauthenticated_requests_rejected_across_all_protected_modules() -> None:
    """Every protected route group must reject unauthenticated requests with 401."""
    settings = _build_unit_settings(environment="testing", rate_limit_enabled=False)
    app = create_app(settings=settings)
    app.dependency_overrides[get_db] = lambda: object()
    sample_id = uuid.uuid4()
    protected_requests = [
        ("GET", "/api/v1/auth/me"),
        ("GET", "/api/v1/auth/sessions"),
        ("DELETE", f"/api/v1/auth/sessions/{sample_id}"),
        ("POST", "/api/v1/auth/logout-all"),
        ("GET", "/api/v1/account"),
        ("POST", "/api/v1/account/email"),
        ("GET", "/api/v1/account/security-log"),
        ("GET", "/api/v1/account/connections"),
        ("DELETE", "/api/v1/account/connections/google"),
        ("POST", "/api/v1/account/export"),
        ("DELETE", "/api/v1/account"),
        ("GET", "/api/v1/profile/me"),
        ("PATCH", "/api/v1/profile/me"),
        ("GET", "/api/v1/profile/me/visibility"),
        ("GET", "/api/v1/education"),
        ("GET", "/api/v1/documents"),
        ("GET", f"/api/v1/documents/{sample_id}/analysis"),
        ("GET", "/api/v1/projects"),
        ("GET", "/api/v1/github/connection"),
        ("GET", "/api/v1/skills"),
        ("POST", "/api/v1/skills/analyze-gaps"),
        ("GET", "/api/v1/certificates"),
        ("GET", "/api/v1/achievements"),
        ("GET", "/api/v1/experience"),
        ("GET", "/api/v1/analytics/dashboard"),
    ]
    with TestClient(app, raise_server_exceptions=False) as client:  # type: ignore[arg-type]
        for method, path in protected_requests:
            resp = client.request(method, path)
            assert resp.status_code == 401, f"{method} {path} returned {resp.status_code}"


def test_schema_hardening_mass_assignment_sqli_path_traversal_and_bounds() -> None:
    """Verify extra='forbid', control-char rejection, bounds, GitHub traversal, and LIKE escaping."""
    # Mass assignment rejected on Skills schemas
    with pytest.raises(Exception):
        SkillCreate(name="Python", user_id=str(uuid.uuid4()))  # type: ignore[call-arg]
    with pytest.raises(Exception):
        SkillUpdate(name="Python", id=str(uuid.uuid4()))  # type: ignore[call-arg]
    with pytest.raises(Exception):
        GapAnalysisRequest(target_role="Backend\x00Engineer")
    with pytest.raises(Exception):
        SkillBulkCreateRequest(skills=[SkillCreate(name="Go")], extra_field=True)  # type: ignore[call-arg]

    # GitHub repo path traversal rejected
    for bad_repo in ("../user", "owner/..", "owner/.", "../../etc/passwd", "bad owner/repo"):
        with pytest.raises(Exception):
            GitHubRepoImportItem(full_name=bad_repo)
    assert GitHubRepoImportItem(full_name="octocat/hello-world").full_name == "octocat/hello-world"

    # Integer bounds on order fields prevent PostgreSQL int32 overflow 500s
    for schema_cls, kwargs in (
        (ProjectCreate, {"title": "Proj", "summary": "Sum", "order": 10**12}),
        (ProjectImageUpdate, {"order": 10**12}),
        (CertificateCreate, {"name": "Cert", "issuer": "Org", "order": 10**12}),
        (AchievementCreate, {"title": "Win", "order": 10**12}),
        (
            ExperienceCreate,
            {
                "organization": "Acme",
                "role": "Intern",
                "start_date": "2024-01-01",
                "order": 10**12,
            },
        ),
    ):
        with pytest.raises(Exception):
            schema_cls(**kwargs)  # type: ignore[arg-type]

    # Education document_ids capped at 20
    with pytest.raises(Exception):
        EducationCreate(
            institution="MIT",
            degree="B.S.",
            document_ids=[uuid.uuid4() for _ in range(21)],
        )

    # SQL LIKE/ILIKE wildcard escaping
    assert escape_like(r"100%_test\path") == r"100\%\_test\\path"


def test_signing_secret_domain_separation_and_s3_cache_control(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify fallback signing key is domain-separated from JWT_SECRET_KEY and S3 sets Cache-Control."""
    settings = _build_unit_settings(environment="testing")
    derived = _resolve_signing_secret(settings)
    raw_jwt = settings.JWT_SECRET_KEY.get_secret_value().encode("utf-8")  # type: ignore[union-attr]
    assert derived != raw_jwt
    assert len(derived) == 32

    captured_params: dict[str, object] = {}

    class _FakeS3Client:
        def generate_presigned_url(self, operation: str, Params: dict, ExpiresIn: int) -> str:
            captured_params["operation"] = operation
            captured_params["Params"] = Params
            captured_params["ExpiresIn"] = ExpiresIn
            return "https://s3.example.com/bucket/key?X-Amz-Signature=sig"

    monkeypatch.setattr("boto3.client", lambda *args, **kwargs: _FakeS3Client())
    s3_settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        STORAGE_BACKEND="s3",
        S3_BUCKET_NAME="folio360-private",
        S3_ENDPOINT_URL="https://s3.example.com",
        S3_ACCESS_KEY_ID="AKIAEXAMPLE",
        S3_SECRET_ACCESS_KEY="SECRETKEYEXAMPLE",
        JWT_SECRET_KEY="unit-security-hardening-jwt-secret-key-at-least-32-chars",
        GOOGLE_CLIENT_ID=None,
        GOOGLE_CLIENT_SECRET=None,
        GITHUB_CLIENT_ID=None,
        GITHUB_CLIENT_SECRET=None,
        GITHUB_PORTFOLIO_CLIENT_ID=None,
        GITHUB_PORTFOLIO_CLIENT_SECRET=None,
        OAUTH_ALLOWED_WEB_REDIRECT_URIS=[],
    )
    storage = S3CompatibleStorage(settings=s3_settings)
    doc_id = uuid.uuid4()
    url, _ = storage.generate_signed_url(
        document_id=doc_id,
        storage_key=f"trusted/{uuid.uuid4()}/{doc_id}",
        filename="transcript.pdf",
        content_type="application/pdf",
        disposition="inline",
        ttl_seconds=300,
    )
    assert url.startswith("https://s3.example.com/")
    assert captured_params["Params"]["ResponseCacheControl"] == "private, no-store"  # type: ignore[index]


def test_delete_cookie_fallback_includes_secure_and_account_delete_clears_cookie(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify DELETE /account sets cookie deletion header and fallback includes Secure when True."""
    header_secure = _build_delete_cookie_header(
        key="folio360_oauth_binding",
        path="/api/v1/auth/oauth",
        secure=True,
        samesite="lax",
    )
    assert "Max-Age=0" in header_secure
    assert "HttpOnly" in header_secure
    assert "Secure" in header_secure

    settings = _build_unit_settings(environment="testing", rate_limit_enabled=False)
    app = create_app(settings=settings)
    fake_user_id = uuid.uuid4()
    token, _ = create_access_token(user_id=fake_user_id, auth_version=0, settings=settings)

    class _FakeUser:
        id = fake_user_id
        is_active = True
        is_email_verified = True
        auth_version = 0

    from app.api.routes.account import _require_verified_auth_context
    from app.api.deps.auth import AuthenticatedUser

    app.dependency_overrides[get_db] = lambda: object()
    app.dependency_overrides[_require_verified_auth_context] = lambda: AuthenticatedUser(
        user=_FakeUser(),  # type: ignore[arg-type]
        token_ver=0,
    )
    monkeypatch.setattr(account_service, "delete_user_account", lambda *a, **kw: None)

    with TestClient(app) as client:  # type: ignore[arg-type]
        resp = client.request(
            "DELETE",
            "/api/v1/account",
            headers={"Authorization": f"Bearer {token}"},
            json={"confirm": "DELETE"},
        )
        assert resp.status_code == 204
        set_cookie = resp.headers.get("set-cookie", "")
        assert settings.REFRESH_COOKIE_NAME in set_cookie
        assert "Max-Age=0" in set_cookie


def test_rate_limits_on_skills_ai_and_logout_and_sanitized_ai_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify rate limiting on skills AI/bulk and logout, plus sanitized AI error messages."""
    settings = _build_unit_settings(environment="testing", rate_limit_enabled=True)
    app = create_app(settings=settings)
    fake_user_id = uuid.uuid4()
    token, _ = create_access_token(user_id=fake_user_id, auth_version=0, settings=settings)

    class _FakeUser:
        id = fake_user_id
        is_active = True
        is_email_verified = True
        auth_version = 0

    class _EmptyResult:
        def scalars(self):
            return self

        def all(self):
            return []

    class _FakeDB:
        def execute(self, *args, **kwargs):
            return _EmptyResult()

    from app.api.deps.auth import get_current_verified_user
    from app.db.session import get_db
    from app.services.ai_analyzer_provider import AIAnalyzerConfigError

    app.dependency_overrides[get_current_verified_user] = lambda: _FakeUser()
    app.dependency_overrides[get_db] = lambda: _FakeDB()

    def _raise_config_err(**kwargs):
        raise AIAnalyzerConfigError("AI_ANALYZER_API_KEY secret=sk-leak-123 missing")

    monkeypatch.setattr("app.api.routes.skills.analyze_skill_gaps", _raise_config_err)

    with TestClient(app) as client:  # type: ignore[arg-type]
        for idx in range(10):
            r = client.post(
                "/api/v1/skills/analyze-gaps",
                headers={"Authorization": f"Bearer {token}"},
                json={"target_role": f"Engineer {idx}"},
            )
            assert r.status_code == 503
            assert "AI_ANALYZER_API_KEY" not in r.text
            assert "sk-leak-123" not in r.text

        r_limited = client.post(
            "/api/v1/skills/analyze-gaps",
            headers={"Authorization": f"Bearer {token}"},
            json={"target_role": "Engineer 11"},
        )
        assert r_limited.status_code == 429
        assert "retry-after" in {k.lower() for k in r_limited.headers.keys()}

        # Unauthenticated logout rate-limited after 30 requests
        monkeypatch.setattr("app.services.auth_service.logout_current_session", lambda *a, **kw: None)
        for _ in range(30):
            r_out = client.post(
                "/api/v1/auth/logout",
                headers={"X-Client-Type": "mobile"},
                json={},
            )
            assert r_out.status_code == 200
        r_out_limited = client.post(
            "/api/v1/auth/logout",
            headers={"X-Client-Type": "mobile"},
            json={},
        )
        assert r_out_limited.status_code == 429


def test_validation_error_does_not_echo_password_and_logs_redact_secrets() -> None:
    """Verify 422 validation handler strips raw inputs and log sanitizer redacts secrets."""
    settings = _build_unit_settings(environment="testing", rate_limit_enabled=False)
    app = create_app(settings=settings)
    app.dependency_overrides[get_db] = lambda: object()
    secret_pw = "MySuperSecretPassword!999"
    with TestClient(app) as client:  # type: ignore[arg-type]
        resp = client.post(
            "/api/v1/auth/register",
            json={"email": "not-an-email", "password": secret_pw},
        )
        assert resp.status_code == 422
        assert secret_pw not in resp.text

    sanitized = sanitize_log_text(
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig123456 "
        "postgresql://admin:superpass@db.internal:5432/prod "
        "https://folio360.in/cb?code=secretcode123&state=secretstate123"
    )
    assert "eyJhbGciOi" not in sanitized
    assert "superpass" not in sanitized
    assert "secretcode123" not in sanitized
    assert "secretstate123" not in sanitized


def test_request_body_size_limit_middleware_rejects_oversized_payload() -> None:
    """Verify ASGI pre-spool middleware rejects >2 MiB non-upload requests with 413."""
    settings = _build_unit_settings(environment="testing", rate_limit_enabled=False)
    app = create_app(settings=settings)
    app.dependency_overrides[get_db] = lambda: object()

    oversized = b'{"email":"' + (b"a" * (2 * 1024 * 1024 + 100)) + b'"}'
    with TestClient(app) as client:  # type: ignore[arg-type]
        resp = client.post(
            "/api/v1/auth/login",
            headers={"X-Client-Type": "mobile", "Content-Type": "application/json"},
            content=oversized,
        )
        assert resp.status_code == 413
        assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_strip_image_metadata_removes_exif_and_text_chunks() -> None:
    """Verify PNG text/EXIF chunks and JPEG APP1 EXIF segments are stripped safely."""
    import struct
    import zlib
    from app.services.file_validation import (
        sniff_and_validate_project_image_bytes,
        strip_image_metadata,
    )

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = _chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    idat = _chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
    iend = _chunk(b"IEND", b"")
    clean_png = b"\x89PNG\r\n\x1a\n" + ihdr + idat + iend
    dirty_png = b"\x89PNG\r\n\x1a\n" + ihdr + _chunk(b"tEXt", b"Comment\x00GPS:12.9,77.5") + idat + iend

    assert sniff_and_validate_project_image_bytes(dirty_png) == "image/png"
    stripped_png = strip_image_metadata(dirty_png, "image/png")
    assert stripped_png == clean_png
    assert b"GPS:12.9" not in stripped_png
    assert strip_image_metadata(clean_png, "image/png") == clean_png

    # Minimal JPEG with APP1 EXIF segment + SOS + EOI
    exif_seg = b"\xff\xe1" + struct.pack(">H", 10) + b"Exif\x00\x00ab"
    sof_seg = b"\xff\xc0" + struct.pack(">H", 5) + b"\x08\x00\x01"
    sos_seg = b"\xff\xda" + struct.pack(">H", 4) + b"\x01\x00" + b"\x12\x34" + b"\xff\xd9"
    dirty_jpg = b"\xff\xd8" + exif_seg + sof_seg + sos_seg
    assert sniff_and_validate_project_image_bytes(dirty_jpg) == "image/jpeg"
    stripped_jpg = strip_image_metadata(dirty_jpg, "image/jpeg")
    assert b"Exif" not in stripped_jpg
    assert stripped_jpg == b"\xff\xd8" + sof_seg + sos_seg


def test_public_avatar_policy_and_oauth_fresh_reauth() -> None:
    """Verify external avatar host allowlist and OAuth-only fresh-auth enforcement."""
    from app.core.exceptions import AppException
    from app.models.profile import UserProfile
    from app.models.user import User
    from app.services.account_service import _require_fresh_auth_for_oauth_only
    from app.services.profile_service import resolve_public_avatar_url

    settings_default = _build_unit_settings(environment="testing")
    ext_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        profile_picture_url="https://tracker.evil.com/pixel.png",
        avatar_storage_key=None,
    )
    assert resolve_public_avatar_url(ext_profile, settings=settings_default) is None

    first_party_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        profile_picture_url="/api/v1/profile/avatars/123",
        avatar_storage_key="profile_avatars/1/2",
    )
    assert (
        resolve_public_avatar_url(first_party_profile, settings=settings_default)
        == "/api/v1/profile/avatars/123"
    )

    settings_allowed = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        AVATAR_ALLOWED_EXTERNAL_HOSTS=["avatars.githubusercontent.com"],
    )
    gh_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        profile_picture_url="https://avatars.githubusercontent.com/u/1",
        avatar_storage_key=None,
    )
    assert (
        resolve_public_avatar_url(gh_profile, settings=settings_allowed)
        == "https://avatars.githubusercontent.com/u/1"
    )

    class _DummyDB:
        def rollback(self) -> None:
            pass

    oauth_user = User(id=uuid.uuid4(), email="oauth@example.com", password_hash=None)
    stale_iat = int(datetime.now(timezone.utc).timestamp()) - 600
    with pytest.raises(AppException) as exc_info:
        _require_fresh_auth_for_oauth_only(_DummyDB(), user=oauth_user, token_iat=stale_iat)  # type: ignore[arg-type]
    assert exc_info.value.status_code == 403
    assert exc_info.value.details == {"code": "REAUTHENTICATION_REQUIRED"}

    fresh_iat = int(datetime.now(timezone.utc).timestamp()) - 30
    _require_fresh_auth_for_oauth_only(_DummyDB(), user=oauth_user, token_iat=fresh_iat)  # type: ignore[arg-type]


def test_access_token_preserves_explicit_auth_time() -> None:
    """Access tokens must preserve an explicit immutable auth_time distinct from iat."""
    from app.core.security import create_access_token, decode_access_token

    settings = _build_unit_settings(environment="testing")
    user_id = uuid.uuid4()
    original_auth_time = int(datetime.now(timezone.utc).timestamp()) - 600

    token_with_auth_time, _ = create_access_token(
        user_id=user_id,
        auth_version=0,
        settings=settings,
        auth_time=original_auth_time,
    )
    _, _, payload = decode_access_token(token_with_auth_time, settings=settings)
    assert payload["auth_time"] == original_auth_time
    assert payload["iat"] >= original_auth_time + 590

    token_default, _ = create_access_token(
        user_id=user_id,
        auth_version=0,
        settings=settings,
    )
    _, _, default_payload = decode_access_token(token_default, settings=settings)
    assert default_payload["auth_time"] == default_payload["iat"]


def test_github_portfolio_bind_cookie_pkce_roundtrip_and_tamper_rejection() -> None:
    """GitHub portfolio OAuth binding cookie must bind user + state and protect PKCE verifier."""
    from app.core.security import generate_pkce_verifier, hash_opaque_token
    from app.services.github_service import (
        _create_github_bind_cookie,
        _verify_github_bind_cookie,
    )

    settings = _build_unit_settings(environment="testing")
    user_id = uuid.uuid4()
    other_user_id = uuid.uuid4()
    state_hash = hash_opaque_token("opaque-state-token-1234567890")
    other_state_hash = hash_opaque_token("different-state-token-9876543210")
    verifier = generate_pkce_verifier()
    now = datetime.now(timezone.utc)

    cookie = _create_github_bind_cookie(
        user_id=user_id,
        state_hash=state_hash,
        code_verifier=verifier,
        now=now,
        expires_at=now + timedelta(minutes=10),
        settings=settings,
    )
    import base64
    import json

    parts = cookie.split(".")
    assert len(parts) == 3
    padded_payload = parts[1] + "=" * (-len(parts[1]) % 4)
    decoded_payload_bytes = base64.urlsafe_b64decode(padded_payload.encode("ascii"))
    decoded_payload_text = decoded_payload_bytes.decode("utf-8")
    decoded_payload = json.loads(decoded_payload_text)
    assert verifier not in cookie
    assert verifier not in decoded_payload_text
    assert isinstance(decoded_payload.get("pkce_ct"), str)
    assert decoded_payload["pkce_ct"] != verifier

    assert (
        _verify_github_bind_cookie(
            cookie,
            expected_user_id=user_id,
            expected_state_hash=state_hash,
            settings=settings,
        )
        == verifier
    )
    assert (
        _verify_github_bind_cookie(
            None,
            expected_user_id=user_id,
            expected_state_hash=state_hash,
            settings=settings,
        )
        is None
    )
    assert (
        _verify_github_bind_cookie(
            cookie,
            expected_user_id=other_user_id,
            expected_state_hash=state_hash,
            settings=settings,
        )
        is None
    )
    assert (
        _verify_github_bind_cookie(
            cookie,
            expected_user_id=user_id,
            expected_state_hash=other_state_hash,
            settings=settings,
        )
        is None
    )
    assert (
        _verify_github_bind_cookie(
            cookie + "tampered",
            expected_user_id=user_id,
            expected_state_hash=state_hash,
            settings=settings,
        )
        is None
    )


def test_rate_limits_enforced_on_resume_sharing_and_github_disconnect_routes() -> None:
    """Newly hardened resume, sharing, document, and GitHub routes must declare rate limits."""
    from app.api.routes import documents as document_routes
    from app.api.routes import github as github_routes
    from app.api.routes import resumes as resume_routes
    from app.api.routes import sharing as sharing_routes

    expected_routes = {
        ("GET", "/resumes/ai/context"),
        ("PATCH", "/resumes/{resume_id}/config"),
        ("DELETE", "/resumes/{resume_id}"),
        ("POST", "/resumes/{resume_id}/preview"),
        ("POST", "/resumes/{resume_id}/generate-pdf"),
        ("PATCH", "/sharing/links/{link_id}"),
        ("DELETE", "/sharing/links/{link_id}"),
        ("GET", "/sharing/analytics/portfolio"),
        ("DELETE", "/github/connection"),
        ("GET", "/documents/{document_id}/preview"),
        ("GET", "/documents/{document_id}/download"),
    }
    found: set[tuple[str, str]] = set()
    for router in (
        resume_routes.router,
        sharing_routes.router,
        github_routes.router,
        document_routes.router,
    ):
        for route in router.routes:
            path = getattr(route, "path", None)
            methods = getattr(route, "methods", set()) or set()
            for method in methods:
                key = (method, path)
                if key in expected_routes:
                    found.add(key)
                    dep_names = [
                        getattr(getattr(dep, "dependency", None), "__name__", "")
                        for dep in getattr(route, "dependencies", [])
                    ]
                    assert "_enforce_rate_limit" in dep_names, f"Missing rate limit on {key}: {dep_names}"

    assert found == expected_routes


def test_oauth_fresh_auth_guard_fails_closed_when_auth_time_missing() -> None:
    """_require_fresh_auth_for_oauth_only must fail closed when auth_time is None or 0."""
    from app.core.exceptions import AppException
    from app.models.user import User
    from app.services.account_service import _require_fresh_auth_for_oauth_only

    class _DummyDB:
        def rollback(self) -> None:
            pass

    oauth_user = User(id=uuid.uuid4(), email="oauth.failclosed@example.com", password_hash=None)
    for bad_auth_time in (None, 0, -10):
        with pytest.raises(AppException) as exc_info:
            _require_fresh_auth_for_oauth_only(_DummyDB(), user=oauth_user, auth_time=bad_auth_time)  # type: ignore[arg-type]
        assert exc_info.value.status_code == 403
        assert exc_info.value.details == {"code": "REAUTHENTICATION_REQUIRED"}


def test_rate_limiter_concurrency_and_redis_circuit_breaker() -> None:
    """SlidingWindowRateLimiter enforces limits under concurrency and Redis limiter trips circuit breaker."""
    from concurrent.futures import ThreadPoolExecutor

    from app.core.rate_limit import RedisSlidingWindowRateLimiter, SlidingWindowRateLimiter

    limiter = SlidingWindowRateLimiter()

    def _hit(_: int) -> bool:
        allowed, _ = limiter.check_and_record("test:concurrent", "198.51.100.5", limit=5, window_seconds=60)
        return allowed

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(_hit, range(20)))
    assert sum(1 for r in results if r) == 5
    assert sum(1 for r in results if not r) == 15

    # Redis circuit breaker: after 1 Redis failure, subsequent calls within cooldown skip Redis
    script_calls = 0

    class _BrokenRedisClient:
        def register_script(self, _lua: str):
            def _run(**_kwargs):
                nonlocal script_calls
                script_calls += 1
                raise ConnectionError("redis down")
            return _run

    redis_limiter = RedisSlidingWindowRateLimiter(
        _BrokenRedisClient(),
        circuit_breaker_seconds=30.0,
    )
    allowed_1, _ = redis_limiter.check_and_record("test:cb", "198.51.100.6", limit=2, window_seconds=60)
    allowed_2, _ = redis_limiter.check_and_record("test:cb", "198.51.100.6", limit=2, window_seconds=60)
    allowed_3, retry_after = redis_limiter.check_and_record("test:cb", "198.51.100.6", limit=2, window_seconds=60)
    assert allowed_1 is True
    assert allowed_2 is True
    assert allowed_3 is False
    assert retry_after >= 1
    assert script_calls == 1  # Circuit breaker prevented hammering broken Redis on calls 2 and 3


def test_github_non_json_provider_responses_raise_app_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    """Non-JSON or non-dict upstream GitHub responses must raise AppException, never 500."""
    from app.core.exceptions import AppException
    from app.services import github_service

    class _BadJsonResp:
        status_code = 200
        def json(self):
            raise ValueError("not json")

    class _ListJsonResp:
        status_code = 200
        def json(self):
            return ["unexpected", "list"]

    class _FakeClient:
        def __init__(self, resp):
            self._resp = resp
        def __enter__(self):
            return self
        def __exit__(self, *args):
            return False
        def post(self, *args, **kwargs):
            return self._resp
        def get(self, *args, **kwargs):
            return self._resp

    settings = _build_unit_settings(environment="testing")
    for bad_resp in (_BadJsonResp(), _ListJsonResp()):
        monkeypatch.setattr(github_service.httpx, "Client", lambda **kwargs: _FakeClient(bad_resp))
        with pytest.raises(AppException) as exc1:
            github_service._exchange_github_code(
                code="abc",
                code_verifier="v" * 43,
                client_id="cid",
                client_secret="csec",
                redirect_uri="http://localhost:8000/api/v1/github/callback",
                settings=settings,
            )
        assert exc1.value.status_code == 502

        with pytest.raises(AppException) as exc2:
            github_service._fetch_github_user(access_token="gho_tok", settings=settings)
        assert exc2.value.status_code == 502
