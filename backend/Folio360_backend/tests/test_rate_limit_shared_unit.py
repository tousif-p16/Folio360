"""Shared (Redis-backed) rate limiter tests.

A FakeRedis executes the same sorted-set sliding-window semantics as the production
Lua script under one lock (mirroring Redis' single-threaded atomic script execution).
An optional real-Redis test runs the genuine Lua script when RATE_LIMIT_TEST_REDIS_URL
is set and the `redis` package is importable.
"""

from __future__ import annotations

import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
import pytest

from app.api.deps.auth import rate_limit_dependency
from app.core.config import Settings
from app.core.rate_limit import (
    RedisSlidingWindowRateLimiter,
    SlidingWindowRateLimiter,
    build_rate_limiter,
)
from app.main import create_app


class FakeRedis:
    """In-memory stand-in implementing the Lua script's contract atomically."""

    def __init__(self) -> None:
        self.now_ms = 1_000_000
        self.lock = threading.Lock()
        self.zsets: dict[str, list[tuple[int, str]]] = {}
        self.broken = False

    def register_script(self, _lua: str):
        def run(keys, args):
            if self.broken:
                raise ConnectionError("redis://:super-secret@redis.internal:6379 down")
            window_ms, limit, member = int(args[0]), int(args[1]), str(args[2])
            with self.lock:
                zs = self.zsets.setdefault(keys[0], [])
                zs[:] = [(s, m) for s, m in zs if s > self.now_ms - window_ms]
                if len(zs) >= limit:
                    return [0, min(s for s, _ in zs), self.now_ms]
                zs.append((self.now_ms, member))
                return [1, 0, self.now_ms]

        return run


def _limiter(fake: FakeRedis, **kw) -> RedisSlidingWindowRateLimiter:
    return RedisSlidingWindowRateLimiter(fake, **kw)


def test_two_workers_share_one_limit() -> None:
    fake = FakeRedis()
    w1, w2 = _limiter(fake), _limiter(fake)
    results = []
    for i in range(6):
        worker = w1 if i % 2 == 0 else w2
        results.append(worker.check_and_record("login", "1.2.3.4", limit=4, window_seconds=60))
    assert [r[0] for r in results] == [True, True, True, True, False, False]
    # Each independent in-memory limiter would have allowed all 6 (3 per worker).
    assert all(a is False and ra >= 1 for a, ra in results[4:])


def test_concurrent_calls_across_workers_allow_exactly_limit() -> None:
    fake = FakeRedis()
    workers = [_limiter(fake), _limiter(fake)]

    def hit(i: int) -> bool:
        return workers[i % 2].check_and_record("b", "ip", limit=10, window_seconds=60)[0]

    with ThreadPoolExecutor(max_workers=16) as pool:
        allowed = list(pool.map(hit, range(50)))
    assert sum(allowed) == 10


def test_window_expiry_and_retry_after() -> None:
    fake = FakeRedis()
    lim = _limiter(fake)
    for _ in range(2):
        assert lim.check_and_record("b", "ip", limit=2, window_seconds=10)[0] is True
    fake.now_ms += 4_000
    allowed, retry_after = lim.check_and_record("b", "ip", limit=2, window_seconds=10)
    assert allowed is False and retry_after == 6
    fake.now_ms += 6_001
    assert lim.check_and_record("b", "ip", limit=2, window_seconds=10)[0] is True


def test_bucket_and_key_isolation_and_no_raw_identifiers_in_keys() -> None:
    fake = FakeRedis()
    lim = _limiter(fake)
    assert lim.check_and_record("a", "victim@example.com", limit=1, window_seconds=60)[0]
    assert not lim.check_and_record("a", "victim@example.com", limit=1, window_seconds=60)[0]
    assert lim.check_and_record("b", "victim@example.com", limit=1, window_seconds=60)[0]
    assert lim.check_and_record("a", "10.0.0.9", limit=1, window_seconds=60)[0]
    assert len(fake.zsets) == 3
    for key in fake.zsets:
        assert key.startswith("f360:rl:")
        assert "victim" not in key and "10.0.0.9" not in key and "@" not in key


def test_redis_outage_falls_back_to_local_limit_without_leaking(
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake = FakeRedis()
    fake.broken = True
    lim = _limiter(fake)
    caplog.set_level(logging.DEBUG)
    results = [
        lim.check_and_record("login", "9.9.9.9", limit=3, window_seconds=60)[0] for _ in range(5)
    ]
    # Still limited per process: not fail-open, and not a global lockout for other keys.
    assert results == [True, True, True, False, False]
    assert lim.check_and_record("login", "8.8.8.8", limit=3, window_seconds=60)[0] is True
    logs = "\n".join(r.getMessage() for r in caplog.records)
    assert "unavailable" in logs
    for leaked in ("super-secret", "redis.internal", "9.9.9.9", "login"):
        assert leaked not in logs


def test_invalid_limits_rejected() -> None:
    lim = _limiter(FakeRedis())
    with pytest.raises(ValueError):
        lim.check_and_record("b", "ip", limit=0, window_seconds=10)


def _settings(**kw) -> Settings:
    return Settings(_env_file=None, ENVIRONMENT="testing", **kw)


def test_config_validation_and_default_backend() -> None:
    assert _settings().RATE_LIMIT_BACKEND == "memory"
    assert isinstance(build_rate_limiter(_settings()), SlidingWindowRateLimiter)
    with pytest.raises(ValidationError):
        _settings(RATE_LIMIT_BACKEND="redis")
    with pytest.raises(ValidationError):
        _settings(RATE_LIMIT_BACKEND="redis", RATE_LIMIT_REDIS_URL="http://x:1")
    ok = _settings(RATE_LIMIT_BACKEND="redis", RATE_LIMIT_REDIS_URL="redis://127.0.0.1:6379/0")
    assert "127.0.0.1" not in repr(ok.RATE_LIMIT_REDIS_URL)  # SecretStr never echoed


def test_production_requires_tls_redis_for_remote_hosts() -> None:
    base = dict(
        _env_file=None,
        ENVIRONMENT="production",
        DATABASE_URL="postgresql+psycopg://u:p@db:5432/folio360",
        JWT_SECRET_KEY="x" * 32,
        SMTP_HOST="smtp.example.test",
        SMTP_USER="mailer@example.test",
        SMTP_PASSWORD="test-smtp-password",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        FRONTEND_BASE_URL="https://app.folio360.com",
        CORS_ORIGINS=["https://app.folio360.com"],
        COOKIE_DEPLOYMENT_MODE="same_site",
        REFRESH_COOKIE_SECURE=True,
        REFRESH_COOKIE_SAMESITE="lax",
        RATE_LIMIT_BACKEND="redis",
        B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com",
        B2_BUCKET_NAME="folio360-prod-b2",
        B2_REGION="us-west-004",
        B2_ACCESS_KEY_ID="b2-key-id",
        B2_SECRET_ACCESS_KEY="b2-secret-key",
    )
    with pytest.raises(RuntimeError, match="rediss://"):
        Settings(**base, RATE_LIMIT_REDIS_URL="redis://cache.internal:6379/0").validate_runtime_requirements()
    # TLS URL passes the rate-limit rule (other production rules are unaffected).
    s = Settings(**base, RATE_LIMIT_REDIS_URL="rediss://cache.internal:6380/0")
    s.validate_runtime_requirements()


def test_production_multiworker_env_rejects_memory_rate_limiter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WEB_CONCURRENCY", "2")
    mem_prod = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        DATABASE_URL="postgresql+psycopg://u:p@db:5432/folio360",
        JWT_SECRET_KEY="x" * 32,
        SMTP_HOST="smtp.example.test",
        SMTP_USER="mailer@example.test",
        SMTP_PASSWORD="test-smtp-password",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        FRONTEND_BASE_URL="https://app.folio360.com",
        CORS_ORIGINS=["https://app.folio360.com"],
        COOKIE_DEPLOYMENT_MODE="same_site",
        REFRESH_COOKIE_SECURE=True,
        REFRESH_COOKIE_SAMESITE="lax",
        RATE_LIMIT_BACKEND="memory",
    )
    with pytest.raises(RuntimeError, match="WEB_CONCURRENCY=2"):
        mem_prod.validate_runtime_requirements()

    redis_prod = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        DATABASE_URL="postgresql+psycopg://u:p@db:5432/folio360",
        JWT_SECRET_KEY="x" * 32,
        SMTP_HOST="smtp.example.test",
        SMTP_USER="mailer@example.test",
        SMTP_PASSWORD="test-smtp-password",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        FRONTEND_BASE_URL="https://app.folio360.com",
        CORS_ORIGINS=["https://app.folio360.com"],
        COOKIE_DEPLOYMENT_MODE="same_site",
        REFRESH_COOKIE_SECURE=True,
        REFRESH_COOKIE_SAMESITE="lax",
        RATE_LIMIT_BACKEND="redis",
        RATE_LIMIT_REDIS_URL="rediss://cache.internal:6380/0",
        B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com",
        B2_BUCKET_NAME="folio360-prod-b2",
        B2_REGION="us-west-004",
        B2_ACCESS_KEY_ID="b2-key-id",
        B2_SECRET_ACCESS_KEY="b2-secret-key",
    )
    redis_prod.validate_runtime_requirements()
    assert isinstance(build_rate_limiter(redis_prod), RedisSlidingWindowRateLimiter)


def test_two_app_instances_share_limit_through_http_dependency() -> None:
    fake = FakeRedis()
    settings = _settings()
    apps = []
    for _ in range(2):
        app = create_app(settings)
        app.state.rate_limiter = _limiter(fake)
        sub = FastAPI()
        del sub
        app.get(
            "/__rl_probe",
            dependencies=[Depends(rate_limit_dependency("probe", limit=4, window_seconds=60))],
        )(lambda: {"ok": True})
        apps.append(app)
    clients = [TestClient(a) for a in apps]
    codes = [clients[i % 2].get("/__rl_probe").status_code for i in range(6)]
    assert codes == [200, 200, 200, 200, 429, 429]
    blocked = clients[0].get("/__rl_probe")
    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) >= 1
    # Spoofed forwarding headers must not mint a fresh bucket.
    spoof = clients[1].get("/__rl_probe", headers={"X-Forwarded-For": "203.0.113.77"})
    assert spoof.status_code == 429


@pytest.mark.skipif(
    not os.environ.get("RATE_LIMIT_TEST_REDIS_URL"),
    reason="RATE_LIMIT_TEST_REDIS_URL not set (real Redis integration test)",
)
def test_real_redis_lua_shared_between_two_limiters() -> None:
    redis = pytest.importorskip("redis")
    import uuid as _uuid

    client = redis.Redis.from_url(os.environ["RATE_LIMIT_TEST_REDIS_URL"])
    prefix = f"f360:test:{_uuid.uuid4().hex}"
    w1 = RedisSlidingWindowRateLimiter(client, key_prefix=prefix)
    w2 = RedisSlidingWindowRateLimiter(client, key_prefix=prefix)

    def hit(i: int) -> bool:
        return (w1 if i % 2 else w2).check_and_record("b", "ip", limit=10, window_seconds=30)[0]

    with ThreadPoolExecutor(max_workers=16) as pool:
        allowed = list(pool.map(hit, range(40)))
    assert sum(allowed) == 10
    allowed_again, retry_after = w1.check_and_record("b", "ip", limit=10, window_seconds=30)
    assert allowed_again is False and 1 <= retry_after <= 30
    for key in client.scan_iter(f"{prefix}:*"):
        client.delete(key)
