"""Phase 1 unit tests for isolated AI Sort / Dual-Cloud config, secret redaction, and storage extensions."""

from io import BytesIO
from pathlib import Path
from unittest.mock import MagicMock
import uuid

from botocore.exceptions import ClientError
import pytest

from app.core.config import Settings
from app.core.exceptions import ResourceNotFoundError
from app.core.logging import sanitize_log_text
from app.services.storage_service import (
    LocalFilesystemStorage,
    S3CompatibleStorage,
    build_b2_storage,
    build_b2_storage_config,
    build_storage_backend,
    build_tigris_storage,
    build_tigris_storage_config,
    compute_object_sha256_and_size,
)


def test_phase1_config_defaults_and_optional_credentials() -> None:
    """New AI Sort, B2, and Tigris settings keep optional credentials nullable and preserve existing defaults."""
    settings = Settings(_env_file=None, ENVIRONMENT="testing")

    assert settings.AI_SORT_PROVIDER == "none"
    assert settings.AI_SORT_GEMINI_API_KEY is None
    assert settings.AI_SORT_GEMINI_MODEL == "gemini-3.8-flash"
    assert settings.AI_SORT_GEMINI_BASE_URL == "https://generativelanguage.googleapis.com"

    assert settings.B2_ENDPOINT_URL is None
    assert settings.B2_BUCKET_NAME is None
    assert settings.B2_ACCESS_KEY_ID is None
    assert settings.B2_SECRET_ACCESS_KEY is None
    assert settings.B2_FORCE_PATH_STYLE is True

    assert settings.TIGRIS_ENDPOINT_URL is None
    assert settings.TIGRIS_BUCKET_NAME is None
    assert settings.TIGRIS_ACCESS_KEY_ID is None
    assert settings.TIGRIS_SECRET_ACCESS_KEY is None
    assert settings.TIGRIS_FORCE_PATH_STYLE is False

    # Existing integrations remain untouched
    assert settings.AI_ANALYZER_PROVIDER == "none"
    assert settings.AI_ANALYZER_MODEL == "gemini-2.5-flash"
    assert settings.STORAGE_BACKEND == "local"


def test_phase1_ai_sort_does_not_fallback_and_validates_in_production() -> None:
    """AI_SORT_PROVIDER='gemini' requires AI_SORT_GEMINI_API_KEY even if AI_ANALYZER_API_KEY is set."""
    prod_missing_key = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        DEBUG=False,
        DATABASE_URL="postgresql+psycopg://app:pass@db:5432/folio360",
        EMAIL_FROM_ADDRESS="no-reply@folio360.example.com",
        SMTP_HOST="smtp.example.com",
        SMTP_USER="mailer",
        SMTP_PASSWORD="smtp-pass-value",
        JWT_SECRET_KEY="prod-jwt-secret-key-at-least-32-characters-long",
        FRONTEND_BASE_URL="https://folio360.example.com",
        BACKEND_BASE_URL="https://api.folio360.example.com",
        CORS_ORIGINS=["https://folio360.example.com"],
        COOKIE_SECURE=True,
        REFRESH_COOKIE_SECURE=True,
        MALWARE_SCANNER_BACKEND="clamav",
        CLAMAV_HOST="clamav",
        B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com",
        B2_BUCKET_NAME="folio360-prod-b2",
        B2_REGION="us-west-004",
        B2_ACCESS_KEY_ID="b2-key-id",
        B2_SECRET_ACCESS_KEY="b2-secret-key",
        AI_ANALYZER_API_KEY="existing-analyzer-key-value",
        AI_SORT_PROVIDER="gemini",
        AI_SORT_GEMINI_API_KEY=None,
    )
    with pytest.raises(RuntimeError, match="AI_SORT_GEMINI_API_KEY"):
        prod_missing_key.validate_runtime_requirements()

    prod_mock = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        DEBUG=False,
        DATABASE_URL="postgresql+psycopg://app:pass@db:5432/folio360",
        EMAIL_FROM_ADDRESS="no-reply@folio360.example.com",
        SMTP_HOST="smtp.example.com",
        SMTP_USER="mailer",
        SMTP_PASSWORD="smtp-pass-value",
        JWT_SECRET_KEY="prod-jwt-secret-key-at-least-32-characters-long",
        FRONTEND_BASE_URL="https://folio360.example.com",
        BACKEND_BASE_URL="https://api.folio360.example.com",
        CORS_ORIGINS=["https://folio360.example.com"],
        COOKIE_SECURE=True,
        REFRESH_COOKIE_SECURE=True,
        MALWARE_SCANNER_BACKEND="clamav",
        CLAMAV_HOST="clamav",
        B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com",
        B2_BUCKET_NAME="folio360-prod-b2",
        B2_REGION="us-west-004",
        B2_ACCESS_KEY_ID="b2-key-id",
        B2_SECRET_ACCESS_KEY="b2-secret-key",
        AI_SORT_PROVIDER="mock",
    )
    with pytest.raises(RuntimeError, match="AI_SORT_PROVIDER='mock'"):
        prod_mock.validate_runtime_requirements()


def test_phase1_url_validation_for_ai_sort_b2_and_tigris() -> None:
    """Invalid endpoint/base URLs with credentials or query strings are rejected."""
    with pytest.raises(ValueError, match="AI base URL"):
        Settings(_env_file=None, AI_SORT_GEMINI_BASE_URL="https://user:pass@example.com")

    with pytest.raises(ValueError, match="Cloud storage endpoint URL"):
        Settings(_env_file=None, B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com?foo=bar")

    with pytest.raises(ValueError, match="Cloud storage endpoint URL"):
        Settings(_env_file=None, TIGRIS_ENDPOINT_URL="ftp://fly.storage.tigris.dev")


def test_phase1_logging_redacts_new_secrets_and_presigned_params() -> None:
    """Logging sanitizer redacts AI Sort, B2, Tigris, S3 secrets and presigned signature params."""
    assert (
        sanitize_log_text("AI_SORT_GEMINI_API_KEY=secret-gemini-sort-key")
        == "AI_SORT_GEMINI_API_KEY=[REDACTED]"
    )
    assert (
        sanitize_log_text("B2_ACCESS_KEY_ID=b2key123 B2_SECRET_ACCESS_KEY=b2sec456")
        == "B2_ACCESS_KEY_ID=[REDACTED] B2_SECRET_ACCESS_KEY=[REDACTED]"
    )
    assert (
        sanitize_log_text("TIGRIS_ACCESS_KEY_ID=tig123 TIGRIS_SECRET_ACCESS_KEY=tigsec456")
        == "TIGRIS_ACCESS_KEY_ID=[REDACTED] TIGRIS_SECRET_ACCESS_KEY=[REDACTED]"
    )
    assert (
        sanitize_log_text("S3_SECRET_ACCESS_KEY=s3sec789")
        == "S3_SECRET_ACCESS_KEY=[REDACTED]"
    )
    sanitized_url = sanitize_log_text(
        "https://bucket.s3.example.com/doc?X-Amz-Credential=abc&X-Amz-Signature=deadbeef&response-cache-control=private"
    )
    assert "deadbeef" not in sanitized_url
    assert "X-Amz-Signature=[REDACTED]" in sanitized_url
    assert "X-Amz-Credential=[REDACTED]" in sanitized_url


def test_phase1_local_storage_head_and_streaming_checksum(tmp_path: Path) -> None:
    """LocalFilesystemStorage supports head_object, iter_chunks, and compute_object_sha256_and_size."""
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        STORAGE_BACKEND="local",
        DOCUMENT_LOCAL_STORAGE_DIR=str(tmp_path),
    )
    storage = LocalFilesystemStorage(root_dir=str(tmp_path), settings=settings)
    key = f"trusted/{uuid.uuid4()}/{uuid.uuid4()}"
    payload = b"%PDF-1.7\n" + b"A" * 150_000

    assert storage.head_object(storage_key=key).exists is False

    storage.put_object(storage_key=key, data=payload, content_type="application/pdf")
    meta = storage.head_object(storage_key=key)
    assert meta.exists is True
    assert meta.size_bytes == len(payload)

    digest, size = compute_object_sha256_and_size(storage, storage_key=key, chunk_size=16384)
    import hashlib

    assert digest == hashlib.sha256(payload).hexdigest()
    assert size == len(payload)

    missing_key = f"trusted/{uuid.uuid4()}/{uuid.uuid4()}"
    with pytest.raises(ResourceNotFoundError):
        list(storage.iter_chunks(storage_key=missing_key))


def test_phase1_s3_head_stream_and_independent_b2_tigris_builders() -> None:
    """S3CompatibleStorage supports head_object/iter_chunks and B2/Tigris builders isolate configs."""
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        B2_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com",
        B2_BUCKET_NAME="folio360-b2-primary",
        B2_REGION="us-west-004",
        B2_ACCESS_KEY_ID="b2-key-id",
        B2_SECRET_ACCESS_KEY="b2-secret-key",
        TIGRIS_ENDPOINT_URL="https://fly.storage.tigris.dev",
        TIGRIS_BUCKET_NAME="folio360-tigris-backup",
        TIGRIS_REGION="auto",
        TIGRIS_ACCESS_KEY_ID="tigris-key-id",
        TIGRIS_SECRET_ACCESS_KEY="tigris-secret-key",
    )

    b2_cfg = build_b2_storage_config(settings)
    tigris_cfg = build_tigris_storage_config(settings)
    assert b2_cfg.provider_name == "b2"
    assert b2_cfg.bucket_name == "folio360-b2-primary"
    assert b2_cfg.force_path_style is True
    assert tigris_cfg.provider_name == "tigris"
    assert tigris_cfg.bucket_name == "folio360-tigris-backup"
    assert tigris_cfg.force_path_style is False

    fake_b2_client = MagicMock()
    payload = b"%PDF-1.7\nstream-body"
    fake_b2_client.head_object.return_value = {
        "ContentLength": len(payload),
        "ContentType": "application/pdf",
        "ETag": '"ignored-etag"',
    }
    fake_b2_client.get_object.return_value = {"Body": BytesIO(payload)}

    b2_storage = build_b2_storage(settings, client=fake_b2_client)
    tigris_storage = build_tigris_storage(settings, client=MagicMock())
    assert b2_storage.provider_name == "b2"
    assert tigris_storage.provider_name == "tigris"

    key = f"trusted/{uuid.uuid4()}/{uuid.uuid4()}"
    meta = b2_storage.head_object(storage_key=key)
    assert meta.exists is True
    assert meta.size_bytes == len(payload)
    assert meta.content_type == "application/pdf"
    assert meta.etag == "ignored-etag"

    digest, size = compute_object_sha256_and_size(b2_storage, storage_key=key, chunk_size=8)
    import hashlib

    assert digest == hashlib.sha256(payload).hexdigest()
    assert size == len(payload)

    # 404 head_object returns exists=False cleanly
    fake_b2_client.head_object.side_effect = ClientError(
        {"Error": {"Code": "404"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
        "HeadObject",
    )
    assert b2_storage.head_object(storage_key=key).exists is False

    # Missing B2/Tigris config fails clearly
    empty_settings = Settings(_env_file=None, ENVIRONMENT="testing")
    with pytest.raises(RuntimeError, match="B2_BUCKET_NAME"):
        build_b2_storage(empty_settings)
    with pytest.raises(RuntimeError, match="TIGRIS_BUCKET_NAME"):
        build_tigris_storage(empty_settings)

    # Existing build_storage_backend continues using STORAGE_BACKEND
    assert isinstance(build_storage_backend(empty_settings), LocalFilesystemStorage)
    assert isinstance(S3CompatibleStorage(settings=Settings(_env_file=None, S3_BUCKET_NAME="legacy-bkt"), client=MagicMock()), S3CompatibleStorage)
