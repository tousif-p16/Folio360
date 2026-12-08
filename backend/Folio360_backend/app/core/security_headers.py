"""Pure ASGI3 global security headers, cache-control, and pre-spool request body size limit middleware."""

from urllib.parse import urlsplit

from fastapi import status
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings, normalize_api_v1_prefix

_DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024
_UPLOAD_OVERHEAD_BYTES = 2 * 1024 * 1024


class _BodyTooLargeError(Exception):
    """Internal signal raised when streamed request body chunks exceed the ASGI size cap."""


class RequestBodySizeLimitMiddleware:
    """
    Pure ASGI3 middleware enforcing a hard pre-spool request body size ceiling.

    Rejects oversized Content-Length requests before Starlette/python-multipart
    spools multipart payloads to temporary disk, and bounds chunked streams.
    """

    def __init__(self, app: ASGIApp, *, settings: Settings) -> None:
        self.app = app
        self.settings = settings
        self._prefix = normalize_api_v1_prefix(settings.API_V1_PREFIX)
        self._documents_path = f"{self._prefix}/documents"
        self._avatar_path = f"{self._prefix}/profile/me/avatar"
        self._projects_prefix = f"{self._prefix}/projects/"
        self._max_upload_bytes = (
            max(
                settings.DOCUMENT_MAX_SIZE_BYTES,
                settings.PROJECT_IMAGE_MAX_SIZE_BYTES,
                5 * 1024 * 1024,
            )
            + _UPLOAD_OVERHEAD_BYTES
        )

    def _max_bytes_for_path(self, path: str) -> int:
        if path in {self._documents_path, self._avatar_path} or (
            path.startswith(self._projects_prefix) and path.endswith("/images")
        ):
            return self._max_upload_bytes
        return _DEFAULT_MAX_BODY_BYTES

    @staticmethod
    async def _send_error(
        scope: Scope,
        receive: Receive,
        send: Send,
        *,
        status_code: int,
        code: str,
        message: str,
    ) -> None:
        resp = JSONResponse(
            status_code=status_code,
            content={
                "error": {
                    "message": message,
                    "status_code": status_code,
                    "code": code,
                    "details": {"code": code},
                }
            },
        )
        await resp(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path", ""))
        max_bytes = self._max_bytes_for_path(path)
        headers = Headers(scope=scope)
        raw_cl = headers.get("content-length")
        if raw_cl is not None:
            stripped_cl = raw_cl.strip()
            if not stripped_cl.isdigit():
                await self._send_error(
                    scope,
                    receive,
                    send,
                    status_code=status.HTTP_400_BAD_REQUEST,
                    code="INVALID_CONTENT_LENGTH",
                    message="Invalid Content-Length header.",
                )
                return
            if int(stripped_cl) > max_bytes:
                await self._send_error(
                    scope,
                    receive,
                    send,
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    code="PAYLOAD_TOO_LARGE",
                    message="Request body exceeds maximum allowed size.",
                )
                return

        received_bytes = 0
        response_started = False

        async def bounded_receive() -> Message:
            nonlocal received_bytes
            message = await receive()
            if message["type"] == "http.request":
                chunk = message.get("body", b"")
                received_bytes += len(chunk)
                if received_bytes > max_bytes:
                    raise _BodyTooLargeError()
            return message

        async def tracked_send(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, bounded_receive, tracked_send)
        except _BodyTooLargeError:
            if not response_started:
                await self._send_error(
                    scope,
                    receive,
                    send,
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    code="PAYLOAD_TOO_LARGE",
                    message="Request body exceeds maximum allowed size.",
                )
            return


class SecurityHeadersMiddleware:
    """
    Pure ASGI3 middleware enforcing baseline HTTP security headers across all responses
    and safe default Cache-Control policies on API routes.
    """

    def __init__(self, app: ASGIApp, *, settings: Settings) -> None:
        self.app = app
        self.settings = settings
        self._prefix = normalize_api_v1_prefix(settings.API_V1_PREFIX)
        self._auth_prefix = f"{self._prefix}/auth"
        self._account_prefix = f"{self._prefix}/account"
        self._is_production = settings.ENVIRONMENT == "production"
        self._docs_paths = {
            p
            for p in (
                settings.DOCS_URL,
                settings.OPENAPI_URL,
                "/docs/oauth2-redirect",
                "/redoc",
            )
            if p
        }
        self._spa_csp = self._build_spa_csp(settings).encode("ascii")

    @staticmethod
    def _origin_from_url(raw_url: str | None) -> str | None:
        if not raw_url:
            return None
        parts = urlsplit(raw_url.strip())
        if parts.scheme.lower() in {"http", "https"} and parts.netloc:
            return f"{parts.scheme.lower()}://{parts.netloc}"
        return None

    @classmethod
    def _build_spa_csp(cls, settings: Settings) -> str:
        # script-src excludes 'unsafe-inline' (theme initializer is externalized to /theme-init.js).
        # style-src retains 'unsafe-inline' because Tailwind CSS / component styles inject inline styling.
        connect_sources: list[str] = ["'self'"]
        backend_origin = cls._origin_from_url(settings.BACKEND_BASE_URL)
        if backend_origin and backend_origin not in connect_sources:
            connect_sources.append(backend_origin)
        for endpoint in (settings.B2_ENDPOINT_URL, settings.S3_ENDPOINT_URL):
            origin = cls._origin_from_url(endpoint)
            if origin:
                if origin not in connect_sources:
                    connect_sources.append(origin)
                parts = urlsplit(origin)
                if parts.hostname and not parts.hostname.startswith("*."):
                    wildcard = f"{parts.scheme}://*.{parts.hostname}"
                    if wildcard not in connect_sources:
                        connect_sources.append(wildcard)

        return (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data: blob: https:; "
            f"connect-src {' '.join(connect_sources)}; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "frame-ancestors 'none'"
        )

    def _is_sensitive_auth_or_account_path(self, path: str) -> bool:
        return (
            path == self._auth_prefix
            or path.startswith(f"{self._auth_prefix}/")
            or path == self._account_prefix
            or path.startswith(f"{self._account_prefix}/")
        )

    def _is_api_path(self, path: str) -> bool:
        if not self._prefix:
            return path.startswith("/")
        return path == self._prefix or path.startswith(f"{self._prefix}/")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path", ""))
        is_sensitive_auth = self._is_sensitive_auth_or_account_path(path)
        is_api = self._is_api_path(path)
        skip_csp = (not self._is_production) and (path in self._docs_paths)

        async def wrapped_send(message: Message) -> None:
            if message["type"] == "http.response.start":
                raw_headers: list[tuple[bytes, bytes]] = list(message.get("headers", []))
                if is_sensitive_auth:
                    raw_headers = [
                        (k, v)
                        for k, v in raw_headers
                        if k.lower() not in {b"cache-control", b"pragma"}
                    ]
                    raw_headers.extend(
                        [
                            (b"cache-control", b"no-store"),
                            (b"pragma", b"no-cache"),
                        ]
                    )

                existing_names = {k.lower() for k, _ in raw_headers}

                defaults: list[tuple[bytes, bytes]] = [
                    (b"x-content-type-options", b"nosniff"),
                    (b"x-frame-options", b"DENY"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"permissions-policy", b"geolocation=(), microphone=(), camera=()"),
                ]
                if not skip_csp:
                    csp_value = (
                        b"default-src 'none'; frame-ancestors 'none'"
                        if is_api
                        else self._spa_csp
                    )
                    defaults.append((b"content-security-policy", csp_value))
                if self._is_production:
                    defaults.append(
                        (
                            b"strict-transport-security",
                            b"max-age=31536000; includeSubDomains",
                        )
                    )

                for header_name, header_val in defaults:
                    if header_name not in existing_names:
                        raw_headers.append((header_name, header_val))
                        existing_names.add(header_name)

                if is_api and b"cache-control" not in existing_names:
                    raw_headers.append((b"cache-control", b"private, no-store"))
                    if b"pragma" not in existing_names:
                        raw_headers.append((b"pragma", b"no-cache"))

                message["headers"] = raw_headers

            await send(message)

        await self.app(scope, receive, wrapped_send)
