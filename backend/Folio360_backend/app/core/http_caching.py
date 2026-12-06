"""HTTP response compression and conditional media caching helpers (Stage 2B-1)."""

import hashlib
import hmac

from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send


class SelectiveGZipMiddleware(GZipMiddleware):
    """
    Starlette GZipMiddleware wrapper that bypasses sensitive path prefixes.

    Excludes authentication and account endpoints (e.g., /api/v1/auth, /api/v1/account)
    to mitigate BREACH-style compression side-channel risks on responses containing
    secrets or session credentials while compressing large public/portfolio payloads.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        minimum_size: int = 1024,
        excluded_path_prefixes: tuple[str, ...] = (),
    ) -> None:
        super().__init__(app, minimum_size=minimum_size)
        self._excluded_prefixes = tuple(
            prefix.rstrip("/") for prefix in excluded_path_prefixes if prefix.strip()
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = str(scope.get("path", ""))
            for prefix in self._excluded_prefixes:
                if path == prefix or path.startswith(f"{prefix}/"):
                    await self.app(scope, receive, send)
                    return
        await super().__call__(scope, receive, send)


def build_media_etag(storage_key: str, mime_type: str) -> str:
    """
    Build a deterministic strong quoted ETag from an immutable storage key and MIME type.

    Avatars and project images are always stored under fresh UUID-based storage keys on
    every upload/replacement, so `(storage_key, mime_type)` uniquely identifies the bytes
    without requiring a storage read.
    """
    digest = hashlib.sha256(f"{storage_key}:{mime_type}".encode("utf-8")).hexdigest()[:24]
    return f'"{digest}"'


def _strip_weak_prefix(tag: str) -> str:
    cleaned = tag.strip()
    if cleaned.startswith("W/"):
        cleaned = cleaned[2:].strip()
    return cleaned


def if_none_match_matches(if_none_match_header: str | None, etag: str) -> bool:
    """
    Evaluate an HTTP `If-None-Match` header against a strong ETag per RFC 9110 §13.1.2.

    Supports wildcard `*`, weak ETags (`W/"..."`), quoted strong ETags (`"..."`),
    and comma-separated lists of entity-tags.
    """
    if not if_none_match_header:
        return False
    raw = if_none_match_header.strip()
    if not raw:
        return False
    if raw == "*":
        return True

    target = _strip_weak_prefix(etag)
    if not (len(target) >= 2 and target.startswith('"') and target.endswith('"')):
        return False

    # Parse comma-separated entity-tags safely (respecting quoted strings)
    candidates: list[str] = []
    current: list[str] = []
    in_quotes = False
    for ch in raw:
        if ch == '"':
            in_quotes = not in_quotes
            current.append(ch)
        elif ch == "," and not in_quotes:
            candidates.append("".join(current).strip())
            current = []
        else:
            current.append(ch)
    if current:
        candidates.append("".join(current).strip())

    for candidate in candidates:
        if candidate == "*":
            return True
        normalized = _strip_weak_prefix(candidate)
        if len(normalized) >= 2 and normalized.startswith('"') and normalized.endswith('"'):
            if hmac.compare_digest(normalized, target):
                return True
    return False
