"""
Thread-safe process-local sliding-window IP rate limiter (Stage 3A).

Two interchangeable backends share the contract
`check_and_record(bucket, key, *, limit, window_seconds) -> (allowed, retry_after)`:

  * `SlidingWindowRateLimiter` (RATE_LIMIT_BACKEND=memory, default): process-local.
    With multiple workers/replicas effective limits scale with worker count and reset
    on restart. Suitable for a single worker only.
  * `RedisSlidingWindowRateLimiter` (RATE_LIMIT_BACKEND=redis): atomic Lua sorted-set
    sliding window shared by all workers. Keys are SHA-256 hashed (no raw IP/email in
    Redis). If Redis is unreachable it logs a generic warning and falls back to a
    process-local limiter, so sensitive endpoints stay limited (no fail-open, no global
    lockout).
"""

from collections import OrderedDict, deque
import math
import threading
import time
import hashlib
import logging
from typing import TYPE_CHECKING, Any, Callable, Protocol
import uuid

if TYPE_CHECKING:
    from app.core.config import Settings

logger = logging.getLogger(__name__)


class RateLimiter(Protocol):
    """Contract implemented by every rate-limiter backend."""

    def check_and_record(
        self,
        bucket: str,
        client_ip: str,
        *,
        limit: int,
        window_seconds: int,
    ) -> tuple[bool, int]: ...

    def clear(self) -> None: ...


class SlidingWindowRateLimiter:
    """Bounded in-memory sliding-window rate limiter keyed by (bucket, client_ip)."""

    def __init__(
        self,
        *,
        max_keys: int = 50_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if max_keys <= 0:
            raise ValueError("max_keys must be positive")
        self._max_keys = max_keys
        self._clock = clock
        self._lock = threading.Lock()
        self._buckets: OrderedDict[tuple[str, str], deque[float]] = OrderedDict()

    def check_and_record(
        self,
        bucket: str,
        client_ip: str,
        *,
        limit: int,
        window_seconds: int,
    ) -> tuple[bool, int]:
        """
        Check whether a request is allowed under (limit, window_seconds) and record it if allowed.

        Returns (allowed, retry_after_seconds).
        """
        if limit <= 0 or window_seconds <= 0:
            raise ValueError("limit and window_seconds must be positive")

        now = self._clock()
        cutoff = now - window_seconds
        key = (bucket, client_ip)

        with self._lock:
            dq = self._buckets.get(key)
            if dq is None:
                dq = deque()
                self._buckets[key] = dq
            else:
                self._buckets.move_to_end(key)

            while dq and dq[0] <= cutoff:
                dq.popleft()

            if len(dq) >= limit:
                oldest = dq[0]
                retry_after = max(1, math.ceil(window_seconds - (now - oldest)))
                return False, retry_after

            dq.append(now)

            while len(self._buckets) > self._max_keys:
                self._buckets.popitem(last=False)

            return True, 0

    def clear(self) -> None:
        """Reset all tracked rate-limit buckets."""
        with self._lock:
            self._buckets.clear()


_REDIS_SLIDING_WINDOW_LUA = """
local t = redis.call('TIME')
local now_ms = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window_ms = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now_ms - window_ms)
local count = redis.call('ZCARD', KEYS[1])
if count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {0, tonumber(oldest[2]), now_ms}
end
redis.call('ZADD', KEYS[1], now_ms, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window_ms)
return {1, 0, now_ms}
"""


class RedisSlidingWindowRateLimiter:
    """Atomic Redis sorted-set sliding-window limiter shared across workers."""

    def __init__(
        self,
        client: Any,
        *,
        key_prefix: str = "f360:rl",
        fallback: SlidingWindowRateLimiter | None = None,
        circuit_breaker_seconds: float = 10.0,
    ) -> None:
        self._client = client
        self._prefix = key_prefix
        self._fallback = fallback or SlidingWindowRateLimiter()
        self._script = client.register_script(_REDIS_SLIDING_WINDOW_LUA)
        self._circuit_breaker_seconds = max(0.0, float(circuit_breaker_seconds))
        self._circuit_lock = threading.Lock()
        self._circuit_open_until: float = 0.0

    def _redis_key(self, bucket: str, client_key: str) -> str:
        digest = hashlib.sha256(client_key.encode("utf-8")).hexdigest()[:32]
        return f"{self._prefix}:{bucket}:{digest}"

    def check_and_record(
        self,
        bucket: str,
        client_ip: str,
        *,
        limit: int,
        window_seconds: int,
    ) -> tuple[bool, int]:
        if limit <= 0 or window_seconds <= 0:
            raise ValueError("limit and window_seconds must be positive")
        now_mono = time.monotonic()
        with self._circuit_lock:
            circuit_open = now_mono < self._circuit_open_until
        if circuit_open:
            return self._fallback.check_and_record(
                bucket, client_ip, limit=limit, window_seconds=window_seconds
            )
        window_ms = window_seconds * 1000
        try:
            allowed, oldest_ms, now_ms = self._script(
                keys=[self._redis_key(bucket, client_ip)],
                args=[window_ms, limit, uuid.uuid4().hex],
            )
        except Exception:
            fail_mono = time.monotonic()
            should_log = False
            with self._circuit_lock:
                if fail_mono >= self._circuit_open_until:
                    self._circuit_open_until = fail_mono + self._circuit_breaker_seconds
                    should_log = True
            if should_log:
                logger.warning("Shared rate limiter unavailable; using process-local fallback")
            return self._fallback.check_and_record(
                bucket, client_ip, limit=limit, window_seconds=window_seconds
            )
        if int(allowed) == 1:
            return True, 0
        retry_after = max(1, math.ceil((int(oldest_ms) + window_ms - int(now_ms)) / 1000))
        return False, retry_after

    def clear(self) -> None:
        """Reset only the process-local fallback; shared Redis state is never bulk-deleted."""
        self._fallback.clear()


def build_rate_limiter(settings: "Settings") -> RateLimiter:
    """Build the configured limiter. Defaults to the process-local implementation."""
    if settings.RATE_LIMIT_BACKEND != "redis":
        return SlidingWindowRateLimiter()
    try:
        import redis  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover - depends on deployment
        raise RuntimeError("RATE_LIMIT_BACKEND=redis requires the 'redis' package") from exc
    assert settings.RATE_LIMIT_REDIS_URL is not None
    client = redis.Redis.from_url(
        settings.RATE_LIMIT_REDIS_URL.get_secret_value(),
        socket_timeout=0.25,
        socket_connect_timeout=0.25,
    )
    return RedisSlidingWindowRateLimiter(
        client, key_prefix=settings.RATE_LIMIT_REDIS_KEY_PREFIX
    )
