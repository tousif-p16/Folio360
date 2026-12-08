"""Real PostgreSQL integration tests for Phase 7B analytics exclusion, retention lifecycle, cross-user security, and recovery."""

from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
import hashlib
from pathlib import Path
from unittest.mock import patch
import uuid

from fastapi.testclient import TestClient
import pymupdf
import pytest
from sqlalchemy import Engine, select, text

from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError
from app.core.security import create_access_token, hash_password
from app.db.session import build_sessionmaker
from app.main import create_app
from app.models.account import SecurityAuditEvent
from app.models.document import Document
from app.models.document_replica import DocumentReplica
from app.models.storage_recovery import StorageRecoveryEvent
from app.models.user import User
from app.services import account_service, ai_sort_service, document_service
from app.services.replication_service import enqueue_tigris_replica, process_expired_document_purges
from app.services.storage_recovery_service import recover_document_from_tigris
from app.services.storage_service import LocalFilesystemStorage, StorageObjectMetadata

pytestmark = pytest.mark.db


class _InMemS3:
    """In-memory dual-cloud backend test double backed by real PostgreSQL state."""

    def __init__(self, *, provider_name: str) -> None:
        self.backend_name = "s3"
        self.provider_name = provider_name
        self.objects: dict[str, bytes] = {}

    def put_object(self, *, storage_key: str, data: bytes, content_type: str) -> None:
        del content_type
        self.objects[storage_key] = bytes(data)

    def put_stream(self, *, storage_key: str, chunks: Iterator[bytes], content_type: str) -> None:
        self.put_object(storage_key=storage_key, data=b"".join(chunks), content_type=content_type)

    def read_bytes(self, *, storage_key: str) -> bytes:
        if storage_key not in self.objects:
            raise ResourceNotFoundError(message="missing", error_code="DOCUMENT_NOT_FOUND")
        return self.objects[storage_key]

    def iter_chunks(self, *, storage_key: str, chunk_size: int = 65536) -> Iterator[bytes]:
        data = self.read_bytes(storage_key=storage_key)
        for idx in range(0, len(data), chunk_size):
            yield data[idx : idx + chunk_size]

    def head_object(self, *, storage_key: str) -> StorageObjectMetadata:
        if storage_key not in self.objects:
            return StorageObjectMetadata(exists=False)
        return StorageObjectMetadata(exists=True, size_bytes=len(self.objects[storage_key]), etag='"etag"')

    def promote_object(self, *, source_key: str, destination_key: str, content_type: str) -> None:
        self.put_object(storage_key=destination_key, data=self.read_bytes(storage_key=source_key), content_type=content_type)
        self.delete_object(storage_key=source_key)

    def delete_object(self, *, storage_key: str) -> None:
        self.objects.pop(storage_key, None)

    def generate_signed_url(self, **kwargs):  # type: ignore[no-untyped-def]
        return f"https://{self.provider_name}.example.test/{kwargs['storage_key']}", datetime.now(timezone.utc) + timedelta(minutes=5)


def _make_pdf(text_content: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text_content)
    return doc.tobytes()


@pytest.fixture
def clean_phase7_db(db_engine: Engine):
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM storage_recovery_events"))
        conn.execute(text("DELETE FROM ai_sort_job_items"))
        conn.execute(text("DELETE FROM ai_sort_jobs"))
        conn.execute(text("DELETE FROM document_analyses"))
        conn.execute(text("DELETE FROM document_replicas"))
        conn.execute(text("DELETE FROM documents"))
        conn.execute(text("DELETE FROM security_audit_events"))
        conn.execute(text("DELETE FROM users"))
    yield
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM storage_recovery_events"))
        conn.execute(text("DELETE FROM ai_sort_job_items"))
        conn.execute(text("DELETE FROM ai_sort_jobs"))
        conn.execute(text("DELETE FROM document_analyses"))
        conn.execute(text("DELETE FROM document_replicas"))
        conn.execute(text("DELETE FROM documents"))
        conn.execute(text("DELETE FROM security_audit_events"))
        conn.execute(text("DELETE FROM users"))


def _settings(test_database_url: str, storage_dir: Path) -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL=test_database_url,
        JWT_SECRET_KEY="phase7-db-jwt-secret-key-at-least-32-chars",
        JWT_ISSUER="folio360",
        JWT_AUDIENCE="folio360-api",
        FRONTEND_BASE_URL="http://localhost:5173",
        BACKEND_BASE_URL="http://localhost:8000",
        CORS_ORIGINS=["http://localhost:5173"],
        OAUTH_PKCE_ENCRYPTION_KEY="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
        STORAGE_BACKEND="local",
        DOCUMENT_LOCAL_STORAGE_DIR=str(storage_dir),
        MALWARE_SCANNER_BACKEND="mock",
        AI_ANALYZER_PROVIDER="mock",
        AI_SORT_PROVIDER="mock",
        DOCUMENT_DELETE_RETENTION_DAYS=30,
    )


def _create_user(db_engine: Engine, *, email: str) -> User:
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
    with session_factory() as db:
        db.add(user)
        db.commit()
        db.refresh(user)
    return user


def _headers(user: User, settings: Settings) -> dict[str, str]:
    tok, _ = create_access_token(user_id=user.id, auth_version=user.auth_version, settings=settings)
    return {"Authorization": f"Bearer {tok}"}


def test_phase7_db_dashboard_excludes_soft_deleted_documents(
    test_database_url: str,
    db_engine: Engine,
    clean_phase7_db: None,
    tmp_path: Path,
) -> None:
    """Soft-deleted docs awaiting purge are excluded from dashboard counts, pending_reviews, and activity."""
    settings = _settings(test_database_url, tmp_path / "vault")
    app = create_app(settings=settings)
    user = _create_user(db_engine, email="dash-softdel@folio360.test")
    headers = _headers(user, settings)

    pdf_a = _make_pdf("Active University Marksheet")
    pdf_b = _make_pdf("Soft Deleted Certificate")

    with TestClient(app) as client:  # type: ignore[arg-type]
        up_a = client.post(
            "/api/v1/documents",
            headers=headers,
            files={"file": ("active_marksheet.pdf", pdf_a, "application/pdf")},
        )
        assert up_a.status_code == 201
        doc_a_id = up_a.json()["document"]["id"]

        up_b = client.post(
            "/api/v1/documents",
            headers=headers,
            files={"file": ("deleted_cert.pdf", pdf_b, "application/pdf")},
        )
        assert up_b.status_code == 201
        doc_b_id = up_b.json()["document"]["id"]

        # Soft-delete doc B -> must immediately disappear from dashboard
        del_b = client.delete(f"/api/v1/documents/{doc_b_id}", headers=headers)
        assert del_b.status_code == 204

        dash = client.get("/api/v1/analytics/dashboard", headers=headers)
        assert dash.status_code == 200
        body = dash.json()
        assert body["counts"]["documents"] == 1
        assert body["counts"]["pending_reviews"] == 0
        activity_ids = [ev["entity_id"] for ev in body["recent_activity"] if ev["entity_type"] == "document"]
        assert activity_ids == [doc_a_id]

        # Soft-delete final doc A -> documents count drops to 0 and completeness drops accordingly
        assert client.delete(f"/api/v1/documents/{doc_a_id}", headers=headers).status_code == 204
        dash2 = client.get("/api/v1/analytics/dashboard", headers=headers)
        assert dash2.status_code == 200
        assert dash2.json()["counts"]["documents"] == 0
        assert dash2.json()["completeness"]["percent"] == 0


def test_phase7_db_account_deletion_retention_and_safe_final_user_cleanup(
    test_database_url: str,
    db_engine: Engine,
    clean_phase7_db: None,
    tmp_path: Path,
) -> None:
    """Deleted account stays inactive through retention and is purged cleanly only after last doc; suspended users stay intact."""
    settings = _settings(test_database_url, tmp_path / "ret")
    session_factory = build_sessionmaker(db_engine)
    b2 = _InMemS3(provider_name="b2")
    tigris = _InMemS3(provider_name="tigris")

    deleted_user = _create_user(db_engine, email="del-lifecycle@folio360.test")
    suspended_user = _create_user(db_engine, email="suspended-keep@folio360.test")

    payload = _make_pdf("Retention Lifecycle Document")
    sha = hashlib.sha256(payload).hexdigest()

    with session_factory() as db:
        d1 = Document(
            id=uuid.uuid4(),
            user_id=deleted_user.id,
            title="Doc 1",
            original_filename="d1.pdf",
            category="marksheet",
            mime_type="application/pdf",
            size_bytes=len(payload),
            page_count=1,
            sha256=sha,
            storage_backend="s3",
            storage_key=f"trusted/{deleted_user.id}/{uuid.uuid4()}",
            storage_state="trusted",
            primary_provider="b2",
            primary_bucket="b2-bkt",
            processing_status="ready",
            is_deleted=False,
        )
        d2 = Document(
            id=uuid.uuid4(),
            user_id=deleted_user.id,
            title="Doc 2",
            original_filename="d2.pdf",
            category="certificate",
            mime_type="application/pdf",
            size_bytes=len(payload),
            page_count=1,
            sha256=sha,
            storage_backend="s3",
            storage_key=f"trusted/{deleted_user.id}/{uuid.uuid4()}",
            storage_state="trusted",
            primary_provider="b2",
            primary_bucket="b2-bkt",
            processing_status="ready",
            is_deleted=False,
        )
        d_susp = Document(
            id=uuid.uuid4(),
            user_id=suspended_user.id,
            title="Suspended User Expired Doc",
            original_filename="s.pdf",
            category="other",
            mime_type="application/pdf",
            size_bytes=len(payload),
            page_count=1,
            sha256=sha,
            storage_backend="s3",
            storage_key=f"trusted/{suspended_user.id}/{uuid.uuid4()}",
            storage_state="pending_delete",
            primary_provider="b2",
            primary_bucket="b2-bkt",
            processing_status="ready",
            is_deleted=True,
            deleted_at=datetime.now(timezone.utc) - timedelta(days=31),
            purge_after=datetime.now(timezone.utc) - timedelta(minutes=5),
        )
        db.add_all([d1, d2, d_susp])
        db.flush()
        for doc in (d1, d2):
            b2.objects[doc.storage_key] = payload
            tigris.objects[doc.storage_key] = payload
            db.add(
                DocumentReplica(
                    document_id=doc.id,
                    provider="tigris",
                    bucket="tigris-bkt",
                    storage_key=doc.storage_key,
                    status="completed",
                    sha256=sha,
                    byte_length=len(payload),
                )
            )
        b2.objects[d_susp.storage_key] = payload
        # Record a recovery audit event to prove snapshot survives later User deletion
        db.add(
            StorageRecoveryEvent(
                document_id=d1.id,
                document_id_snapshot=d1.id,
                storage_key_snapshot=d1.storage_key,
                source_provider="tigris",
                destination_provider="b2",
                original_checksum=sha,
                restored_checksum=sha,
                recovery_status="completed",
                initiated_by="ops@folio360.com",
            )
        )
        db.commit()
        d1_id, d2_id, d_susp_id = d1.id, d2.id, d_susp.id

    # Suspend user B cleanly (NO account_deletion_scheduled event)
    with session_factory() as db:
        u_susp = db.execute(select(User).where(User.id == suspended_user.id)).scalar_one()
        u_susp.is_active = False
        db.commit()

    # Account deletion on user A with 2 docs -> sets inactive + account_deletion_scheduled + pending_delete
    with session_factory() as db:
        account_service.delete_user_account(
            db,
            user_id=deleted_user.id,
            current_password="StrongPassword!2026",
            settings=settings,
        )

    # Verify marker + immediate doc visibility blocked + objects still preserved
    with session_factory() as db:
        marker = db.execute(
            select(SecurityAuditEvent).where(
                SecurityAuditEvent.user_id == deleted_user.id,
                SecurityAuditEvent.action == "account_deletion_scheduled",
            )
        ).scalar_one_or_none()
        assert marker is not None

        # Expire only d1; d2 remains in grace period -> deleted_user MUST stay alive
        row_d1 = db.execute(select(Document).where(Document.id == d1_id)).scalar_one()
        row_d1.deleted_at = datetime.now(timezone.utc) - timedelta(days=31)
        row_d1.purge_after = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()

        purged_step1 = process_expired_document_purges(
            db, settings=settings, limit=10, primary_storage=b2, replica_storage=tigris
        )
        assert purged_step1 == 2  # d1 and d_susp purged
        assert db.execute(select(User).where(User.id == deleted_user.id)).scalar_one_or_none() is not None
        assert db.execute(select(User).where(User.id == suspended_user.id)).scalar_one_or_none() is not None
        assert db.execute(select(Document).where(Document.id == d_susp_id)).scalar_one_or_none() is None

        # Now expire final doc d2 -> both objects deleted AND deleted_user purged cleanly; StorageRecoveryEvent snapshot kept!
        row_d2 = db.execute(select(Document).where(Document.id == d2_id)).scalar_one()
        row_d2.deleted_at = datetime.now(timezone.utc) - timedelta(days=31)
        row_d2.purge_after = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()

        purged_step2 = process_expired_document_purges(
            db, settings=settings, limit=10, primary_storage=b2, replica_storage=tigris
        )
        assert purged_step2 == 1
        assert db.execute(select(User).where(User.id == deleted_user.id)).scalar_one_or_none() is None
        assert db.execute(select(User).where(User.id == suspended_user.id)).scalar_one_or_none() is not None

        audit_snap = db.execute(
            select(StorageRecoveryEvent).where(StorageRecoveryEvent.document_id_snapshot == d1_id)
        ).scalar_one()
        assert audit_snap.document_id is None
        assert audit_snap.recovery_status == "completed"


def test_phase7_db_cross_user_ai_sort_isolation_and_recovery_force_guard(
    test_database_url: str,
    db_engine: Engine,
    clean_phase7_db: None,
    tmp_path: Path,
) -> None:
    """Cross-user AI Sort jobs/results/confirm return 404, and Tigris recovery enforces healthy refusal vs --force."""
    settings = _settings(test_database_url, tmp_path / "sec")
    app = create_app(settings=settings)
    alice = _create_user(db_engine, email="alice-p7@folio360.test")
    bob = _create_user(db_engine, email="bob-p7@folio360.test")
    alice_headers = _headers(alice, settings)
    bob_headers = _headers(bob, settings)

    payload = _make_pdf("Alice Official University Transcript")
    with TestClient(app) as client:  # type: ignore[arg-type]
        up = client.post(
            "/api/v1/documents",
            headers=alice_headers,
            files={"file": ("alice_transcript.pdf", payload, "application/pdf")},
        )
        assert up.status_code == 201
        doc_id = uuid.UUID(up.json()["document"]["id"])

        created = client.post(
            "/api/v1/ai-sort/jobs",
            headers=alice_headers,
            json={"document_ids": [str(doc_id)]},
        )
        assert created.status_code == 201
        job_id = created.json()["id"]

        # Bob cannot read Alice's job, result, or confirm her document
        assert client.get(f"/api/v1/ai-sort/jobs/{job_id}", headers=bob_headers).status_code == 404
        assert client.get(f"/api/v1/ai-sort/documents/{doc_id}", headers=bob_headers).status_code == 404
        assert (
            client.post(
                "/api/v1/ai-sort/confirm",
                headers=bob_headers,
                json={"confirmations": [{"document_id": str(doc_id), "category": "marksheet"}]},
            ).status_code
            == 404
        )

    # Real DB Tigris recovery: healthy B2 refused unless force=True
    session_factory = build_sessionmaker(db_engine)
    b2 = _InMemS3(provider_name="b2")
    tigris = _InMemS3(provider_name="tigris")
    with session_factory() as db:
        doc = db.execute(select(Document).where(Document.id == doc_id)).scalar_one()
        b2.objects[doc.storage_key] = payload
        tigris.objects[doc.storage_key] = payload
        settings.TIGRIS_BUCKET_NAME = "tigris-bkt"
        settings.TIGRIS_ACCESS_KEY_ID = "t-key"
        settings.TIGRIS_SECRET_ACCESS_KEY = "t-sec"
        enqueue_tigris_replica(db, doc=doc, settings=settings)
        rep = db.execute(select(DocumentReplica).where(DocumentReplica.document_id == doc_id)).scalar_one()
        rep.status = "completed"
        rep.sha256 = doc.sha256
        rep.byte_length = doc.size_bytes
        db.commit()

        with pytest.raises(AppException) as exc_healthy:
            recover_document_from_tigris(
                db,
                document_id=doc_id,
                initiated_by="ops@folio360.com",
                settings=settings,
                primary_storage=b2,
                replica_storage=tigris,
            )
        assert exc_healthy.value.error_code == "PRIMARY_OBJECT_HEALTHY"

        # Missing B2 object recovers cleanly and preserves owner
        b2.objects.pop(doc.storage_key)
        ev = recover_document_from_tigris(
            db,
            document_id=doc_id,
            initiated_by="ops@folio360.com",
            settings=settings,
            primary_storage=b2,
            replica_storage=tigris,
        )
        assert ev.recovery_status == "completed"
        assert b2.objects[doc.storage_key] == payload
        assert doc.user_id == alice.id

        # Force overwrite while B2 is healthy also succeeds when explicitly authorized
        ev_force = recover_document_from_tigris(
            db,
            document_id=doc_id,
            initiated_by="ops@folio360.com",
            settings=settings,
            force=True,
            primary_storage=b2,
            replica_storage=tigris,
        )
        assert ev_force.recovery_status == "completed"
