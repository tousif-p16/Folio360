"""Process-local, thread-safe synchronous HTTPX client pool with lifespan ownership."""

from __future__ import annotations

import logging
import threading

import httpx

from app.core.config import Settings

logger = logging.getLogger("folio360.http_client")

_HttpPoolKey = tuple[int, int, float]

_DEFAULT_MAX_CONNECTIONS = 50
_DEFAULT_MAX_KEEPALIVE_CONNECTIONS = 20
_DEFAULT_KEEPALIVE_EXPIRY_SECONDS = 30.0
_REAL_HTTPX_CLIENT = httpx.Client

_HTTP_CLIENT_LOCK = threading.Lock()
_HTTP_CLIENTS: dict[_HttpPoolKey, httpx.Client] = {}
_HTTP_APP_OWNERS: dict[int, _HttpPoolKey] = {}


def _build_http_pool_key(settings: Settings | None) -> _HttpPoolKey:
    if settings is None:
        return (
            _DEFAULT_MAX_CONNECTIONS,
            _DEFAULT_MAX_KEEPALIVE_CONNECTIONS,
            _DEFAULT_KEEPALIVE_EXPIRY_SECONDS,
        )
    return (
        int(settings.HTTP_POOL_MAX_CONNECTIONS),
        int(settings.HTTP_POOL_MAX_KEEPALIVE_CONNECTIONS),
        float(settings.HTTP_POOL_KEEPALIVE_EXPIRY_SECONDS),
    )


def register_http_client_owner(owner_id: int, settings: Settings) -> None:
    """Register a live application lifespan owner for its effective HTTP pool configuration."""
    key = _build_http_pool_key(settings)
    with _HTTP_CLIENT_LOCK:
        _HTTP_APP_OWNERS[owner_id] = key


def get_shared_http_client(settings: Settings | None = None) -> httpx.Client:
    """Return a reusable, thread-safe synchronous httpx.Client for the given pool settings.

    Callers MUST pass per-request timeouts, headers, and authentication on each call
    and MUST NOT close the returned shared client.
    """
    key = _build_http_pool_key(settings)
    max_connections, max_keepalive_connections, keepalive_expiry = key
    # Respect test monkeypatching of httpx.Client without caching mock doubles
    if httpx.Client is not _REAL_HTTPX_CLIENT:
        return httpx.Client(
            limits=httpx.Limits(
                max_connections=max_connections,
                max_keepalive_connections=min(max_keepalive_connections, max_connections),
                keepalive_expiry=keepalive_expiry,
            ),
            follow_redirects=False,
        )
    with _HTTP_CLIENT_LOCK:
        client = _HTTP_CLIENTS.get(key)
        if client is not None and not client.is_closed:
            return client
        client = httpx.Client(
            limits=httpx.Limits(
                max_connections=max_connections,
                max_keepalive_connections=min(max_keepalive_connections, max_connections),
                keepalive_expiry=keepalive_expiry,
            ),
            follow_redirects=False,
        )
        _HTTP_CLIENTS[key] = client
        return client


def close_shared_http_client(*, owner_id: int | None = None) -> None:
    """Close owned shared HTTPX client(s) and update registry safely (idempotent).

    When ``owner_id`` is provided, only releases that application's ownership and closes
    the underlying client if no other live application still owns the same pool key.
    When ``owner_id`` is ``None``, closes all cached clients and clears the registry.
    """
    clients_to_close: list[httpx.Client] = []
    with _HTTP_CLIENT_LOCK:
        if owner_id is None:
            clients_to_close.extend(_HTTP_CLIENTS.values())
            _HTTP_CLIENTS.clear()
            _HTTP_APP_OWNERS.clear()
        else:
            owned_key = _HTTP_APP_OWNERS.pop(owner_id, None)
            if owned_key is not None and owned_key not in _HTTP_APP_OWNERS.values():
                client = _HTTP_CLIENTS.pop(owned_key, None)
                if client is not None:
                    clients_to_close.append(client)

    for client in clients_to_close:
        try:
            if not client.is_closed:
                client.close()
        except Exception as exc:
            logger.error(
                "Error closing shared HTTPX client during cleanup: exception=%s",
                type(exc).__name__,
            )
