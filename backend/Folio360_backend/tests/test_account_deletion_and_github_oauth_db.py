"""End-to-end DB tests for permanent account deletion, durable B2/Tigris purge, and fresh GitHub OAuth."""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
import uuid
from unittest.mock import patch

import pytest
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.exceptions import ResourceNotFoundError
from app.core.security import hash_password
from app.db.session import build_sessionmaker
from app.models.document import Document
from app.models.document_replica import DocumentReplica
from app.models.oauth import OAuthAccount
from app.models.profile import UserProfile
from app.models.project import Project, ProjectImage
from app.models.refresh_session import RefreshSession
from app.models.storage_purge import StoragePurgeJob
from app.models.user import User
from app.services import account_service, oauth_service, profile_service, replication_service
from app.services.storage_recovery_service import recover_document_from_tigris
from app.worker import run_storage_worker_cycle


class _InMemoryCloudStorage:
    """Minimal StorageBackend test double for B2/Tigris purge & replication verification."""

    def __init__(self, *, fail_delete: bool = False) -> None:
        self.objects: dict[str, bytes] = {}
        self.fail_delete = fail_delete
        self.delete_calls: list[str] = []

    def put_bytes(self, *, storage_key: str, data: bytes, content_type: str | None = None) -> None:
        del content_type
        self.objects[storage_key] = data

    def read_bytes(self, *, storage_key: str) -> bytes:
        return self.objects[storage_key]

    def head_object(self, *, storage_key: str) -> SimpleNamespace:
        data = self.objects.get(storage_key)
        return SimpleNamespace(exists=data is not None, size_bytes=len(data) if data is not None else None)

    def delete_object(self, *, storage_key: str) -> None:
        self.delete_calls.append(storage_key)
        if self.fail_delete:
            raise RuntimeError("Simulated cloud delete outage")
        self.objects.pop(storage_key, None)


def _test_settings(tmp_path: Path) -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        JWT_SECRET_KEY="T" * 64,
        OAUTH_PKCE_ENCRYPTION_KEY=base64.urlsafe_b64encode(b"k" * 32).decode("ascii"),
        GITHUB_CLIENT_ID="gh-client-id",
        GITHUB_CLIENT_SECRET="gh-client-secret",
        OAUTH_ALLOWED_WEB_REDIRECT_URIS=["http://localhost:5173/auth/oauth/callback"],
        STORAGE_BACKEND="s3",
        B2_ENDPOINT_URL="https://s3.us-east-005.backblazeb2.com",
        B2_BUCKET_NAME="b2-test-bucket",
        B2_REGION="us-east-005",
        B2_ACCESS_KEY_ID="b2-key",
        B2_SECRET_ACCESS_KEY="b2-secret",
        TIGRIS_ENDPOINT_URL="https://t3.storage.dev",
        TIGRIS_BUCKET_NAME="tigris-test-bucket",
        TIGRIS_REGION="auto",
        TIGRIS_ACCESS_KEY_ID="tigris-key",
        TIGRIS_SECRET_ACCESS_KEY="tigris-secret",
        DOCUMENT_LOCAL_STORAGE_DIR=str(tmp_path),
    )


def _clean_tables(db: Session) -> None:
    db.query(StoragePurgeJob).delete()
    db.query(DocumentReplica).delete()
    db.query(Document).delete()
    db.query(ProjectImage).delete()
    db.query(Project).delete()
    db.query(OAuthAccount).delete()
    db.query(RefreshSession).delete()
    db.query(UserProfile).delete()
    db.query(User).delete()
    db.commit()


@pytest.mark.db
def test_permanent_account_deletion_cascades_and_allows_fresh_github_oauth(
    db_engine: Engine,
    tmp_path: Path,
) -> None:
    settings = _test_settings(tmp_path)
    session_factory = build_sessionmaker(db_engine)
    b2 = _InMemoryCloudStorage()
    tigris = _InMemoryCloudStorage()

    with session_factory() as db:
        _clean_tables(db)

        user_a = User(
            id=uuid.uuid4(),
            email="gh.user@example.com",
            password_hash=None,
            is_active=True,
            is_email_verified=True,
            email_verified_at=datetime.now(timezone.utc),
            auth_version=0,
        )
        user_b = User(
            id=uuid.uuid4(),
            email="other.user@example.com",
            password_hash=hash_password("StrongPassword!2026"),
            is_active=True,
            is_email_verified=True,
            email_verified_at=datetime.now(timezone.utc),
            auth_version=0,
        )
        db.add_all([user_a, user_b])
        db.flush()

        db.add(
            OAuthAccount(
                user_id=user_a.id,
                provider="github",
                provider_user_id="gh-sub-12345",
                provider_email="gh.user@example.com",
                provider_email_verified=True,
            )
        )
        avatar_key = f"avatars/{user_a.id}/{uuid.uuid4()}"
        proj_img_key = f"project-images/{user_a.id}/{uuid.uuid4()}"
        doc_key_1 = f"trusted/{user_a.id}/{uuid.uuid4()}"
        doc_key_2 = f"trusted/{user_a.id}/{uuid.uuid4()}"
        user_b_doc_key = f"trusted/{user_b.id}/{uuid.uuid4()}"

        db.add(
            UserProfile(
                user_id=user_a.id,
                slug="gh_user_old",
                full_name="Old User",
                avatar_storage_key=avatar_key,
                profile_completed=False,
            )
        )
        proj = Project(user_id=user_a.id, title="Old Project", summary="Old project summary")
        db.add(proj)
        db.flush()
        db.add(
            ProjectImage(
                project_id=proj.id,
                user_id=user_a.id,
                storage_backend="s3",
                storage_key=proj_img_key,
                mime_type="image/png",
                size_bytes=4,
            )
        )
        doc1 = Document(
            id=uuid.uuid4(),
            user_id=user_a.id,
            title="Doc 1",
            original_filename="d1.pdf",
            category="marksheet",
            mime_type="application/pdf",
            size_bytes=4,
            sha256="a" * 64,
            storage_backend="s3",
            primary_provider="b2",
            primary_bucket="b2-test-bucket",
            storage_key=doc_key_1,
            processing_status="ready",
            storage_state="trusted",
        )
        doc2 = Document(
            id=uuid.uuid4(),
            user_id=user_a.id,
            title="Doc 2",
            original_filename="d2.pdf",
            category="certificate",
            mime_type="application/pdf",
            size_bytes=4,
            sha256="b" * 64,
            storage_backend="s3",
            primary_provider="b2",
            primary_bucket="b2-test-bucket",
            storage_key=doc_key_2,
            processing_status="ready",
            storage_state="trusted",
        )
        doc_b = Document(
            id=uuid.uuid4(),
            user_id=user_b.id,
            title="User B Doc",
            original_filename="b.pdf",
            category="other",
            mime_type="application/pdf",
            size_bytes=4,
            sha256="c" * 64,
            storage_backend="s3",
            primary_provider="b2",
            primary_bucket="b2-test-bucket",
            storage_key=user_b_doc_key,
            processing_status="ready",
            storage_state="trusted",
        )
        db.add_all([doc1, doc2, doc_b])
        db.flush()

        db.add(
            DocumentReplica(
                document_id=doc1.id,
                provider="tigris",
                bucket="tigris-test-bucket",
                storage_key=doc_key_1,
                status="completed",
            )
        )
        db.add(
            RefreshSession(
                user_id=user_a.id,
                family_id=uuid.uuid4(),
                token_hash="f" * 64,
                client_type="web",
                expires_at=datetime.now(timezone.utc) + timedelta(days=7),
                family_expires_at=datetime.now(timezone.utc) + timedelta(days=30),
            )
        )
        db.commit()

        for k in (avatar_key, proj_img_key, doc_key_1, doc_key_2, user_b_doc_key):
            b2.objects[k] = b"data"
        tigris.objects[doc_key_1] = b"data"
        tigris.objects[doc_key_2] = b"data"
        tigris.objects[user_b_doc_key] = b"data"

        old_user_a_id = user_a.id
        now_ts = int(datetime.now(timezone.utc).timestamp())

        with (
            patch("app.services.replication_service.build_b2_storage", return_value=b2),
            patch("app.services.replication_service.build_tigris_storage", return_value=tigris),
        ):
            account_service.delete_user_account(
                db,
                user_id=old_user_a_id,
                expected_auth_version=0,
                auth_time=now_ts,
                current_password=None,
                settings=settings,
            )

        # User A & all dependent rows are permanently gone; User B untouched
        assert db.execute(select(User).where(User.id == old_user_a_id)).scalar_one_or_none() is None
        assert db.execute(select(OAuthAccount).where(OAuthAccount.provider_user_id == "gh-sub-12345")).scalar_one_or_none() is None
        assert db.execute(select(UserProfile).where(UserProfile.user_id == old_user_a_id)).scalar_one_or_none() is None
        assert db.execute(select(Document).where(Document.user_id == old_user_a_id)).scalars().all() == []
        assert db.execute(select(RefreshSession).where(RefreshSession.user_id == old_user_a_id)).scalars().all() == []
        assert db.execute(select(User).where(User.id == user_b.id)).scalar_one_or_none() is not None
        assert db.execute(select(Document).where(Document.id == doc_b.id)).scalar_one_or_none() is not None

        # User A objects removed from B2 & Tigris; User B objects untouched
        for k in (avatar_key, proj_img_key, doc_key_1, doc_key_2):
            assert k not in b2.objects
            assert k not in tigris.objects
        assert user_b_doc_key in b2.objects
        assert user_b_doc_key in tigris.objects

        # Recovery must refuse permanently deleted document
        with pytest.raises(ResourceNotFoundError):
            recover_document_from_tigris(
                db,
                document_id=doc1.id,
                initiated_by="admin@example.com",
                settings=settings,
                allow_deleted=True,
                primary_storage=b2,
                replica_storage=tigris,
            )

        # Subsequent GitHub OAuth login with same provider_user_id creates a brand-new user
        start_res = oauth_service.start_oauth_flow(
            db,
            provider="github",
            client_type="web",
            redirect_uri="http://localhost:5173/auth/oauth/callback",
            exchange_code_challenge="a" * 43,
            settings=settings,
        )
        raw_state = parse_qs(urlsplit(start_res.authorization_url).query)["state"][0]
        raw_binding = start_res.binding_cookie_value

        with (
            patch("app.services.oauth_service.exchange_github_authorization_code", return_value="gh-tok"),
            patch(
                "app.services.oauth_service.fetch_github_user",
                return_value=SimpleNamespace(provider_user_id="gh-sub-12345"),
            ),
            patch("app.services.oauth_service.fetch_github_verified_email", return_value="gh.user@example.com"),
        ):
            cb_res = oauth_service.handle_oauth_callback(
                db,
                provider="github",
                state_values=[raw_state],
                code_values=["gh-code-1"],
                error_values=[],
                binding_cookie=raw_binding,
                settings=settings,
            )

        assert "code=" in cb_res.redirect_url
        assert "error=" not in cb_res.redirect_url
        new_oauth = db.execute(
            select(OAuthAccount).where(OAuthAccount.provider_user_id == "gh-sub-12345")
        ).scalar_one()
        assert new_oauth.user_id != old_user_a_id
        new_user = db.execute(select(User).where(User.id == new_oauth.user_id)).scalar_one()
        assert new_user.is_active is True
        assert profile_service.is_profile_completed(db, user_id=new_user.id) is False


@pytest.mark.db
def test_partial_storage_failure_retries_via_worker_and_blocks_resurrection(
    db_engine: Engine,
    tmp_path: Path,
) -> None:
    settings = _test_settings(tmp_path)
    session_factory = build_sessionmaker(db_engine)
    b2 = _InMemoryCloudStorage()
    tigris_failing = _InMemoryCloudStorage(fail_delete=True)
    tigris_ok = _InMemoryCloudStorage(fail_delete=False)

    with session_factory() as db:
        _clean_tables(db)
        user = User(
            id=uuid.uuid4(),
            email="retry.user@example.com",
            password_hash=hash_password("StrongPassword!2026"),
            is_active=True,
            is_email_verified=True,
            email_verified_at=datetime.now(timezone.utc),
        )
        db.add(user)
        db.flush()

        doc_key = f"trusted/{user.id}/{uuid.uuid4()}"
        doc = Document(
            id=uuid.uuid4(),
            user_id=user.id,
            title="Retry Doc",
            original_filename="r.pdf",
            category="other",
            mime_type="application/pdf",
            size_bytes=4,
            sha256="d" * 64,
            storage_backend="s3",
            primary_provider="b2",
            primary_bucket="b2-test-bucket",
            storage_key=doc_key,
            processing_status="ready",
            storage_state="trusted",
        )
        db.add(doc)
        db.commit()

        b2.objects[doc_key] = b"data"
        tigris_failing.objects[doc_key] = b"data"
        tigris_ok.objects[doc_key] = b"data"

        with (
            patch("app.services.replication_service.build_b2_storage", return_value=b2),
            patch("app.services.replication_service.build_tigris_storage", return_value=tigris_failing),
        ):
            account_service.delete_user_account(
                db,
                user_id=user.id,
                expected_auth_version=0,
                auth_time=None,
                current_password="StrongPassword!2026",
                settings=settings,
            )

        # User is deleted, B2 succeeded, Tigris purge job is durably retrying
        assert db.execute(select(User).where(User.id == user.id)).scalar_one_or_none() is None
        assert doc_key not in b2.objects
        tigris_job = db.execute(
            select(StoragePurgeJob).where(
                StoragePurgeJob.provider == "tigris",
                StoragePurgeJob.storage_key == doc_key,
            )
        ).scalar_one()
        assert tigris_job.status == "retrying"
        assert tigris_job.attempt_count == 1
        tigris_job.next_retry_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()

        # Worker retries and completes when Tigris recovers
        with patch("app.services.replication_service.build_tigris_storage", return_value=tigris_ok):
            stats = run_storage_worker_cycle(db, settings=settings)
        assert stats["storage_purged"] == 1
        db.refresh(tigris_job)
        assert tigris_job.status == "completed"
        assert doc_key not in tigris_ok.objects

        # Owner-scope guard: job with mismatched owner_user_id must fail without deleting
        other_id = uuid.uuid4()
        bad_job = StoragePurgeJob(
            provider="b2",
            bucket="b2-test-bucket",
            storage_key=f"trusted/{other_id}/{uuid.uuid4()}",
            owner_user_id=user.id,
            object_kind="document",
            status="pending",
        )
        db.add(bad_job)
        db.flush()
        assert replication_service.execute_storage_purge_job(bad_job, settings=settings, primary_storage=b2) is False
        assert bad_job.status == "failed"
        assert bad_job.last_error == "owner_scope_mismatch"

        # Different buckets with same (provider, storage_key) must not collide
        same_key = f"trusted/{user.id}/{uuid.uuid4()}"
        j1 = replication_service.enqueue_storage_purge_job(
            db,
            provider="b2",
            bucket="bucket-a",
            storage_key=same_key,
            owner_user_id=user.id,
        )
        j2 = replication_service.enqueue_storage_purge_job(
            db,
            provider="b2",
            bucket="bucket-b",
            storage_key=same_key,
            owner_user_id=user.id,
        )
        db.commit()
        assert j1.id != j2.id

        # Requeue failed jobs recovers exhausted jobs safely
        assert replication_service.requeue_failed_storage_purge_jobs(db, owner_user_id=user.id) == 1
        db.refresh(bad_job)
        assert bad_job.status == "retrying"
        assert bad_job.attempt_count == 0
