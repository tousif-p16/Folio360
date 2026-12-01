"""Service-boundary tests that need no network: real boto3 presigning for private S3 storage."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit
import uuid

from app.core.config import Settings
from app.services.storage_service import S3CompatibleStorage


def _s3_settings() -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        STORAGE_BACKEND="s3",
        S3_BUCKET_NAME="folio360-private",
        S3_ENDPOINT_URL="https://s3.example.invalid",
        S3_ACCESS_KEY_ID="AKIAEXAMPLEEXAMPLE",
        S3_SECRET_ACCESS_KEY="exampleSecretKeyExampleSecretKey000",
        JWT_SECRET_KEY="unit-boundary-jwt-secret-key-at-least-32-characters",
        GOOGLE_CLIENT_ID=None,
        GOOGLE_CLIENT_SECRET=None,
        GITHUB_CLIENT_ID=None,
        GITHUB_CLIENT_SECRET=None,
        GITHUB_PORTFOLIO_CLIENT_ID=None,
        GITHUB_PORTFOLIO_CLIENT_SECRET=None,
        OAUTH_ALLOWED_WEB_REDIRECT_URIS=[],
    )


def test_real_boto3_presigned_url_is_short_lived_private_and_signed_without_network() -> None:
    storage = S3CompatibleStorage(settings=_s3_settings())  # real boto3 client, no I/O
    doc_id = uuid.uuid4()
    key = f"trusted/{uuid.uuid4()}/{doc_id}"
    url, expires_at = storage.generate_signed_url(
        document_id=doc_id,
        storage_key=key,
        filename="marks.pdf",
        content_type="application/pdf",
        disposition="attachment",
        ttl_seconds=120,
    )
    parts = urlsplit(url)
    qs = parse_qs(parts.query)
    assert parts.scheme == "https"
    assert qs["X-Amz-Expires"] == ["120"]  # short TTL is enforced in the signature
    assert qs["response-cache-control"] == ["private, no-store"]
    assert qs["response-content-type"] == ["application/pdf"]
    assert "attachment" in qs["response-content-disposition"][0]
    assert "X-Amz-Signature" in qs and "X-Amz-Credential" in qs
    assert key in parts.path
    # The secret access key must never be embedded in the URL.
    assert "exampleSecretKeyExampleSecretKey000" not in url
    assert expires_at.tzinfo is not None
