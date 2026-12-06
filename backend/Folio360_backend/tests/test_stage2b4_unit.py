"""Stage 2B-4 unit tests: S3 client caching, HTTPX connection pooling, and lifespan ownership."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import threading
import time
from typing import Any

from fastapi.testclient import TestClient
import httpx
from pydantic import ValidationError
import pytest

from app.core.config import Settings
from app.core import http_client as http_client_mod
from app.main import create_app
from app.services import (
    ai_analyzer_provider,
    github_service,
    resume_ai_service,
    skill_analysis_service,
    skill_import_service,
    storage_service,
)


def _s3_settings(
    *,
    endpoint: str = "https://r2.example.com",
    region: str = "auto",
    bucket: str = "folio360-test",
    access_key: str = "AKIA_TEST_KEY_1",
    secret_key: str = "SECRET_TEST_KEY_1",
    force_path_style: bool = True,
    max_pool: int = 50,
    connect_timeout: float = 5.0,
    read_timeout: float = 30.0,
    http_max_conn: int = 50,
    http_keepalive: int = 20,
    http_expiry: float = 30.0,
) -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        JWT_SECRET_KEY="stage2b4-unit-jwt-secret-key-at-least-32-chars",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
        STORAGE_BACKEND="s3",
        S3_ENDPOINT_URL=endpoint,
        S3_BUCKET_NAME=bucket,
        S3_REGION=region,
        S3_ACCESS_KEY_ID=access_key,  # type: ignore[arg-type]
        S3_SECRET_ACCESS_KEY=secret_key,  # type: ignore[arg-type]
        S3_FORCE_PATH_STYLE=force_path_style,
        S3_MAX_POOL_CONNECTIONS=max_pool,
        S3_CONNECT_TIMEOUT_SECONDS=connect_timeout,
        S3_READ_TIMEOUT_SECONDS=read_timeout,
        HTTP_POOL_MAX_CONNECTIONS=http_max_conn,
        HTTP_POOL_MAX_KEEPALIVE_CONNECTIONS=http_keepalive,
        HTTP_POOL_KEEPALIVE_EXPIRY_SECONDS=http_expiry,
        AI_ANALYZER_PROVIDER="gemini",
        AI_ANALYZER_API_KEY="fake-gemini-key",  # type: ignore[arg-type]
        AI_ANALYZER_TIMEOUT_SECONDS=12.0,
        OAUTH_HTTP_TIMEOUT_SECONDS=7.0,
    )


@pytest.fixture(autouse=True)
def _clean_registries():
    storage_service.close_cached_s3_clients()
    http_client_mod.close_shared_http_client()
    yield
    storage_service.close_cached_s3_clients()
    http_client_mod.close_shared_http_client()


class _FakeBotoS3Client:
    def __init__(self, *, kwargs: dict[str, Any]) -> None:
        self.kwargs = kwargs
        self.closed = False

    def close(self) -> None:
        self.closed = True


# ---------------------------------------------------------------------------
# Settings validation
# ---------------------------------------------------------------------------


def test_stage2b4_settings_defaults_and_validation() -> None:
    defaults = _s3_settings()
    assert defaults.S3_MAX_POOL_CONNECTIONS == 50
    assert defaults.S3_CONNECT_TIMEOUT_SECONDS == 5.0
    assert defaults.S3_READ_TIMEOUT_SECONDS == 30.0
    assert defaults.HTTP_POOL_MAX_CONNECTIONS == 50
    assert defaults.HTTP_POOL_MAX_KEEPALIVE_CONNECTIONS == 20
    assert defaults.HTTP_POOL_KEEPALIVE_EXPIRY_SECONDS == 30.0

    for bad_kwargs in (
        {"S3_MAX_POOL_CONNECTIONS": 0},
        {"S3_CONNECT_TIMEOUT_SECONDS": 0.0},
        {"S3_READ_TIMEOUT_SECONDS": -1.0},
        {"HTTP_POOL_MAX_CONNECTIONS": 0},
        {"HTTP_POOL_MAX_KEEPALIVE_CONNECTIONS": -1},
        {"HTTP_POOL_KEEPALIVE_EXPIRY_SECONDS": 0.0},
    ):
        with pytest.raises(ValidationError):
            Settings(
                _env_file=None,
                ENVIRONMENT="testing",
                JWT_SECRET_KEY="stage2b4-unit-jwt-secret-key-at-least-32-chars",
                **bad_kwargs,  # type: ignore[arg-type]
            )


# ---------------------------------------------------------------------------
# S3 client caching tests
# ---------------------------------------------------------------------------


def test_s3_cache_reuses_client_isolates_configs_hashes_creds_and_closes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: list[_FakeBotoS3Client] = []

    def _fake_boto3_client(service_name: str, **kwargs: Any) -> _FakeBotoS3Client:
        assert service_name == "s3"
        client = _FakeBotoS3Client(kwargs=kwargs)
        created.append(client)
        return client

    monkeypatch.setattr(storage_service.boto3, "client", _fake_boto3_client)

    s1 = _s3_settings(max_pool=42, connect_timeout=4.5, read_timeout=22.0)
    b1 = storage_service.build_storage_backend(s1)
    b2 = storage_service.build_storage_backend(s1)
    assert len(created) == 1
    assert isinstance(b1, storage_service.S3CompatibleStorage)
    assert isinstance(b2, storage_service.S3CompatibleStorage)
    assert b1._client is b2._client

    # Verify BotoConfig received configured pool & timeout values
    boto_cfg = created[0].kwargs["config"]
    assert boto_cfg.max_pool_connections == 42
    assert boto_cfg.connect_timeout == 4.5
    assert boto_cfg.read_timeout == 22.0
    assert boto_cfg.signature_version == "s3v4"
    assert boto_cfg.s3 == {"addressing_style": "path"}

    # Different effective endpoint / credentials create separate clients
    s2 = _s3_settings(endpoint="https://s3.other.example.com")
    b3 = storage_service.build_storage_backend(s2)
    assert len(created) == 2
    assert b3._client is not b1._client

    s3 = _s3_settings(access_key="AKIA_OTHER_KEY", secret_key="SECRET_OTHER_KEY")
    b4 = storage_service.build_storage_backend(s3)
    assert len(created) == 3
    assert b4._client is not b1._client

    # Plaintext credentials must never appear in cache keys
    for key in storage_service._S3_CLIENTS:
        serialized = repr(key)
        assert "AKIA_TEST_KEY_1" not in serialized
        assert "SECRET_TEST_KEY_1" not in serialized
        assert "AKIA_OTHER_KEY" not in serialized
        assert "SECRET_OTHER_KEY" not in serialized

    # Direct S3CompatibleStorage(settings=...) remains backward-compatible
    direct = storage_service.S3CompatibleStorage(settings=s1)
    assert len(created) == 4
    assert direct._client is created[3]

    # close_cached_s3_clients closes all cached clients and clears cache
    storage_service.close_cached_s3_clients()
    assert len(storage_service._S3_CLIENTS) == 0
    assert created[0].closed is True
    assert created[1].closed is True
    assert created[2].closed is True
    assert created[3].closed is False  # uncached direct client not owned by cache


def test_s3_cache_concurrent_init_creates_single_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: list[_FakeBotoS3Client] = []
    barrier = threading.Barrier(8)

    def _slow_boto3_client(service_name: str, **kwargs: Any) -> _FakeBotoS3Client:
        time.sleep(0.02)
        client = _FakeBotoS3Client(kwargs=kwargs)
        created.append(client)
        return client

    monkeypatch.setattr(storage_service.boto3, "client", _slow_boto3_client)
    settings = _s3_settings()

    def _worker() -> object:
        barrier.wait()
        return storage_service.build_storage_backend(settings)._client  # type: ignore[attr-defined]

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: _worker(), range(8)))

    assert len(created) == 1
    assert all(r is created[0] for r in results)


# ---------------------------------------------------------------------------
# HTTPX shared client pool tests
# ---------------------------------------------------------------------------


def test_http_client_reuse_config_isolation_concurrency_and_close() -> None:
    s1 = _s3_settings(http_max_conn=40, http_keepalive=15, http_expiry=25.0)
    s2 = _s3_settings(http_max_conn=80, http_keepalive=30, http_expiry=45.0)

    barrier = threading.Barrier(8)

    def _worker() -> httpx.Client:
        barrier.wait()
        return http_client_mod.get_shared_http_client(s1)

    with ThreadPoolExecutor(max_workers=8) as pool:
        clients = list(pool.map(lambda _: _worker(), range(8)))

    c1 = clients[0]
    assert all(c is c1 for c in clients)
    assert c1.follow_redirects is False

    c2 = http_client_mod.get_shared_http_client(s2)
    assert c2 is not c1

    http_client_mod.close_shared_http_client()
    assert c1.is_closed is True
    assert c2.is_closed is True
    assert len(http_client_mod._HTTP_CLIENTS) == 0


def test_approved_service_call_sites_use_shared_client_and_preserve_overrides(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _s3_settings()
    recorded: list[dict[str, Any]] = []
    gemini_attempts = 0

    def _handler(request: httpx.Request) -> httpx.Response:
        nonlocal gemini_attempts
        recorded.append(
            {
                "method": request.method,
                "url": str(request.url),
                "headers": dict(request.headers),
                "timeout": request.extensions.get("timeout"),
            }
        )
        url = str(request.url)
        if "github.com/login/oauth/access_token" in url:
            return httpx.Response(200, json={"access_token": "gho_test", "scope": "read:user"})
        if url.endswith("/user"):
            return httpx.Response(200, json={"id": 101, "login": "octocat", "avatar_url": None})
        if "/user/repos" in url:
            return httpx.Response(200, json=[])
        if url.endswith("/repos/octocat/demo"):
            return httpx.Response(
                200,
                json={"id": 1, "name": "demo", "full_name": "octocat/demo", "html_url": "https://github.com/octocat/demo"},
            )
        if url.endswith("/repos/octocat/demo/languages"):
            return httpx.Response(200, json={"Python": 1000})
        if "generateContent" in url:
            gemini_attempts += 1
            if gemini_attempts == 1:
                payload = {
                    "document_type": "other",
                    "confidence": 0.9,
                    "summary": "Valid certificate document.",
                    "marksheet": None,
                    "certificate": None,
                }
            elif gemini_attempts == 2:
                # Simulate 503 retry once on resume_ai_service call
                return httpx.Response(503, json={"error": "transient"})
            elif gemini_attempts == 3:
                payload = {"suggested_text": "Improved"}
            elif gemini_attempts == 4:
                payload = {"skills": []}
            else:
                payload = {
                    "match_percentage": 80,
                    "missing_skills": ["Kubernetes"],
                    "recommended_projects": ["Build a K8s operator"],
                    "summary": "Strong Python foundation.",
                }
            return httpx.Response(
                200,
                json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]},
            )
        return httpx.Response(404)

    shared_mock = httpx.Client(transport=httpx.MockTransport(_handler), follow_redirects=False)
    shared_calls = 0

    def _get_shared(_settings: Settings | None = None) -> httpx.Client:
        nonlocal shared_calls
        shared_calls += 1
        return shared_mock

    monkeypatch.setattr(ai_analyzer_provider, "get_shared_http_client", _get_shared)
    monkeypatch.setattr(resume_ai_service, "get_shared_http_client", _get_shared)
    monkeypatch.setattr(skill_import_service, "get_shared_http_client", _get_shared)
    monkeypatch.setattr(skill_analysis_service, "get_shared_http_client", _get_shared)
    monkeypatch.setattr(github_service, "get_shared_http_client", _get_shared)
    monkeypatch.setattr(time, "sleep", lambda _s: None)

    # 1. GeminiDocumentAnalyzer (shared)
    analyzer = ai_analyzer_provider.build_ai_analyzer_provider(settings)
    assert isinstance(analyzer, ai_analyzer_provider.GeminiDocumentAnalyzer)
    analyzer.analyze_document(data=b"pdfbytes", mime_type="application/pdf", category_hint="certificate")

    # 2. resume_ai_service._call_gemini_json (503 retry must obtain shared client ONCE outside loop)
    before_resume_calls = shared_calls
    resume_ai_service._call_gemini_json(prompt="test", settings=settings, timeout_seconds=19.0)
    assert shared_calls == before_resume_calls + 1

    # 3. skill_import_service._call_gemini_json
    skill_import_service._call_gemini_json(parts=[{"text": "hi"}], settings=settings)

    # 4. skill_analysis_service.analyze_skill_gaps
    skill_analysis_service.analyze_skill_gaps(
        current_skills=[{"name": "Python", "category": "technical", "proficiency": "advanced"}],
        target_role="Backend Engineer",
        settings=settings,
    )

    # 5-8. github_service helpers
    token, _ = github_service._exchange_github_code(
        code="c",
        code_verifier="v",
        client_id="cid",
        client_secret="csec",
        redirect_uri="http://localhost/cb",
        settings=settings,
    )
    assert token == "gho_test"
    github_service._fetch_github_user(access_token=token, settings=settings)
    github_service._fetch_github_repos(access_token=token, settings=settings)
    details = github_service._fetch_github_repo_details(
        access_token=token, full_name="octocat/demo", settings=settings
    )
    assert details is not None and details.languages == {"Python": 1000}

    # Shared client was NEVER closed by any request
    assert shared_mock.is_closed is False

    # Per-request timeout was forwarded on resume_ai_service call (19.0s)
    resume_reqs = [r for r in recorded if r["timeout"] and r["timeout"].get("read") == 19.0]
    assert len(resume_reqs) == 2  # initial 503 + retry

    # Injected client overrides shared client completely
    injected_hits = 0

    def _injected_handler(_req: httpx.Request) -> httpx.Response:
        nonlocal injected_hits
        injected_hits += 1
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": json.dumps({"ok": True})}]}}]},
        )

    before_injected_shared_calls = shared_calls
    with httpx.Client(transport=httpx.MockTransport(_injected_handler)) as injected:
        out = resume_ai_service._call_gemini_json(prompt="hi", settings=settings, client=injected)
    assert out == {"ok": True}
    assert injected_hits == 1
    assert shared_calls == before_injected_shared_calls
    shared_mock.close()


# ---------------------------------------------------------------------------
# Application lifespan ownership & multi-instance tests
# ---------------------------------------------------------------------------


def test_lifespan_closes_owned_clients_and_respects_multiple_active_apps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    s3_clients: list[_FakeBotoS3Client] = []
    monkeypatch.setattr(
        storage_service.boto3,
        "client",
        lambda _svc, **kw: (s3_clients.append(_FakeBotoS3Client(kwargs=kw)) or s3_clients[-1]),
    )
    settings = _s3_settings()

    # 1. Uninitialized clients do not error on startup/shutdown
    with TestClient(create_app(settings=settings)):
        pass
    assert len(http_client_mod._HTTP_CLIENTS) == 0
    assert len(storage_service._S3_CLIENTS) == 0

    # 2. Two simultaneously active apps sharing the same config:
    #    Shutting down app2 MUST NOT close clients while app1 is still active;
    #    shutting down app1 closes both cleanly.
    with TestClient(create_app(settings=settings)):
        http_c = http_client_mod.get_shared_http_client(settings)
        storage_service.build_storage_backend(settings)
        assert len(s3_clients) == 1
        s3_c = s3_clients[0]

        with TestClient(create_app(settings=settings)):
            assert http_client_mod.get_shared_http_client(settings) is http_c
            assert storage_service.build_storage_backend(settings)._client is s3_c  # type: ignore[attr-defined]

        # Inner app exited -> outer app still owns both clients!
        assert http_c.is_closed is False
        assert s3_c.closed is False

    # Outer app exited -> last owner released, both clients closed!
    assert http_c.is_closed is True
    assert s3_c.closed is True
    assert len(http_client_mod._HTTP_CLIENTS) == 0
    assert len(storage_service._S3_CLIENTS) == 0
    assert len(http_client_mod._HTTP_APP_OWNERS) == 0
    assert len(storage_service._S3_APP_OWNERS) == 0

    # 3. Repeated startup/shutdown cycles do not leak clients
    for _ in range(3):
        with TestClient(create_app(settings=settings)):
            http_client_mod.get_shared_http_client(settings)
            storage_service.build_storage_backend(settings)
    assert len(http_client_mod._HTTP_CLIENTS) == 0
    assert len(storage_service._S3_CLIENTS) == 0
