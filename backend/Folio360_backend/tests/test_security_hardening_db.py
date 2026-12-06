"""Database-backed security hardening tests: IDOR/BOLA, privacy, and token revocation."""

from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import struct
import uuid
import zlib

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Engine, select, text

from app.core.config import Settings
from app.core.security import create_access_token, generate_opaque_token, hash_opaque_token, hash_password
from app.db.session import build_sessionmaker
from app.main import create_app
from app.models.account import EmailChangeToken
from app.models.document import Document
from app.models.password_reset_token import PasswordResetToken
from app.models.profile import UserProfile
from app.models.user import User


def _build_minimal_png() -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00\xff\x00\x00")
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _build_test_app(
    test_database_url: str,
    *,
    storage_dir: str,
) -> tuple[Settings, object]:
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL=test_database_url,
        JWT_SECRET_KEY="sec-hardening-db-jwt-secret-key-at-least-32-chars",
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
def clean_sec_db(db_engine: Engine):
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))
    yield
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))


def _create_user_with_profile(
    db_engine: Engine,
    *,
    email: str,
    slug: str,
) -> User:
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
        date_of_birth=date(2000, 1, 1),
        contact_email=f"public.{slug}@example.com",
        phone="+1 555 0100",
        location="Bengaluru",
        profile_completed=True,
        profile_completed_at=now,
    )
    with session_factory() as session:
        session.add(user)
        session.flush()
        session.add(profile)
        session.commit()
    return user


def _auth_headers(user: User, settings: Settings) -> dict[str, str]:
    token, _ = create_access_token(
        user_id=user.id,
        auth_version=user.auth_version,
        settings=settings,
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.db
def test_cross_user_idor_and_unscanned_document_blocked_in_experience(
    test_database_url: str,
    db_engine: Engine,
    tmp_path: Path,
    clean_sec_db: None,
) -> None:
    """Verify cross-user IDOR isolation and that unscanned documents cannot be linked to Experience."""
    del clean_sec_db
    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.sec@example.com", slug="alice_sec")
    bob = _create_user_with_profile(db_engine, email="bob.sec@example.com", slug="bob_sec")
    alice_headers = _auth_headers(alice, settings)
    bob_headers = _auth_headers(bob, settings)

    # Create a quarantined (unscanned) document for Alice
    session_factory = build_sessionmaker(db_engine)
    unscanned_doc_id = uuid.uuid4()
    with session_factory() as session:
        session.add(
            Document(
                id=unscanned_doc_id,
                user_id=alice.id,
                title="Pending Transcript",
                category="marksheet",
                original_filename="transcript.png",
                mime_type="image/png",
                size_bytes=68,
                sha256="a" * 64,
                storage_backend="local",
                storage_key=f"quarantine/{alice.id}/{unscanned_doc_id}",
                storage_state="quarantine",
                processing_status="pending_scan",
                show_in_education=True,
            )
        )
        session.commit()

    with TestClient(app) as client:  # type: ignore[arg-type]
        # Alice cannot link her unscanned document to Experience
        exp_bad = client.post(
            "/api/v1/experience",
            headers=alice_headers,
            json={
                "type": "internship",
                "organization": "Acme",
                "role": "Intern",
                "start_date": "2024-01-01",
                "document_ids": [str(unscanned_doc_id)],
            },
        )
        assert exp_bad.status_code == 422
        assert exp_bad.json()["error"]["code"] == "DOCUMENT_NOT_READY"

        # Alice creates a clean experience and skill
        exp_ok = client.post(
            "/api/v1/experience",
            headers=alice_headers,
            json={
                "type": "internship",
                "organization": "Acme",
                "role": "Intern",
                "start_date": "2024-01-01",
                "visibility": "private",
            },
        )
        assert exp_ok.status_code == 201
        alice_exp_id = exp_ok.json()["id"]

        # Bob cannot read, update, or delete Alice's experience or document
        assert client.get(f"/api/v1/experience/{alice_exp_id}", headers=bob_headers).status_code == 404
        assert (
            client.patch(
                f"/api/v1/experience/{alice_exp_id}",
                headers=bob_headers,
                json={"role": "Hacked"},
            ).status_code
            == 404
        )
        assert client.delete(f"/api/v1/experience/{alice_exp_id}", headers=bob_headers).status_code == 404
        assert client.get(f"/api/v1/documents/{unscanned_doc_id}", headers=bob_headers).status_code == 404


@pytest.mark.db
def test_public_profile_avatar_privacy_and_email_change_revokes_reset_tokens(
    test_database_url: str,
    db_engine: Engine,
    tmp_path: Path,
    clean_sec_db: None,
) -> None:
    """Verify avatar access obeys public_enabled, private fields never leak, and email change revokes reset tokens."""
    del clean_sec_db
    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.priv@example.com", slug="alice_priv")
    alice_headers = _auth_headers(alice, settings)
    png_bytes = _build_minimal_png()

    with TestClient(app) as client:  # type: ignore[arg-type]
        up = client.post(
            "/api/v1/profile/me/avatar",
            headers=alice_headers,
            files={"file": ("avatar.png", png_bytes, "image/png")},
        )
        assert up.status_code == 200
        public_avatar_url = up.json()["avatar_url"]
        assert client.get(public_avatar_url).status_code == 200

        # Turn public_enabled=False -> unauthenticated avatar URL without token returns 404
        vis = client.patch(
            "/api/v1/profile/me/visibility",
            headers=alice_headers,
            json={"public_enabled": False},
        )
        assert vis.status_code == 200
        assert client.get(public_avatar_url).status_code == 404
        assert client.get("/api/v1/public/profiles/alice_priv").status_code == 404

        # Owner receives a tokenized avatar URL that serves privately with no-store
        me_prof = client.get("/api/v1/profile/me", headers=alice_headers)
        assert me_prof.status_code == 200
        tokenized_url = me_prof.json()["avatar_url"]
        assert "token=" in tokenized_url
        priv_avatar = client.get(tokenized_url)
        assert priv_avatar.status_code == 200
        assert priv_avatar.headers["cache-control"] == "private, no-store"

        # Seed a pending PasswordResetToken and confirm email change -> reset token must be revoked
        session_factory = build_sessionmaker(db_engine)
        now = datetime.now(timezone.utc)
        raw_reset = generate_opaque_token()
        raw_email_tok = generate_opaque_token()
        with session_factory() as session:
            session.add(
                PasswordResetToken(
                    id=uuid.uuid4(),
                    user_id=alice.id,
                    token_hash=hash_opaque_token(raw_reset),
                    expires_at=now + timedelta(minutes=30),
                )
            )
            session.add(
                EmailChangeToken(
                    id=uuid.uuid4(),
                    user_id=alice.id,
                    new_email="alice.new@example.com",
                    token_hash=hash_opaque_token(raw_email_tok),
                    expires_at=now + timedelta(hours=24),
                )
            )
            session.commit()

        confirm_resp = client.post(
            "/api/v1/account/email/confirm",
            json={"token": raw_email_tok},
        )
        assert confirm_resp.status_code == 200
        assert confirm_resp.json()["email"] == "alice.new@example.com"

        with session_factory() as session:
            reset_row = session.execute(
                select(PasswordResetToken).where(PasswordResetToken.user_id == alice.id)
            ).scalar_one()
            assert reset_row.revoked_at is not None

        # Attempting to use the old reset token fails
        reset_resp = client.post(
            "/api/v1/auth/reset-password",
            json={"token": raw_reset, "new_password": "NewStrongPassword!2026"},
        )
        assert reset_resp.status_code == 400


@pytest.mark.db
def test_avatar_malware_scan_external_avatar_suppression_and_oauth_reauth_db(
    test_database_url: str,
    db_engine: Engine,
    tmp_path: Path,
    clean_sec_db: None,
) -> None:
    """Verify EICAR avatar rejection, unallowlisted external avatar suppression, and OAuth-only re-auth."""
    del clean_sec_db
    from app.services.malware_scanner import EICAR_TEST_SIGNATURE

    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    session_factory = build_sessionmaker(db_engine)
    now = datetime.now(timezone.utc)

    oauth_user = User(
        id=uuid.uuid4(),
        email="oauth.reauth@example.com",
        password_hash=None,
        is_active=True,
        is_email_verified=True,
        email_verified_at=now,
        auth_version=0,
    )
    oauth_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=oauth_user.id,
        slug="oauth_reauth",
        full_name="OAuth User",
        date_of_birth=date(2000, 1, 1),
        profile_picture_url="https://tracker.evil.example/avatar.png",
        avatar_storage_key=None,
        profile_completed=True,
        profile_completed_at=now,
    )
    with session_factory() as session:
        session.add(oauth_user)
        session.flush()
        session.add(oauth_profile)
        session.commit()

    stale_token, _ = create_access_token(
        user_id=oauth_user.id,
        auth_version=0,
        settings=settings,
        now=now - timedelta(minutes=10),
    )
    fresh_token, _ = create_access_token(
        user_id=oauth_user.id,
        auth_version=0,
        settings=settings,
        now=now,
    )

    with TestClient(app) as client:  # type: ignore[arg-type]
        # 1. Public profile suppresses unallowlisted external avatar_url
        pub = client.get("/api/v1/public/profiles/oauth_reauth")
        assert pub.status_code == 200
        assert pub.json()["avatar_url"] is None

        # 2. Infected avatar payload (PNG + EICAR signature in IDAT) is rejected
        png_bytes = _build_minimal_png() + EICAR_TEST_SIGNATURE
        # Note: trailing bytes after IEND fail PNG structural validation (422); embed EICAR inside an ancillary chunk before IEND
        def _chunk(tag: bytes, data: bytes) -> bytes:
            crc = zlib.crc32(tag + data) & 0xFFFFFFFF
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

        ihdr = _chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
        idat = _chunk(b"IDAT", EICAR_TEST_SIGNATURE)
        iend = _chunk(b"IEND", b"")
        infected_png = b"\x89PNG\r\n\x1a\n" + ihdr + idat + iend
        bad_avatar = client.post(
            "/api/v1/profile/me/avatar",
            headers={"Authorization": f"Bearer {fresh_token}"},
            files={"file": ("infected.png", infected_png, "image/png")},
        )
        assert bad_avatar.status_code == 422
        assert bad_avatar.json()["error"]["code"] == "MALWARE_DETECTED"

        # 3. Stale JWT on OAuth-only account cannot request email change or delete account
        stale_email = client.post(
            "/api/v1/account/email",
            headers={"Authorization": f"Bearer {stale_token}"},
            json={"new_email": "new.oauth@example.com"},
        )
        assert stale_email.status_code == 403
        assert stale_email.json()["error"]["details"]["code"] == "REAUTHENTICATION_REQUIRED"

        stale_del = client.request(
            "DELETE",
            "/api/v1/account",
            headers={"Authorization": f"Bearer {stale_token}"},
            json={"confirm": "DELETE"},
        )
        assert stale_del.status_code == 403
        assert stale_del.json()["error"]["details"]["code"] == "REAUTHENTICATION_REQUIRED"

        # 4. Fresh JWT succeeds on OAuth-only account deletion and clears cookie
        fresh_del = client.request(
            "DELETE",
            "/api/v1/account",
            headers={"Authorization": f"Bearer {fresh_token}"},
            json={"confirm": "DELETE"},
        )
        assert fresh_del.status_code == 204
        assert settings.REFRESH_COOKIE_NAME in fresh_del.headers.get("set-cookie", "")


@pytest.mark.db
def test_project_image_metadata_strip_malware_scan_and_private_cache_control(
    test_database_url: str,
    db_engine: Engine,
    tmp_path: Path,
    clean_sec_db: None,
) -> None:
    """Verify project image uploads strip EXIF/text metadata, scan malware, and serve private images no-store."""
    del clean_sec_db
    from app.services.malware_scanner import EICAR_TEST_SIGNATURE

    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.proj@example.com", slug="alice_proj")
    headers = _auth_headers(alice, settings)

    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = _chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    idat = _chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
    iend = _chunk(b"IEND", b"")
    dirty_png = b"\x89PNG\r\n\x1a\n" + ihdr + _chunk(b"tEXt", b"Comment\x00GPS:12.9,77.5") + idat + iend
    infected_png = b"\x89PNG\r\n\x1a\n" + ihdr + _chunk(b"IDAT", EICAR_TEST_SIGNATURE) + iend

    with TestClient(app) as client:  # type: ignore[arg-type]
        proj_res = client.post(
            "/api/v1/projects",
            headers=headers,
            json={"title": "Private Lab", "summary": "Internal prototype", "visibility": "private"},
        )
        assert proj_res.status_code == 201
        proj_id = proj_res.json()["id"]

        bad_img = client.post(
            f"/api/v1/projects/{proj_id}/images",
            headers=headers,
            files={"file": ("evil.png", infected_png, "image/png")},
        )
        assert bad_img.status_code == 422
        assert bad_img.json()["error"]["code"] == "MALWARE_DETECTED"

        ok_img = client.post(
            f"/api/v1/projects/{proj_id}/images",
            headers=headers,
            files={"file": ("clean.png", dirty_png, "image/png")},
        )
        assert ok_img.status_code == 201
        img_url = ok_img.json()["url"]
        assert "token=" in img_url

        # Unauthenticated request without token is denied; tokenized request strips EXIF/tEXt and sets no-store
        assert client.get(img_url.split("?")[0]).status_code == 404
        served = client.get(img_url)
        assert served.status_code == 200
        assert served.headers["cache-control"] == "private, no-store"
        assert b"GPS:12.9" not in served.content


@pytest.mark.db
def test_education_private_by_default_and_public_profile_consent(
    test_database_url: str,
    db_engine: Engine,
    tmp_path: Path,
    clean_sec_db: None,
) -> None:
    """Verify newly created Education records and marks default to private and never leak publicly."""
    del clean_sec_db
    from app.models.education import Education

    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.edu@example.com", slug="alice_edu")
    bob = _create_user_with_profile(db_engine, email="bob.edu@example.com", slug="bob_edu")
    alice_headers = _auth_headers(alice, settings)
    bob_headers = _auth_headers(bob, settings)

    # Direct ORM insert omitting visibility and show_result_publicly uses DB/ORM private defaults
    session_factory = build_sessionmaker(db_engine)
    orm_edu_id = uuid.uuid4()
    with session_factory() as session:
        orm_edu = Education(
            id=orm_edu_id,
            user_id=alice.id,
            institution="Private ORM Institute",
            degree="B.Sc.",
            result_type="percentage",
            result_value="94.5%",
        )
        session.add(orm_edu)
        session.commit()
        session.refresh(orm_edu)
        assert orm_edu.visibility == "private"
        assert orm_edu.show_result_publicly is False

    with TestClient(app) as client:  # type: ignore[arg-type]
        # Upload a trusted PDF marksheet owned by Alice
        up_doc = client.post(
            "/api/v1/documents",
            headers=alice_headers,
            files={"file": ("marksheet.pdf", b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "application/pdf")},
            data={"category": "marksheet", "title": "Confidential Marksheet", "show_in_education": "true"},
        )
        assert up_doc.status_code == 201
        doc_id = up_doc.json()["document"]["id"]

        # API create omitting visibility/show_result_publicly defaults to private + False
        api_edu_res = client.post(
            "/api/v1/education",
            headers=alice_headers,
            json={
                "institution": "National University",
                "degree": "B.Tech",
                "result_type": "percentage",
                "result_value": "91.0%",
                "document_ids": [doc_id],
            },
        )
        assert api_edu_res.status_code == 201
        api_edu = api_edu_res.json()
        assert api_edu["visibility"] == "private"
        assert api_edu["show_result_publicly"] is False

        # Public profile must expose neither private education records, marks, nor documents
        pub_initial = client.get("/api/v1/public/profiles/alice_edu")
        assert pub_initial.status_code == 200
        assert pub_initial.json()["sections"]["education"] == []
        assert pub_initial.json()["sections"]["academics"] is None

        # Private document remains inaccessible to unauthenticated users, Bob, and bogus tokens
        assert client.get(f"/api/v1/documents/{doc_id}").status_code == 401
        assert client.get(f"/api/v1/documents/{doc_id}", headers=bob_headers).status_code == 404
        assert client.get(f"/api/v1/documents/{doc_id}/content?token=invalid_token_value").status_code == 403

        # Explicitly marking the record visibility='public' without show_result_publicly=True hides marks
        pub_toggle = client.patch(
            f"/api/v1/education/{api_edu['id']}",
            headers=alice_headers,
            json={"visibility": "public"},
        )
        assert pub_toggle.status_code == 200
        pub_after_vis = client.get("/api/v1/public/profiles/alice_edu").json()["sections"]["education"]
        assert len(pub_after_vis) == 1
        assert pub_after_vis[0]["institution"] == "National University"
        assert pub_after_vis[0]["result"] is None

        # Explicitly opting into show_result_publicly=True exposes approved result while document content stays protected
        res_toggle = client.patch(
            f"/api/v1/education/{api_edu['id']}",
            headers=alice_headers,
            json={"show_result_publicly": True},
        )
        assert res_toggle.status_code == 200
        pub_explicit_payload = client.get("/api/v1/public/profiles/alice_edu").json()
        pub_explicit = pub_explicit_payload["sections"]["education"]
        assert pub_explicit[0]["result"] == "91.0%"
        assert pub_explicit[0]["documents"] == []
        assert pub_explicit_payload["interests"] == []
        assert client.get(f"/api/v1/documents/{doc_id}/content?token=invalid_token_value").status_code == 403


@pytest.mark.db
def test_oauth_only_refresh_does_not_bypass_fresh_auth_and_hybrid_password_still_works(
    db_engine: Engine,
    test_database_url: str,
    clean_sec_db: None,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Refreshing a stale session must preserve immutable auth_time and never bypass OAuth re-auth."""
    from app.core.security import decode_access_token
    from app.models.refresh_session import RefreshSession
    from app.services import account_service
    from app.services.email_service import EmailSendResult

    monkeypatch.setattr(
        account_service,
        "send_email_change_verification_email",
        lambda **kwargs: EmailSendResult(sent=True),
    )

    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    session_factory = build_sessionmaker(db_engine)
    now = datetime.now(timezone.utc)
    stale_auth_dt = now - timedelta(minutes=10)
    stale_auth_ts = int(stale_auth_dt.timestamp())

    # 1. Create an OAuth-only user (password_hash=None) with a 10-minute-old refresh session
    oauth_user = User(
        id=uuid.uuid4(),
        email="oauth.stale@example.com",
        password_hash=None,
        is_active=True,
        is_email_verified=True,
        email_verified_at=stale_auth_dt,
        auth_version=0,
    )
    oauth_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=oauth_user.id,
        slug="oauth_stale_user",
        full_name="OAuth Stale User",
        date_of_birth=date(2000, 1, 1),
        profile_completed=True,
        profile_completed_at=stale_auth_dt,
    )
    oauth_raw_refresh = generate_opaque_token()
    oauth_session = RefreshSession(
        user_id=oauth_user.id,
        family_id=uuid.uuid4(),
        token_hash=hash_opaque_token(oauth_raw_refresh),
        client_type="web",
        created_at=stale_auth_dt,
        expires_at=now + timedelta(days=7),
        family_expires_at=now + timedelta(days=30),
    )

    # 2. Create a hybrid user (has password_hash) with a 10-minute-old refresh session
    hybrid_user = User(
        id=uuid.uuid4(),
        email="hybrid.stale@example.com",
        password_hash=hash_password("HybridStrong!2026"),
        is_active=True,
        is_email_verified=True,
        email_verified_at=stale_auth_dt,
        auth_version=0,
    )
    hybrid_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=hybrid_user.id,
        slug="hybrid_stale_user",
        full_name="Hybrid Stale User",
        date_of_birth=date(2000, 1, 1),
        profile_completed=True,
        profile_completed_at=stale_auth_dt,
    )
    hybrid_raw_refresh = generate_opaque_token()
    hybrid_session = RefreshSession(
        user_id=hybrid_user.id,
        family_id=uuid.uuid4(),
        token_hash=hash_opaque_token(hybrid_raw_refresh),
        client_type="web",
        created_at=stale_auth_dt,
        expires_at=now + timedelta(days=7),
        family_expires_at=now + timedelta(days=30),
    )

    with session_factory() as session:
        session.add_all([oauth_user, hybrid_user])
        session.flush()
        session.add_all([oauth_profile, hybrid_profile, oauth_session, hybrid_session])
        session.commit()

    with TestClient(app) as client:  # type: ignore[arg-type]
        # Ordinary refresh succeeds for OAuth-only user, but preserves original auth_time
        client.cookies.set(settings.REFRESH_COOKIE_NAME, oauth_raw_refresh)
        oauth_refresh = client.post(
            "/api/v1/auth/refresh",
            headers={"X-Client-Type": "web", "Origin": "http://localhost:5173"},
        )
        assert oauth_refresh.status_code == 200, oauth_refresh.text
        refreshed_access = oauth_refresh.json()["access_token"]
        _, _, claims = decode_access_token(refreshed_access, settings=settings)
        assert claims["auth_time"] == stale_auth_ts
        assert claims["iat"] >= stale_auth_ts + 590

        oauth_headers = {"Authorization": f"Bearer {refreshed_access}"}

        # Refreshed token must STILL be rejected for sensitive OAuth-only account operations
        email_res = client.post(
            "/api/v1/account/email",
            headers=oauth_headers,
            json={"new_email": "oauth.hijack@example.com"},
        )
        assert email_res.status_code == 403
        assert email_res.json()["error"]["details"]["code"] == "REAUTHENTICATION_REQUIRED"

        del_res = client.request(
            "DELETE",
            "/api/v1/account",
            headers=oauth_headers,
            json={"confirm": "DELETE"},
        )
        assert del_res.status_code == 403
        assert del_res.json()["error"]["details"]["code"] == "REAUTHENTICATION_REQUIRED"

        # Hybrid user refreshing a stale session can still perform sensitive ops via password verification
        client.cookies.clear()
        client.cookies.set(settings.REFRESH_COOKIE_NAME, hybrid_raw_refresh)
        hybrid_refresh = client.post(
            "/api/v1/auth/refresh",
            headers={"X-Client-Type": "web", "Origin": "http://localhost:5173"},
        )
        assert hybrid_refresh.status_code == 200, hybrid_refresh.text
        hybrid_headers = {"Authorization": f"Bearer {hybrid_refresh.json()['access_token']}"}

        hybrid_email = client.post(
            "/api/v1/account/email",
            headers=hybrid_headers,
            json={
                "new_email": "hybrid.new@example.com",
                "current_password": "HybridStrong!2026",
            },
        )
        assert hybrid_email.status_code == 200, hybrid_email.text

        hybrid_del = client.request(
            "DELETE",
            "/api/v1/account",
            headers=hybrid_headers,
            json={"current_password": "HybridStrong!2026", "confirm": "DELETE"},
        )
        assert hybrid_del.status_code == 204, hybrid_del.text


@pytest.mark.db
def test_public_media_visibility_and_inactive_account_enforcement(
    db_engine: Engine,
    test_database_url: str,
    clean_sec_db: None,
    tmp_path: Path,
) -> None:
    """Project images enforce public visibility and inactive users are blocked across public & signed routes."""
    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    alice = _create_user_with_profile(db_engine, email="alice.media@example.com", slug="alice_media")
    alice_headers = _auth_headers(alice, settings)
    png_bytes = _build_minimal_png()

    with TestClient(app) as client:  # type: ignore[arg-type]
        # 1. Upload avatar, public project + image, private document, and share link
        avatar_res = client.post(
            "/api/v1/profile/me/avatar",
            headers=alice_headers,
            files={"file": ("avatar.png", png_bytes, "image/png")},
        )
        assert avatar_res.status_code == 200, avatar_res.text
        public_avatar_url = avatar_res.json()["avatar_url"].split("?", 1)[0]

        proj_res = client.post(
            "/api/v1/projects",
            headers=alice_headers,
            json={
                "title": "Public Visual Project",
                "summary": "Has a cover image.",
                "visibility": "public",
            },
        )
        assert proj_res.status_code == 201, proj_res.text
        proj_id = proj_res.json()["id"]

        img_res = client.post(
            f"/api/v1/projects/{proj_id}/images",
            headers=alice_headers,
            files={"file": ("cover.png", png_bytes, "image/png")},
        )
        assert img_res.status_code == 201, img_res.text
        signed_proj_img_url = img_res.json()["url"]
        unsigned_proj_img_url = signed_proj_img_url.split("?", 1)[0]
        assert "?token=" in signed_proj_img_url

        doc_res = client.post(
            "/api/v1/documents",
            headers=alice_headers,
            files={"file": ("cert.png", png_bytes, "image/png")},
            data={"title": "Proof", "category": "certificate"},
        )
        assert doc_res.status_code == 201, doc_res.text
        doc_id = doc_res.json()["document"]["id"]
        signed_doc_url = client.get(
            f"/api/v1/documents/{doc_id}/preview",
            headers=alice_headers,
        ).json()["url"]

        share_res = client.post(
            "/api/v1/sharing/links",
            headers=alice_headers,
            json={
                "label": "Recruiter Pack",
                "expires_at": (datetime.now(timezone.utc) + timedelta(days=3)).isoformat(),
                "items": [{"type": "project", "id": proj_id}],
            },
        )
        assert share_res.status_code == 201, share_res.text
        share_token = share_res.json()["url"].rstrip("/").rsplit("/", 1)[-1]

        # Baseline: public profile, public project image, avatar, and share link all work
        assert client.get("/api/v1/public/profiles/alice_media").status_code == 200
        assert client.get(unsigned_proj_img_url).status_code == 200
        assert client.get(public_avatar_url).status_code == 200
        assert client.get(f"/api/v1/sharing/access/{share_token}").status_code == 200
        assert client.get(signed_doc_url).status_code == 200

        # 2. Hiding public_sections.projects blocks unauthenticated project image, owner signed URL still works
        vis_hide_projects = client.patch(
            "/api/v1/profile/me/visibility",
            headers=alice_headers,
            json={"public_sections": {"projects": False}},
        )
        assert vis_hide_projects.status_code == 200
        assert client.get(unsigned_proj_img_url).status_code == 404
        assert client.get(signed_proj_img_url).status_code == 200

        # 3. Disabling public_enabled blocks unauthenticated profile, avatar, and project image; signed URLs work
        vis_private = client.patch(
            "/api/v1/profile/me/visibility",
            headers=alice_headers,
            json={"public_enabled": False, "public_sections": {"projects": True}},
        )
        assert vis_private.status_code == 200
        signed_avatar_url = client.get("/api/v1/profile/me", headers=alice_headers).json()["avatar_url"]
        assert "token=" in signed_avatar_url
        assert client.get("/api/v1/public/profiles/alice_media").status_code == 404
        assert client.get(unsigned_proj_img_url).status_code == 404
        assert client.get(public_avatar_url).status_code == 404
        assert client.get(signed_proj_img_url).status_code == 200
        assert client.get(signed_avatar_url).status_code == 200

        # 4. Re-enable public_enabled, then deactivate account -> BOTH public AND signed URLs return 404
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

        assert client.get("/api/v1/public/profiles/alice_media").status_code == 404
        explore_slugs = [item["slug"] for item in client.get("/api/v1/public/profiles/explore").json()["items"]]
        assert "alice_media" not in explore_slugs
        assert client.get(public_avatar_url).status_code == 404
        assert client.get(signed_avatar_url).status_code == 404
        assert client.get(unsigned_proj_img_url).status_code == 404
        assert client.get(signed_proj_img_url).status_code == 404
        assert client.get(signed_doc_url).status_code == 404
        assert client.get(f"/api/v1/sharing/access/{share_token}").status_code == 404


@pytest.mark.db
def test_github_portfolio_oauth_pkce_browser_binding_and_inactive_user(
    db_engine: Engine,
    test_database_url: str,
    clean_sec_db: None,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GitHub portfolio OAuth must enforce PKCE S256, browser cookie binding, and User.is_active."""
    from urllib.parse import parse_qs, urlsplit

    from app.core.security import compute_pkce_s256_challenge
    from app.models.github import GitHubConnection
    from app.services import github_service

    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL=test_database_url,
        JWT_SECRET_KEY="sec-hardening-gh-jwt-secret-key-at-least-32-chars",
        JWT_ISSUER="folio360",
        JWT_AUDIENCE="folio360-api",
        JWT_ACCESS_TOKEN_EXPIRE_MINUTES=15,
        FRONTEND_BASE_URL="http://localhost:5173",
        BACKEND_BASE_URL="http://localhost:8000",
        CORS_ORIGINS=["http://localhost:5173"],
        OAUTH_PKCE_ENCRYPTION_KEY="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        GITHUB_PORTFOLIO_CLIENT_ID="test-portfolio-gh-client-id",
        GITHUB_PORTFOLIO_CLIENT_SECRET="test-portfolio-gh-client-secret",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
        STORAGE_BACKEND="local",
        DOCUMENT_LOCAL_STORAGE_DIR=str(tmp_path),
        MALWARE_SCANNER_BACKEND="mock",
    )
    app = create_app(settings=settings)
    alice = _create_user_with_profile(db_engine, email="alice.gh@example.com", slug="alice_gh")
    bob = _create_user_with_profile(db_engine, email="bob.gh@example.com", slug="bob_gh")
    alice_headers = _auth_headers(alice, settings)
    bob_headers = _auth_headers(bob, settings)

    captured_verifiers: list[str] = []

    def _fake_exchange(**kwargs: object) -> tuple[str, str]:
        captured_verifiers.append(str(kwargs["code_verifier"]))
        return ("gho_portfolio_token_123", "read:user repo")

    monkeypatch.setattr(github_service, "_exchange_github_code", _fake_exchange)
    monkeypatch.setattr(
        github_service,
        "_fetch_github_user",
        lambda **kwargs: ("99999", "alice-gh", "https://avatars.githubusercontent.com/u/99?v=4"),
    )

    with TestClient(app) as client:  # type: ignore[arg-type]
        # 1. Missing binding cookie must reject callback without calling token exchange
        connect_1 = client.post(
            "/api/v1/github/connect",
            headers=alice_headers,
            json={"client_type": "web", "redirect_uri": "http://localhost:5173/workspace/projects"},
        )
        assert connect_1.status_code == 200
        q1 = parse_qs(urlsplit(connect_1.json()["authorization_url"]).query)
        assert q1["code_challenge_method"] == ["S256"]
        assert len(q1["code_challenge"][0]) >= 43
        state_1 = q1["state"][0]

        client.cookies.clear()
        cb_no_cookie = client.get(
            f"/api/v1/github/callback?code=code1&state={state_1}",
            follow_redirects=False,
        )
        assert cb_no_cookie.status_code == 302
        assert "reason=invalid_session" in cb_no_cookie.headers["location"]
        assert captured_verifiers == []

        # 2. Cross-user binding cookie (Bob's cookie with Alice's state) must be rejected
        connect_alice = client.post(
            "/api/v1/github/connect",
            headers=alice_headers,
            json={"client_type": "web", "redirect_uri": "http://localhost:5173/workspace/projects"},
        )
        alice_state = parse_qs(urlsplit(connect_alice.json()["authorization_url"]).query)["state"][0]
        client.cookies.clear()
        connect_bob = client.post(
            "/api/v1/github/connect",
            headers=bob_headers,
            json={"client_type": "web", "redirect_uri": "http://localhost:5173/workspace/projects"},
        )
        assert connect_bob.status_code == 200
        cb_wrong_cookie = client.get(
            f"/api/v1/github/callback?code=code2&state={alice_state}",
            follow_redirects=False,
        )
        assert cb_wrong_cookie.status_code == 302
        assert "reason=invalid_session" in cb_wrong_cookie.headers["location"]
        assert captured_verifiers == []

        # 3. Inactive user cannot complete GitHub callback even with valid binding cookie
        client.cookies.clear()
        connect_inactive = client.post(
            "/api/v1/github/connect",
            headers=alice_headers,
            json={"client_type": "web", "redirect_uri": "http://localhost:5173/workspace/projects"},
        )
        inactive_state = parse_qs(urlsplit(connect_inactive.json()["authorization_url"]).query)["state"][0]
        with build_sessionmaker(db_engine)() as session:
            db_alice = session.get(User, alice.id)
            assert db_alice is not None
            db_alice.is_active = False
            session.commit()

        cb_inactive = client.get(
            f"/api/v1/github/callback?code=code3&state={inactive_state}",
            follow_redirects=False,
        )
        assert cb_inactive.status_code == 302
        assert "reason=account_inactive" in cb_inactive.headers["location"]
        assert captured_verifiers == []

        # 4. Active user with matching cookie succeeds and sends matching PKCE code_verifier
        with build_sessionmaker(db_engine)() as session:
            db_alice = session.get(User, alice.id)
            assert db_alice is not None
            db_alice.is_active = True
            session.commit()

        client.cookies.clear()
        connect_ok = client.post(
            "/api/v1/github/connect",
            headers=alice_headers,
            json={"client_type": "web", "redirect_uri": "http://localhost:5173/workspace/projects"},
        )
        q_ok = parse_qs(urlsplit(connect_ok.json()["authorization_url"]).query)
        cb_ok = client.get(
            f"/api/v1/github/callback?code=code_ok&state={q_ok['state'][0]}",
            follow_redirects=False,
        )
        assert cb_ok.status_code == 302
        assert cb_ok.headers["location"] == "http://localhost:5173/workspace/projects?github=connected"
        assert len(captured_verifiers) == 1
        assert compute_pkce_s256_challenge(captured_verifiers[0]) == q_ok["code_challenge"][0]

        with build_sessionmaker(db_engine)() as session:
            conn_row = session.execute(
                select(GitHubConnection).where(GitHubConnection.user_id == alice.id)
            ).scalar_one_or_none()
            assert conn_row is not None
            assert conn_row.username == "alice-gh"

        # 5. Replayed callback with same state must be rejected and clear cookie
        cb_replay = client.get(
            f"/api/v1/github/callback?code=code_ok&state={q_ok['state'][0]}",
            follow_redirects=False,
        )
        assert cb_replay.status_code == 302
        assert "reason=expired_state" in cb_replay.headers["location"]
        assert "max-age=0" in cb_replay.headers.get("set-cookie", "").lower()

        # 6. Provider error (access_denied) redirects safely and clears binding cookie
        connect_err = client.post(
            "/api/v1/github/connect",
            headers=alice_headers,
            json={"client_type": "web", "redirect_uri": "http://localhost:5173/workspace/projects"},
        )
        err_state = parse_qs(urlsplit(connect_err.json()["authorization_url"]).query)["state"][0]
        cb_err = client.get(
            f"/api/v1/github/callback?error=access_denied&state={err_state}",
            follow_redirects=False,
        )
        assert cb_err.status_code == 302
        assert "reason=access_denied" in cb_err.headers["location"]
        assert "max-age=0" in cb_err.headers.get("set-cookie", "").lower()


@pytest.mark.db
def test_adversarial_consecutive_refreshes_oauth_disconnect_and_incomplete_profile_media(
    db_engine: Engine,
    test_database_url: str,
    clean_sec_db: None,
    tmp_path: Path,
) -> None:
    """Verify consecutive refreshes keep auth_time, stale disconnect is blocked, and incomplete profile media is private."""
    from app.core.security import decode_access_token
    from app.models.oauth import OAuthAccount
    from app.models.refresh_session import RefreshSession

    settings, app = _build_test_app(test_database_url, storage_dir=str(tmp_path))
    session_factory = build_sessionmaker(db_engine)
    now = datetime.now(timezone.utc)
    stale_auth_dt = now - timedelta(minutes=12)
    stale_auth_ts = int(stale_auth_dt.timestamp())

    # OAuth-only user with TWO linked providers (google + github) and an INCOMPLETE profile
    user = User(
        id=uuid.uuid4(),
        email="multi.oauth@example.com",
        password_hash=None,
        is_active=True,
        is_email_verified=True,
        email_verified_at=stale_auth_dt,
        auth_version=0,
    )
    incomplete_profile = UserProfile(
        id=uuid.uuid4(),
        user_id=user.id,
        slug=None,
        full_name="Draft User",
        profile_completed=False,
    )
    raw_refresh = generate_opaque_token()
    refresh_row = RefreshSession(
        user_id=user.id,
        family_id=uuid.uuid4(),
        token_hash=hash_opaque_token(raw_refresh),
        client_type="web",
        created_at=stale_auth_dt,
        expires_at=now + timedelta(days=7),
        family_expires_at=now + timedelta(days=30),
    )
    with session_factory() as session:
        session.add(user)
        session.flush()
        session.add_all(
            [
                incomplete_profile,
                refresh_row,
                OAuthAccount(
                    user_id=user.id,
                    provider="google",
                    provider_user_id="g-123",
                    provider_email="multi.oauth@example.com",
                ),
                OAuthAccount(
                    user_id=user.id,
                    provider="github",
                    provider_user_id="gh-123",
                    provider_email="multi.oauth@example.com",
                ),
            ]
        )
        session.commit()

    png_bytes = _build_minimal_png()
    with TestClient(app) as client:  # type: ignore[arg-type]
        # 1. Three consecutive refreshes must all preserve the original stale auth_time
        current_refresh = raw_refresh
        access_token = ""
        for _ in range(3):
            client.cookies.clear()
            client.cookies.set(settings.REFRESH_COOKIE_NAME, current_refresh, path="/api/v1/auth")
            res = client.post(
                "/api/v1/auth/refresh",
                headers={"X-Client-Type": "web", "Origin": "http://localhost:5173"},
            )
            assert res.status_code == 200, res.text
            access_token = res.json()["access_token"]
            rotated = res.cookies.get(settings.REFRESH_COOKIE_NAME)
            assert rotated and rotated != current_refresh
            current_refresh = rotated
            _, _, claims = decode_access_token(access_token, settings=settings)
            assert claims["auth_time"] == stale_auth_ts

        stale_headers = {"Authorization": f"Bearer {access_token}"}

        # 2. Stale refreshed token CANNOT disconnect an OAuth provider even with 2 providers linked
        disc_res = client.delete("/api/v1/account/connections/google", headers=stale_headers)
        assert disc_res.status_code == 403
        assert disc_res.json()["error"]["details"]["code"] == "REAUTHENTICATION_REQUIRED"

        # 3. Incomplete profile (profile_completed=False) must NOT expose avatar or public project image without token
        av_res = client.post(
            "/api/v1/profile/me/avatar",
            headers=stale_headers,
            files={"file": ("avatar.png", png_bytes, "image/png")},
        )
        assert av_res.status_code == 200, av_res.text
        signed_av_url = av_res.json()["avatar_url"]
        unsigned_av_url = signed_av_url.split("?", 1)[0]
        assert "token=" in signed_av_url
        assert client.get(unsigned_av_url).status_code == 404
        assert client.get(signed_av_url).status_code == 200

        proj_res = client.post(
            "/api/v1/projects",
            headers=stale_headers,
            json={"title": "Draft Public Proj", "summary": "Should not leak image", "visibility": "public"},
        )
        assert proj_res.status_code == 201, proj_res.text
        img_res = client.post(
            f"/api/v1/projects/{proj_res.json()['id']}/images",
            headers=stale_headers,
            files={"file": ("cover.png", png_bytes, "image/png")},
        )
        assert img_res.status_code == 201, img_res.text
        signed_img_url = img_res.json()["url"]
        unsigned_img_url = signed_img_url.split("?", 1)[0]
        assert client.get(unsigned_img_url).status_code == 404
        assert client.get(signed_img_url).status_code == 200
