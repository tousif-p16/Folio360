"""Stage 2B-1 DB integration tests: public JSON gzip, media ETag/304, storage bypass, and privacy."""

from datetime import date, datetime, timezone
from pathlib import Path
import struct
import uuid
import zlib

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Engine, text

from app.core.config import Settings
from app.core.security import create_access_token, hash_password
from app.db.session import build_sessionmaker
from app.main import create_app
from app.models.profile import UserProfile
from app.models.user import User
from app.services.storage_service import LocalFilesystemStorage

pytestmark = pytest.mark.db


def _build_minimal_png(rgb: bytes = b"\xff\x00\x00") -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00" + rgb)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _build_test_app(test_database_url: str, *, storage_dir: str) -> tuple[Settings, object]:
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL=test_database_url,
        JWT_SECRET_KEY="stage2b1-db-jwt-secret-key-at-least-32-chars-long",
        JWT_ISSUER="folio360",
        JWT_AUDIENCE="folio360-api",
        JWT_ACCESS_TOKEN_EXPIRE_MINUTES=15,
        FRONTEND_BASE_URL="http://localhost:5173",
        BACKEND_BASE_URL="http://localhost:8000",
        CORS_ORIGINS=["http://localhost:5173"],
        OAUTH_PKCE_ENCRYPTION_KEY="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
        STORAGE_BACKEND="local",
        DOCUMENT_LOCAL_STORAGE_DIR=storage_dir,
        MALWARE_SCANNER_BACKEND="mock",
    )
    return settings, create_app(settings=settings)


@pytest.fixture
def clean_2b1_db(db_engine: Engine):
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))
    yield
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))


def _create_user_with_profile(db_engine: Engine, *, email: str, slug: str) -> User:
    session_factory = build_sessionmaker(db_engine)
    now = datetime.now(timezone.utc)
    user = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password("StrongPassword!2026"),
        is_active=True,
        is_email_verified=True,
        email_verified_at=now,
        auth_version=0,
    )
    profile = UserProfile(
        id=uuid.uuid4(),
        user_id=user.id,
        slug=slug,
        full_name=f"User {slug}",
        headline="Distributed Systems Engineer",
        bio="Building fast, reliable academic and professional portfolios with strong security and clean architecture.",
        date_of_birth=date(2000, 1, 1),
        profile_completed=True,
        profile_completed_at=now,
    )
    with session_factory() as session:
        session.add(user)
        session.flush()
        session.add(profile)
        session.commit()
        session.refresh(user)
    return user


def _auth_headers(user: User, settings: Settings) -> dict[str, str]:
    token, _ = create_access_token(
        user_id=user.id,
        auth_version=user.auth_version,
        settings=settings,
    )
    return {"Authorization": f"Bearer {token}"}


def test_public_profile_gzip_and_account_export_uncompressed(
    db_engine: Engine,
    test_database_url: str,
    clean_2b1_db: None,
    tmp_path: Path,
) -> None:
    """Public profile >1KB compresses with gzip while /api/v1/account/export remains uncompressed."""
    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.gzip@example.com", slug="alice_gzip")
    headers = _auth_headers(alice, settings)

    with TestClient(app) as client:  # type: ignore[arg-type]
        # Add two public projects so serialized public profile JSON cleanly exceeds 1024 bytes
        for idx in range(3):
            res_p = client.post(
                "/api/v1/projects",
                headers=headers,
                json={
                    "title": f"Distributed Portfolio Engine {idx}",
                    "summary": "A comprehensive open-source systems project demonstrating scalable indexing, compression, and strict privacy controls across academic records.",
                    "technologies": ["Python", "FastAPI", "PostgreSQL", "React", "TypeScript"],
                    "visibility": "public",
                },
            )
            assert res_p.status_code == 201, res_p.text

        pub_res = client.get(
            "/api/v1/public/profiles/alice_gzip",
            headers={"Accept-Encoding": "gzip"},
        )
        assert pub_res.status_code == 200
        assert pub_res.headers.get("content-encoding") == "gzip"
        assert pub_res.headers.get("cache-control") == "no-store"
        assert pub_res.json()["slug"] == "alice_gzip"

        export_res = client.post(
            "/api/v1/account/export",
            headers={**headers, "Accept-Encoding": "gzip"},
        )
        assert export_res.status_code == 200
        assert export_res.headers.get("content-encoding") is None
        assert "no-store" in export_res.headers.get("cache-control", "").lower()


def test_public_avatar_and_project_image_etag_304_storage_bypass_and_privacy(
    db_engine: Engine,
    test_database_url: str,
    clean_2b1_db: None,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Public avatars & project images return ETag/304 without reading storage; private/inactive never 304."""
    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.etag@example.com", slug="alice_etag")
    alice_headers = _auth_headers(alice, settings)

    read_calls: list[str] = []
    original_read_bytes = LocalFilesystemStorage.read_bytes

    def _spy_read_bytes(self: LocalFilesystemStorage, *, storage_key: str) -> bytes:
        read_calls.append(storage_key)
        return original_read_bytes(self, storage_key=storage_key)

    monkeypatch.setattr(LocalFilesystemStorage, "read_bytes", _spy_read_bytes)

    with TestClient(app) as client:  # type: ignore[arg-type]
        # Upload avatar and public project cover image
        av_up = client.post(
            "/api/v1/profile/me/avatar",
            headers=alice_headers,
            files={"file": ("av.png", _build_minimal_png(b"\xff\x00\x00"), "image/png")},
        )
        assert av_up.status_code == 200, av_up.text
        public_av_url = av_up.json()["avatar_url"].split("?", 1)[0]

        proj_up = client.post(
            "/api/v1/projects",
            headers=alice_headers,
            json={"title": "ETag Showcase", "summary": "Has cover image.", "visibility": "public"},
        )
        assert proj_up.status_code == 201, proj_up.text
        proj_id = proj_up.json()["id"]

        img_up = client.post(
            f"/api/v1/projects/{proj_id}/images",
            headers=alice_headers,
            files={"file": ("cover.png", _build_minimal_png(b"\x00\xff\x00"), "image/png")},
        )
        assert img_up.status_code == 201, img_up.text
        signed_img_url = img_up.json()["url"]
        public_img_url = signed_img_url.split("?", 1)[0]

        # Test BOTH public avatar and public project image
        etags: dict[str, str] = {}
        for url in (public_av_url, public_img_url):
            read_calls.clear()
            r1 = client.get(url)
            assert r1.status_code == 200
            assert r1.headers.get("cache-control") == "public, max-age=300"
            etag = r1.headers.get("etag")
            assert etag and etag.startswith('"') and etag.endswith('"')
            assert len(read_calls) == 1
            etags[url] = etag

            # Exact ETag match -> 304 without storage read
            read_calls.clear()
            r_304 = client.get(url, headers={"If-None-Match": etag})
            assert r_304.status_code == 304
            assert r_304.headers.get("etag") == etag
            assert r_304.headers.get("cache-control") == "public, max-age=300"
            assert r_304.content == b""
            assert read_calls == []

            # Weak ETag match -> 304 without storage read
            read_calls.clear()
            r_weak = client.get(url, headers={"If-None-Match": f"W/{etag}"})
            assert r_weak.status_code == 304
            assert read_calls == []

            # Wildcard * -> 304 without storage read
            read_calls.clear()
            r_star = client.get(url, headers={"If-None-Match": "*"})
            assert r_star.status_code == 304
            assert read_calls == []

            # Non-matching ETag -> 200 and reads storage
            read_calls.clear()
            r_miss = client.get(url, headers={"If-None-Match": '"nonmatching"'})
            assert r_miss.status_code == 200
            assert len(read_calls) == 1

        # Replacing avatar changes ETag -> old ETag returns 200 (never stale 304)
        old_av_etag = etags[public_av_url]
        av_replace = client.post(
            "/api/v1/profile/me/avatar",
            headers=alice_headers,
            files={"file": ("av2.png", _build_minimal_png(b"\x00\x00\xff"), "image/png")},
        )
        assert av_replace.status_code == 200
        r_replaced = client.get(public_av_url, headers={"If-None-Match": old_av_etag})
        assert r_replaced.status_code == 200
        new_av_etag = r_replaced.headers.get("etag")
        assert new_av_etag and new_av_etag != old_av_etag
        etags[public_av_url] = new_av_etag

        # Disabling public_enabled -> 404 even with matching ETag or *; private signed URL has no ETag & no-store
        assert (
            client.patch(
                "/api/v1/profile/me/visibility",
                headers=alice_headers,
                json={"public_enabled": False},
            ).status_code
            == 200
        )
        for url in (public_av_url, public_img_url):
            assert client.get(url, headers={"If-None-Match": etags[url]}).status_code == 404
            assert client.get(url, headers={"If-None-Match": "*"}).status_code == 404

        private_img_res = client.get(signed_img_url, headers={"If-None-Match": etags[public_img_url]})
        assert private_img_res.status_code == 200
        assert private_img_res.headers.get("etag") is None
        assert private_img_res.headers.get("cache-control") == "private, no-store"

        # Re-enable public_enabled, then deactivate user -> 404 even with matching ETag or *
        assert (
            client.patch(
                "/api/v1/profile/me/visibility",
                headers=alice_headers,
                json={"public_enabled": True},
            ).status_code
            == 200
        )
        with build_sessionmaker(db_engine)() as session:
            db_user = session.get(User, alice.id)
            assert db_user is not None
            db_user.is_active = False
            session.commit()

        for url in (public_av_url, public_img_url):
            assert client.get(url, headers={"If-None-Match": etags[url]}).status_code == 404
            assert client.get(url, headers={"If-None-Match": "*"}).status_code == 404
