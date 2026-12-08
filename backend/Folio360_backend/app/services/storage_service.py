"""Storage backends (local filesystem + boto3 S3/R2) and signed URL helpers for Document Vault."""

import base64
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import io
import logging
import os
from pathlib import Path
import re
import secrets
import tempfile
import threading
import time
from typing import Any, Literal, Protocol
from urllib.parse import quote
import uuid

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import status

from app.core.config import Settings, normalize_api_v1_prefix
from app.core.exceptions import AppException, ResourceNotFoundError

logger = logging.getLogger("folio360.storage")

_STORAGE_KEY_RE = re.compile(
    r"\A(?:[a-z0-9][a-z0-9_-]{0,31}/)?"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z"
)
_NAMESPACE_RE = re.compile(r"\A[a-z0-9][a-z0-9_-]{0,31}\Z")
_DEV_EPHEMERAL_SIGNING_SECRET = secrets.token_bytes(32)


def _validate_namespace(namespace: str) -> str:
    cleaned = namespace.strip().lower()
    if not _NAMESPACE_RE.fullmatch(cleaned):
        raise AppException(
            message="Invalid document storage namespace",
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    return cleaned


def build_quarantine_storage_key(
    user_id: uuid.UUID,
    document_id: uuid.UUID,
    *,
    namespace: str = "quarantine",
) -> str:
    """Build a server-controlled quarantine storage key `<namespace>/<user_id>/<doc_id>`."""
    ns = _validate_namespace(namespace)
    key = f"{ns}/{user_id}/{document_id}"
    return validate_storage_key(key)


def build_trusted_storage_key(
    user_id: uuid.UUID,
    document_id: uuid.UUID,
    *,
    namespace: str = "trusted",
) -> str:
    """Build a server-controlled trusted storage key `<namespace>/<user_id>/<doc_id>`."""
    ns = _validate_namespace(namespace)
    key = f"{ns}/{user_id}/{document_id}"
    return validate_storage_key(key)


def is_trusted_storage_key(
    storage_key: str,
    *,
    trusted_namespace: str = "trusted",
) -> bool:
    """Verify that storage_key resides strictly inside the trusted namespace."""
    try:
        validate_storage_key(storage_key)
        ns = _validate_namespace(trusted_namespace)
    except AppException:
        return False
    return storage_key.startswith(f"{ns}/")


def validate_storage_key(storage_key: str) -> str:
    """Validate that storage_key strictly follows server-generated `[ns/]<uuid>/<uuid>` format."""
    if not isinstance(storage_key, str) or not _STORAGE_KEY_RE.fullmatch(storage_key):
        raise AppException(
            message="Invalid document storage key format",
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    return storage_key


def safe_content_disposition(
    disposition: Literal["inline", "attachment"],
    filename: str,
) -> str:
    """Build a safe Content-Disposition header value without header injection or raw paths."""
    base = Path(filename).name if filename else "document"
    cleaned = "".join(
        ch for ch in base if ord(ch) >= 0x20 and ord(ch) != 0x7F and ch not in {'"', "\\", ";", "\r", "\n"}
    ).strip()
    if not cleaned:
        cleaned = "document"
    ascii_fallback = "".join(ch if 0x20 <= ord(ch) <= 0x7E else "_" for ch in cleaned) or "document"
    encoded_utf8 = quote(cleaned, safe="")
    return f'{disposition}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded_utf8}'


def _resolve_signing_secret(settings: Settings) -> bytes:
    if settings.DOCUMENT_SIGNING_SECRET is not None:
        raw = settings.DOCUMENT_SIGNING_SECRET.get_secret_value().strip()
        if raw:
            return raw.encode("utf-8")
    if settings.JWT_SECRET_KEY is not None:
        raw = settings.JWT_SECRET_KEY.get_secret_value().strip()
        if raw:
            # Domain-separated subkey so raw JWT signing material is never reused directly
            return hmac.new(
                raw.encode("utf-8"),
                b"folio360:document-signing-v1",
                hashlib.sha256,
            ).digest()
    if settings.ENVIRONMENT == "production":
        raise RuntimeError(
            "DOCUMENT_SIGNING_SECRET or JWT_SECRET_KEY must be configured in production"
        )
    return _DEV_EPHEMERAL_SIGNING_SECRET


def generate_local_content_token(
    *,
    document_id: uuid.UUID,
    disposition: Literal["inline", "attachment"],
    expires_at_ts: int,
    settings: Settings,
) -> str:
    """Generate a short-lived, document- and disposition-bound HMAC-SHA256 token."""
    secret = _resolve_signing_secret(settings)
    payload = f"{document_id}:{disposition}:{expires_at_ts}".encode("utf-8")
    digest = hmac.new(secret, payload, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return f"{expires_at_ts}.{sig_b64}"


def verify_local_content_token(
    token: str,
    *,
    document_id: uuid.UUID,
    disposition: Literal["inline", "attachment"],
    settings: Settings,
) -> bool:
    """Verify HMAC signature and expiry of a local document content token."""
    if not isinstance(token, str) or "." not in token:
        return False
    exp_str, sig_b64 = token.split(".", 1)
    if not exp_str.isdigit() or not sig_b64:
        return False
    expires_at_ts = int(exp_str)
    if expires_at_ts < int(time.time()):
        return False

    secret = _resolve_signing_secret(settings)
    payload = f"{document_id}:{disposition}:{expires_at_ts}".encode("utf-8")
    expected_digest = hmac.new(secret, payload, hashlib.sha256).digest()
    expected_b64 = base64.urlsafe_b64encode(expected_digest).decode("ascii").rstrip("=")
    return hmac.compare_digest(sig_b64, expected_b64)


def generate_scoped_content_token(
    *,
    scope: str,
    resource_id: uuid.UUID,
    expires_at_ts: int,
    settings: Settings,
) -> str:
    """Generate a short-lived HMAC-SHA256 token bound to a storage resource scope and ID."""
    secret = _resolve_signing_secret(settings)
    payload = f"{scope}:{resource_id}:{expires_at_ts}".encode("utf-8")
    digest = hmac.new(secret, payload, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return f"{expires_at_ts}.{sig_b64}"


def verify_scoped_content_token(
    token: str,
    *,
    scope: str,
    resource_id: uuid.UUID,
    settings: Settings,
) -> bool:
    """Verify HMAC signature and expiry of a scoped content access token."""
    if not isinstance(token, str) or "." not in token:
        return False
    exp_str, sig_b64 = token.split(".", 1)
    if not exp_str.isdigit() or not sig_b64:
        return False
    expires_at_ts = int(exp_str)
    if expires_at_ts < int(time.time()):
        return False
    secret = _resolve_signing_secret(settings)
    payload = f"{scope}:{resource_id}:{expires_at_ts}".encode("utf-8")
    expected_digest = hmac.new(secret, payload, hashlib.sha256).digest()
    expected_b64 = base64.urlsafe_b64encode(expected_digest).decode("ascii").rstrip("=")
    return hmac.compare_digest(sig_b64, expected_b64)


@dataclass(frozen=True, slots=True)
class StorageObjectMetadata:
    """Metadata returned by StorageBackend.head_object (etag is provider metadata, not SHA-256)."""

    exists: bool
    size_bytes: int | None = None
    content_type: str | None = None
    etag: str | None = None


@dataclass(frozen=True, slots=True)
class StorageProviderConfig:
    """Independent S3-compatible provider configuration (S3, Backblaze B2, or Tigris)."""

    provider_name: Literal["s3", "b2", "tigris"]
    endpoint_url: str | None
    bucket_name: str
    region: str
    access_key_id: str
    secret_access_key: str
    force_path_style: bool = False
    max_pool_connections: int = 50
    connect_timeout_seconds: float = 5.0
    read_timeout_seconds: float = 30.0


class StorageBackend(Protocol):
    """Abstract interface for private document binary storage."""

    backend_name: Literal["local", "s3"]

    def put_object(self, *, storage_key: str, data: bytes, content_type: str) -> None:
        """Persist document bytes privately under storage_key."""
        ...

    def put_stream(
        self,
        *,
        storage_key: str,
        chunks: Iterator[bytes],
        content_type: str,
    ) -> None:
        """Persist streamed document chunks privately under storage_key."""
        ...

    def read_bytes(self, *, storage_key: str) -> bytes:
        """Read private document bytes stored at storage_key."""
        ...

    def iter_chunks(
        self,
        *,
        storage_key: str,
        chunk_size: int = 65536,
    ) -> Iterator[bytes]:
        """Stream private document bytes stored at storage_key in bounded chunks."""
        ...

    def head_object(self, *, storage_key: str) -> StorageObjectMetadata:
        """Inspect object existence and metadata without downloading object bytes."""
        ...

    def promote_object(
        self,
        *,
        source_key: str,
        destination_key: str,
        content_type: str,
    ) -> None:
        """Promote a scanned object from quarantine namespace to trusted namespace."""
        ...

    def delete_object(self, *, storage_key: str) -> None:
        """Delete document object at storage_key idempotently."""
        ...

    def generate_signed_url(
        self,
        *,
        document_id: uuid.UUID,
        storage_key: str,
        filename: str,
        content_type: str,
        disposition: Literal["inline", "attachment"],
        ttl_seconds: int,
    ) -> tuple[str, datetime]:
        """Generate an expiring URL and its UTC expiry timestamp."""
        ...


class LocalFilesystemStorage:
    """Local disk storage backend for development and automated tests."""

    backend_name: Literal["local", "s3"] = "local"

    def __init__(self, *, root_dir: str, settings: Settings) -> None:
        self._root_dir = Path(root_dir).resolve()
        self._settings = settings

    def _resolve_path(self, storage_key: str) -> Path:
        validate_storage_key(storage_key)
        target = (self._root_dir / storage_key).resolve()
        if not target.is_relative_to(self._root_dir):
            raise AppException(
                message="Resolved storage path escaped root directory",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        return target

    def put_object(self, *, storage_key: str, data: bytes, content_type: str) -> None:
        del content_type
        target = self._resolve_path(storage_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                dir=target.parent,
                prefix=".tmp_",
                delete=False,
            ) as tmp_file:
                tmp_path = tmp_file.name
                tmp_file.write(data)
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.chmod(tmp_path, 0o640)
            os.replace(tmp_path, target)
            tmp_path = None
        except OSError as exc:
            logger.error(
                "Local document storage write failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to write document to local storage",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from None
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def put_stream(
        self,
        *,
        storage_key: str,
        chunks: Iterator[bytes],
        content_type: str,
    ) -> None:
        del content_type
        target = self._resolve_path(storage_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb",
                dir=target.parent,
                prefix=".tmp_",
                delete=False,
            ) as tmp_file:
                tmp_path = tmp_file.name
                for chunk in chunks:
                    if chunk:
                        tmp_file.write(chunk)
                tmp_file.flush()
                os.fsync(tmp_file.fileno())
            os.chmod(tmp_path, 0o640)
            os.replace(tmp_path, target)
            tmp_path = None
        except OSError as exc:
            logger.error(
                "Local document storage stream write failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to write document to local storage",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from None
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def read_bytes(self, *, storage_key: str) -> bytes:
        target = self._resolve_path(storage_key)
        try:
            return target.read_bytes()
        except FileNotFoundError:
            raise ResourceNotFoundError(
                message="Document object missing from local storage",
                public_message="Document content not found.",
                error_code="DOCUMENT_NOT_FOUND",
            ) from None
        except OSError as exc:
            logger.error(
                "Local document storage read failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to read document from local storage",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from None

    def iter_chunks(
        self,
        *,
        storage_key: str,
        chunk_size: int = 65536,
    ) -> Iterator[bytes]:
        target = self._resolve_path(storage_key)
        if not target.exists():
            raise ResourceNotFoundError(
                message="Document object missing from local storage",
                public_message="Document content not found.",
                error_code="DOCUMENT_NOT_FOUND",
            )
        try:
            with target.open("rb") as handle:
                while True:
                    chunk = handle.read(chunk_size)
                    if not chunk:
                        break
                    yield chunk
        except OSError as exc:
            logger.error(
                "Local document storage stream read failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to read document from local storage",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from None

    def head_object(self, *, storage_key: str) -> StorageObjectMetadata:
        target = self._resolve_path(storage_key)
        try:
            stat_result = target.stat()
        except FileNotFoundError:
            return StorageObjectMetadata(exists=False)
        except OSError as exc:
            logger.error(
                "Local document storage stat failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to inspect document in local storage",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from None
        return StorageObjectMetadata(exists=True, size_bytes=int(stat_result.st_size))

    def delete_object(self, *, storage_key: str) -> None:
        target = self._resolve_path(storage_key)
        try:
            target.unlink(missing_ok=True)
        except OSError as exc:
            logger.warning(
                "Local document storage delete failed: exception=%s",
                type(exc).__name__,
            )

    def promote_object(
        self,
        *,
        source_key: str,
        destination_key: str,
        content_type: str,
    ) -> None:
        """Copy quarantined object atomically into trusted path, then remove quarantine object."""
        self._resolve_path(source_key)
        self._resolve_path(destination_key)
        data = self.read_bytes(storage_key=source_key)
        self.put_object(
            storage_key=destination_key,
            data=data,
            content_type=content_type,
        )
        self.delete_object(storage_key=source_key)

    def generate_signed_url(
        self,
        *,
        document_id: uuid.UUID,
        storage_key: str,
        filename: str,
        content_type: str,
        disposition: Literal["inline", "attachment"],
        ttl_seconds: int,
    ) -> tuple[str, datetime]:
        del filename, content_type
        validate_storage_key(storage_key)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds)
        expires_at_ts = int(expires_at.timestamp())
        token = generate_local_content_token(
            document_id=document_id,
            disposition=disposition,
            expires_at_ts=expires_at_ts,
            settings=self._settings,
        )
        prefix = normalize_api_v1_prefix(self._settings.API_V1_PREFIX)
        base = self._settings.BACKEND_BASE_URL.rstrip("/")
        url = (
            f"{base}{prefix}/documents/{document_id}/content"
            f"?token={quote(token, safe='.')}&disposition={disposition}"
        )
        return url, expires_at


_S3ClientKey = tuple[str | None, str, str, str, str, int, float, float]
_S3_CLIENT_LOCK = threading.Lock()
_S3_CLIENTS: dict[_S3ClientKey, Any] = {}
_S3_APP_OWNERS: dict[int, _S3ClientKey] = {}


def _hash_s3_credential(secret_value: str) -> str:
    return hashlib.sha256(secret_value.encode("utf-8")).hexdigest()


def _build_s3_client_key_from_config(cfg: StorageProviderConfig) -> _S3ClientKey:
    addressing_style = "path" if cfg.force_path_style else "auto"
    return (
        cfg.endpoint_url,
        cfg.region,
        addressing_style,
        _hash_s3_credential(cfg.access_key_id),
        _hash_s3_credential(cfg.secret_access_key),
        int(cfg.max_pool_connections),
        float(cfg.connect_timeout_seconds),
        float(cfg.read_timeout_seconds),
    )


def _build_s3_client_key(settings: Settings) -> _S3ClientKey:
    if settings.S3_ACCESS_KEY_ID is None or settings.S3_SECRET_ACCESS_KEY is None:
        raise RuntimeError(
            "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be configured for S3 storage"
        )
    addressing_style = "path" if settings.S3_FORCE_PATH_STYLE else "auto"
    return (
        settings.S3_ENDPOINT_URL,
        settings.S3_REGION,
        addressing_style,
        _hash_s3_credential(settings.S3_ACCESS_KEY_ID.get_secret_value()),
        _hash_s3_credential(settings.S3_SECRET_ACCESS_KEY.get_secret_value()),
        int(settings.S3_MAX_POOL_CONNECTIONS),
        float(settings.S3_CONNECT_TIMEOUT_SECONDS),
        float(settings.S3_READ_TIMEOUT_SECONDS),
    )


def _create_boto3_s3_client_from_config(cfg: StorageProviderConfig) -> Any:
    addressing_style = "path" if cfg.force_path_style else "auto"
    return boto3.client(
        "s3",
        endpoint_url=cfg.endpoint_url,
        region_name=cfg.region,
        aws_access_key_id=cfg.access_key_id,
        aws_secret_access_key=cfg.secret_access_key,
        config=BotoConfig(
            signature_version="s3v4",
            s3={"addressing_style": addressing_style},
            max_pool_connections=int(cfg.max_pool_connections),
            connect_timeout=float(cfg.connect_timeout_seconds),
            read_timeout=float(cfg.read_timeout_seconds),
        ),
    )


def _create_boto3_s3_client(settings: Settings) -> Any:
    if settings.S3_ACCESS_KEY_ID is None or settings.S3_SECRET_ACCESS_KEY is None:
        raise RuntimeError(
            "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be configured for S3 storage"
        )
    addressing_style = "path" if settings.S3_FORCE_PATH_STYLE else "auto"
    return boto3.client(
        "s3",
        endpoint_url=settings.S3_ENDPOINT_URL,
        region_name=settings.S3_REGION,
        aws_access_key_id=settings.S3_ACCESS_KEY_ID.get_secret_value(),
        aws_secret_access_key=settings.S3_SECRET_ACCESS_KEY.get_secret_value(),
        config=BotoConfig(
            signature_version="s3v4",
            s3={"addressing_style": addressing_style},
            max_pool_connections=int(settings.S3_MAX_POOL_CONNECTIONS),
            connect_timeout=float(settings.S3_CONNECT_TIMEOUT_SECONDS),
            read_timeout=float(settings.S3_READ_TIMEOUT_SECONDS),
        ),
    )


def register_s3_client_owner(owner_id: int, settings: Settings) -> None:
    """Register a live application lifespan owner for its effective S3 client config (lazy)."""
    if (
        settings.STORAGE_BACKEND != "s3"
        or settings.S3_ACCESS_KEY_ID is None
        or settings.S3_SECRET_ACCESS_KEY is None
    ):
        return
    key = _build_s3_client_key(settings)
    with _S3_CLIENT_LOCK:
        _S3_APP_OWNERS[owner_id] = key


def _get_or_create_cached_s3_client_for_config(cfg: StorageProviderConfig) -> Any:
    key = _build_s3_client_key_from_config(cfg)
    with _S3_CLIENT_LOCK:
        cached = _S3_CLIENTS.get(key)
        if cached is not None:
            return cached
        client = _create_boto3_s3_client_from_config(cfg)
        _S3_CLIENTS[key] = client
        return client


def _get_or_create_cached_s3_client(settings: Settings) -> Any:
    key = _build_s3_client_key(settings)
    with _S3_CLIENT_LOCK:
        cached = _S3_CLIENTS.get(key)
        if cached is not None:
            return cached
        client = _create_boto3_s3_client(settings)
        _S3_CLIENTS[key] = client
        return client


def close_cached_s3_clients(*, owner_id: int | None = None) -> None:
    """Close owned cached S3 client(s) and clear cache entries safely (idempotent)."""
    clients_to_close: list[Any] = []
    with _S3_CLIENT_LOCK:
        if owner_id is None:
            clients_to_close.extend(_S3_CLIENTS.values())
            _S3_CLIENTS.clear()
            _S3_APP_OWNERS.clear()
        else:
            owned_key = _S3_APP_OWNERS.pop(owner_id, None)
            if owned_key is not None and owned_key not in _S3_APP_OWNERS.values():
                client = _S3_CLIENTS.pop(owned_key, None)
                if client is not None:
                    clients_to_close.append(client)

    for client in clients_to_close:
        close_fn = getattr(client, "close", None)
        if callable(close_fn):
            try:
                close_fn()
            except Exception as exc:
                logger.error(
                    "Error closing cached S3 client during cleanup: exception=%s",
                    type(exc).__name__,
                )


class S3CompatibleStorage:
    """Private S3-compatible object storage backend (AWS S3, R2, Backblaze B2, Tigris via boto3)."""

    backend_name: Literal["local", "s3"] = "s3"

    def __init__(
        self,
        *,
        settings: Settings | None = None,
        client: object | None = None,
        provider_config: StorageProviderConfig | None = None,
    ) -> None:
        if provider_config is not None:
            self._bucket = provider_config.bucket_name
            self.provider_name: str = provider_config.provider_name
            if client is not None:
                self._client = client
                return
            self._client = _create_boto3_s3_client_from_config(provider_config)
            return

        if settings is None:
            raise RuntimeError("Either settings or provider_config must be provided")
        if not settings.S3_BUCKET_NAME:
            raise RuntimeError("S3_BUCKET_NAME must be configured for S3 storage")
        self._bucket = settings.S3_BUCKET_NAME
        self.provider_name = "s3"
        if client is not None:
            self._client = client
            return

        self._client = _create_boto3_s3_client(settings)

    def put_object(self, *, storage_key: str, data: bytes, content_type: str) -> None:
        validate_storage_key(storage_key)
        try:
            self._client.put_object(  # type: ignore[attr-defined]
                Bucket=self._bucket,
                Key=storage_key,
                Body=data,
                ContentType=content_type,
            )
        except (BotoCoreError, ClientError) as exc:
            logger.error(
                "S3 put_object failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to store document object in S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None

    def put_stream(
        self,
        *,
        storage_key: str,
        chunks: Iterator[bytes],
        content_type: str,
    ) -> None:
        validate_storage_key(storage_key)
        stream = _ChunkIteratorStream(chunks)
        try:
            upload_fn = getattr(self._client, "upload_fileobj", None)
            if callable(upload_fn):
                upload_fn(
                    stream,
                    self._bucket,
                    storage_key,
                    ExtraArgs={"ContentType": content_type},
                )
            else:
                self._client.put_object(  # type: ignore[attr-defined]
                    Bucket=self._bucket,
                    Key=storage_key,
                    Body=stream.read(),
                    ContentType=content_type,
                )
        except (BotoCoreError, ClientError) as exc:
            logger.error(
                "S3 put_stream failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to store document object in S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None

    def read_bytes(self, *, storage_key: str) -> bytes:
        validate_storage_key(storage_key)
        try:
            response = self._client.get_object(  # type: ignore[attr-defined]
                Bucket=self._bucket,
                Key=storage_key,
            )
            body = response["Body"]
            return bytes(body.read())
        except ClientError as exc:
            error_code = str(exc.response.get("Error", {}).get("Code", ""))
            if error_code in {"NoSuchKey", "404"}:
                raise ResourceNotFoundError(
                    message="Document object missing from S3 storage",
                    public_message="Document content not found.",
                    error_code="DOCUMENT_NOT_FOUND",
                ) from None
            logger.error(
                "S3 get_object failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to read document object from S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None
        except BotoCoreError as exc:
            logger.error(
                "S3 get_object failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to read document object from S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None

    def iter_chunks(
        self,
        *,
        storage_key: str,
        chunk_size: int = 65536,
    ) -> Iterator[bytes]:
        validate_storage_key(storage_key)
        try:
            response = self._client.get_object(  # type: ignore[attr-defined]
                Bucket=self._bucket,
                Key=storage_key,
            )
            body = response["Body"]
        except ClientError as exc:
            error_code = str(exc.response.get("Error", {}).get("Code", ""))
            if error_code in {"NoSuchKey", "404"}:
                raise ResourceNotFoundError(
                    message="Document object missing from S3 storage",
                    public_message="Document content not found.",
                    error_code="DOCUMENT_NOT_FOUND",
                ) from None
            logger.error(
                "S3 get_object stream failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to read document object from S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None
        except BotoCoreError as exc:
            logger.error(
                "S3 get_object stream failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to read document object from S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None

        iter_fn = getattr(body, "iter_chunks", None)
        if callable(iter_fn):
            for chunk in iter_fn(chunk_size=chunk_size):
                if chunk:
                    yield bytes(chunk)
        else:
            while True:
                chunk = body.read(chunk_size)
                if not chunk:
                    break
                yield bytes(chunk)

    def head_object(self, *, storage_key: str) -> StorageObjectMetadata:
        validate_storage_key(storage_key)
        try:
            response = self._client.head_object(  # type: ignore[attr-defined]
                Bucket=self._bucket,
                Key=storage_key,
            )
        except ClientError as exc:
            error_code = str(exc.response.get("Error", {}).get("Code", ""))
            http_status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            if error_code in {"NoSuchKey", "404", "NotFound"} or http_status == 404:
                return StorageObjectMetadata(exists=False)
            logger.error(
                "S3 head_object failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to inspect document object in S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None
        except BotoCoreError as exc:
            logger.error(
                "S3 head_object failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to inspect document object in S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None

        content_length = response.get("ContentLength")
        etag_raw = response.get("ETag")
        etag = str(etag_raw).strip('"') if etag_raw is not None else None
        return StorageObjectMetadata(
            exists=True,
            size_bytes=int(content_length) if content_length is not None else None,
            content_type=response.get("ContentType"),
            etag=etag,
        )

    def promote_object(
        self,
        *,
        source_key: str,
        destination_key: str,
        content_type: str,
    ) -> None:
        validate_storage_key(source_key)
        validate_storage_key(destination_key)
        try:
            self._client.copy_object(  # type: ignore[attr-defined]
                Bucket=self._bucket,
                CopySource={"Bucket": self._bucket, "Key": source_key},
                Key=destination_key,
                ContentType=content_type,
                MetadataDirective="REPLACE",
            )
        except (BotoCoreError, ClientError) as exc:
            logger.error(
                "S3 promote_object copy failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to promote document object in S3 storage",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None
        self.delete_object(storage_key=source_key)

    def delete_object(self, *, storage_key: str) -> None:
        validate_storage_key(storage_key)
        try:
            self._client.delete_object(  # type: ignore[attr-defined]
                Bucket=self._bucket,
                Key=storage_key,
            )
        except (BotoCoreError, ClientError) as exc:
            logger.warning(
                "S3 delete_object failed: exception=%s",
                type(exc).__name__,
            )

    def generate_signed_url(
        self,
        *,
        document_id: uuid.UUID,
        storage_key: str,
        filename: str,
        content_type: str,
        disposition: Literal["inline", "attachment"],
        ttl_seconds: int,
    ) -> tuple[str, datetime]:
        del document_id
        validate_storage_key(storage_key)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds)
        try:
            url = self._client.generate_presigned_url(  # type: ignore[attr-defined]
                "get_object",
                Params={
                    "Bucket": self._bucket,
                    "Key": storage_key,
                    "ResponseContentType": content_type,
                    "ResponseContentDisposition": safe_content_disposition(
                        disposition,
                        filename,
                    ),
                    "ResponseCacheControl": "private, no-store",
                },
                ExpiresIn=ttl_seconds,
            )
        except (BotoCoreError, ClientError) as exc:
            logger.error(
                "S3 generate_presigned_url failed: exception=%s",
                type(exc).__name__,
            )
            raise AppException(
                message="Failed to generate document access URL",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from None
        return str(url), expires_at


def build_storage_backend(settings: Settings) -> StorageBackend:
    """Instantiate the configured Document Vault storage backend (reusing cached S3 clients)."""
    if settings.STORAGE_BACKEND == "s3":
        if not settings.S3_BUCKET_NAME:
            raise RuntimeError("S3_BUCKET_NAME must be configured for S3 storage")
        return S3CompatibleStorage(
            settings=settings,
            client=_get_or_create_cached_s3_client(settings),
        )
    return LocalFilesystemStorage(
        root_dir=settings.DOCUMENT_LOCAL_STORAGE_DIR,
        settings=settings,
    )


def build_b2_storage_config(settings: Settings) -> StorageProviderConfig:
    """Build validated Backblaze B2 S3-compatible provider configuration."""
    if (
        not settings.B2_BUCKET_NAME
        or settings.B2_ACCESS_KEY_ID is None
        or settings.B2_SECRET_ACCESS_KEY is None
    ):
        raise RuntimeError(
            "B2_BUCKET_NAME, B2_ACCESS_KEY_ID, and B2_SECRET_ACCESS_KEY must be configured for Backblaze B2"
        )
    return StorageProviderConfig(
        provider_name="b2",
        endpoint_url=settings.B2_ENDPOINT_URL,
        bucket_name=settings.B2_BUCKET_NAME,
        region=settings.B2_REGION,
        access_key_id=settings.B2_ACCESS_KEY_ID.get_secret_value(),
        secret_access_key=settings.B2_SECRET_ACCESS_KEY.get_secret_value(),
        force_path_style=settings.B2_FORCE_PATH_STYLE,
        max_pool_connections=settings.B2_MAX_POOL_CONNECTIONS,
        connect_timeout_seconds=settings.B2_CONNECT_TIMEOUT_SECONDS,
        read_timeout_seconds=settings.B2_READ_TIMEOUT_SECONDS,
    )


def build_tigris_storage_config(settings: Settings) -> StorageProviderConfig:
    """Build validated Tigris S3-compatible provider configuration."""
    if (
        not settings.TIGRIS_BUCKET_NAME
        or settings.TIGRIS_ACCESS_KEY_ID is None
        or settings.TIGRIS_SECRET_ACCESS_KEY is None
    ):
        raise RuntimeError(
            "TIGRIS_BUCKET_NAME, TIGRIS_ACCESS_KEY_ID, and TIGRIS_SECRET_ACCESS_KEY must be configured for Tigris"
        )
    return StorageProviderConfig(
        provider_name="tigris",
        endpoint_url=settings.TIGRIS_ENDPOINT_URL,
        bucket_name=settings.TIGRIS_BUCKET_NAME,
        region=settings.TIGRIS_REGION,
        access_key_id=settings.TIGRIS_ACCESS_KEY_ID.get_secret_value(),
        secret_access_key=settings.TIGRIS_SECRET_ACCESS_KEY.get_secret_value(),
        force_path_style=settings.TIGRIS_FORCE_PATH_STYLE,
        max_pool_connections=settings.TIGRIS_MAX_POOL_CONNECTIONS,
        connect_timeout_seconds=settings.TIGRIS_CONNECT_TIMEOUT_SECONDS,
        read_timeout_seconds=settings.TIGRIS_READ_TIMEOUT_SECONDS,
    )


def build_b2_storage(
    settings: Settings,
    *,
    client: object | None = None,
) -> S3CompatibleStorage:
    """Instantiate an independent Backblaze B2 storage backend."""
    cfg = build_b2_storage_config(settings)
    return S3CompatibleStorage(
        provider_config=cfg,
        client=client or _get_or_create_cached_s3_client_for_config(cfg),
    )


def build_tigris_storage(
    settings: Settings,
    *,
    client: object | None = None,
) -> S3CompatibleStorage:
    """Instantiate an independent Tigris secondary storage backend."""
    cfg = build_tigris_storage_config(settings)
    return S3CompatibleStorage(
        provider_config=cfg,
        client=client or _get_or_create_cached_s3_client_for_config(cfg),
    )


def compute_object_sha256_and_size(
    backend: StorageBackend,
    *,
    storage_key: str,
    chunk_size: int = 65536,
) -> tuple[str, int]:
    """Stream object bytes via iter_chunks to compute SHA-256 hex digest and byte length."""
    hasher = hashlib.sha256()
    total_bytes = 0
    for chunk in backend.iter_chunks(storage_key=storage_key, chunk_size=chunk_size):
        hasher.update(chunk)
        total_bytes += len(chunk)
    return hasher.hexdigest(), total_bytes


class _ChunkIteratorStream(io.RawIOBase):
    """Readable non-seekable binary stream adapter over an Iterator[bytes] for boto3 upload_fileobj."""

    def __init__(self, chunks: Iterator[bytes]) -> None:
        super().__init__()
        self._chunks = iter(chunks)
        self._buf = bytearray()
        self._eof = False

    def readable(self) -> bool:
        return True

    def read(self, size: int = -1) -> bytes:
        if size is None or size < 0:
            while not self._eof:
                try:
                    self._buf.extend(next(self._chunks))
                except StopIteration:
                    self._eof = True
            data = bytes(self._buf)
            self._buf.clear()
            return data

        if size == 0:
            return b""

        while len(self._buf) < size and not self._eof:
            try:
                self._buf.extend(next(self._chunks))
            except StopIteration:
                self._eof = True

        out = bytes(self._buf[:size])
        del self._buf[:size]
        return out

    def readinto(self, b: bytearray | memoryview) -> int:  # type: ignore[override]
        data = self.read(len(b))
        n = len(data)
        b[:n] = data
        return n


def is_b2_configured(settings: Settings) -> bool:
    """Return True when Backblaze B2 primary storage credentials and bucket are configured."""
    return bool(
        settings.B2_BUCKET_NAME
        and settings.B2_ACCESS_KEY_ID is not None
        and settings.B2_SECRET_ACCESS_KEY is not None
    )


def is_tigris_configured(settings: Settings) -> bool:
    """Return True when Tigris secondary replica credentials and bucket are configured."""
    return bool(
        settings.TIGRIS_BUCKET_NAME
        and settings.TIGRIS_ACCESS_KEY_ID is not None
        and settings.TIGRIS_SECRET_ACCESS_KEY is not None
    )


def build_primary_document_storage(
    settings: Settings,
) -> tuple[StorageBackend, Literal["b2", "s3", "local"], str | None]:
    """Resolve the active primary document storage backend (B2 required in prod, never falls back to Tigris)."""
    if is_b2_configured(settings):
        return build_b2_storage(settings), "b2", settings.B2_BUCKET_NAME
    if settings.ENVIRONMENT == "production" or (
        settings.ENVIRONMENT == "staging" and not settings.ALLOW_LOCAL_STORAGE_IN_STAGING
    ):
        raise RuntimeError(
            "Backblaze B2 primary storage must be configured in production and staging; "
            "silent fallback to local storage is forbidden"
        )
    if settings.STORAGE_BACKEND == "s3":
        return build_storage_backend(settings), "s3", settings.S3_BUCKET_NAME
    return build_storage_backend(settings), "local", None


def resolve_document_storage(
    *,
    primary_provider: str | None,
    storage_backend: str,
    settings: Settings,
) -> StorageBackend:
    """Resolve the authoritative primary storage backend for an existing document (never Tigris)."""
    if primary_provider == "b2":
        return build_b2_storage(settings)
    if primary_provider == "local":
        return LocalFilesystemStorage(
            root_dir=settings.DOCUMENT_LOCAL_STORAGE_DIR,
            settings=settings,
        )
    if primary_provider == "s3" or storage_backend == "s3":
        if is_b2_configured(settings) and primary_provider != "s3":
            return build_b2_storage(settings)
        return S3CompatibleStorage(
            settings=settings,
            client=_get_or_create_cached_s3_client(settings),
        )
    return LocalFilesystemStorage(
        root_dir=settings.DOCUMENT_LOCAL_STORAGE_DIR,
        settings=settings,
    )
