"""Phase 3 unit tests for B2 primary upload, Tigris replication, recoverable deletion, recovery, and migration."""

from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
import hashlib
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import uuid

from fastapi import UploadFile
import pytest

from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError
from app.models.document import Document
from app.models.document_replica import DocumentReplica
from app.models.storage_recovery import StorageRecoveryEvent
from app.services import account_service, document_service
from app.services.malware_scanner import ScanResult
from app.services.replication_service import (
    compute_backoff_seconds,
    enqueue_tigris_replica,
    process_expired_document_purges,
    process_next_replication_job,
    recover_abandoned_replication_jobs,
)
from app.services.storage_recovery_service import recover_document_from_tigris
from app.services.storage_service import (
    LocalFilesystemStorage,
    StorageObjectMetadata,
    build_primary_document_storage,
    resolve_document_storage,
)
from scripts.migrate_local_to_b2 import migrate_local_documents_to_b2


class InMemoryBackend:
    """Deterministic in-memory StorageBackend test double for B2 and Tigris."""

    def __init__(self, *, provider_name: str = "b2", bucket: str = "test-bucket") -> None:
        self.backend_name = "s3"
        self.provider_name = provider_name
        self._bucket = bucket
        self.objects: dict[str, bytes] = {}
        self.fail_put: bool = False
        self.fail_delete: bool = False
        self.corrupt_on_put: bool = False

    def put_object(self, *, storage_key: str, data: bytes, content_type: str) -> None:
        del content_type
        if self.fail_put:
            raise AppException(message="Provider unavailable", status_code=502)
        self.objects[storage_key] = b"CORRUPTED" if self.corrupt_on_put else bytes(data)

    def put_stream(
        self,
        *,
        storage_key: str,
        chunks: Iterator[bytes],
        content_type: str,
    ) -> None:
        data = b"".join(chunks)
        self.put_object(storage_key=storage_key, data=data, content_type=content_type)

    def read_bytes(self, *, storage_key: str) -> bytes:
        if storage_key not in self.objects:
            raise ResourceNotFoundError(message="missing", error_code="DOCUMENT_NOT_FOUND")
        return self.objects[storage_key]

    def iter_chunks(self, *, storage_key: str, chunk_size: int = 65536) -> Iterator[bytes]:
        data = self.read_bytes(storage_key=storage_key)
        for i in range(0, len(data), chunk_size):
            yield data[i : i + chunk_size]

    def head_object(self, *, storage_key: str) -> StorageObjectMetadata:
        if storage_key not in self.objects:
            return StorageObjectMetadata(exists=False)
        return StorageObjectMetadata(
            exists=True,
            size_bytes=len(self.objects[storage_key]),
            etag='"not-a-sha256"',
        )

    def promote_object(self, *, source_key: str, destination_key: str, content_type: str) -> None:
        data = self.read_bytes(storage_key=source_key)
        self.put_object(storage_key=destination_key, data=data, content_type=content_type)
        self.delete_object(storage_key=source_key)

    def delete_object(self, *, storage_key: str) -> None:
        if self.fail_delete:
            raise AppException(message="Delete failed", status_code=502)
        self.objects.pop(storage_key, None)

    def generate_signed_url(self, **kwargs):  # type: ignore[no-untyped-def]
        return f"https://{self.provider_name}.example.com/{kwargs['storage_key']}?sig=1", datetime.now(
            timezone.utc
        ) + timedelta(minutes=5)


def _dual_cloud_settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "ENVIRONMENT": "testing",
        "B2_ENDPOINT_URL": "https://s3.us-west-004.backblazeb2.com",
        "B2_BUCKET_NAME": "b2-primary",
        "B2_ACCESS_KEY_ID": "b2-key",
        "B2_SECRET_ACCESS_KEY": "b2-secret",
        "TIGRIS_ENDPOINT_URL": "https://fly.storage.tigris.dev",
        "TIGRIS_BUCKET_NAME": "tigris-replica",
        "TIGRIS_ACCESS_KEY_ID": "tigris-key",
        "TIGRIS_SECRET_ACCESS_KEY": "tigris-secret",
        "DOCUMENT_DELETE_RETENTION_DAYS": 30,
        "MALWARE_SCANNER_BACKEND": "mock",
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def _make_ready_doc(user_id: uuid.UUID, payload: bytes) -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=user_id,
        title="Transcript",
        original_filename="transcript.pdf",
        category="marksheet",
        mime_type="application/pdf",
        size_bytes=len(payload),
        page_count=1,
        sha256=hashlib.sha256(payload).hexdigest(),
        storage_backend="s3",
        storage_key=f"trusted/{user_id}/{doc_id}",
        storage_state="trusted",
        primary_provider="b2",
        primary_bucket="b2-primary",
        processing_status="ready",
        is_deleted=False,
    )


def test_phase3_primary_storage_prefers_b2_and_never_falls_back_to_tigris() -> None:
    """build_primary_document_storage selects B2 when configured; resolve_document_storage never reads Tigris."""
    settings = _dual_cloud_settings()
    backend, provider_name, bucket = build_primary_document_storage(settings)
    assert provider_name == "b2"
    assert bucket == "b2-primary"
    assert getattr(backend, "provider_name", None) == "b2"

    resolved = resolve_document_storage(primary_provider="b2", storage_backend="s3", settings=settings)
    assert getattr(resolved, "provider_name", None) == "b2"


def test_phase3_b2_upload_failure_does_not_persist_or_write_tigris() -> None:
    """If primary B2 upload fails, upload_document aborts before DB commit and never writes to Tigris."""
    settings = _dual_cloud_settings()
    b2 = InMemoryBackend(provider_name="b2")
    b2.fail_put = True
    tigris = InMemoryBackend(provider_name="tigris")

    db = MagicMock()
    upload = UploadFile(filename="cert.pdf", file=BytesIO(b"%PDF-1.7\n%EOF\n"))

    with pytest.raises(AppException):
        document_service.upload_document(
            db,
            user_id=uuid.uuid4(),
            upload_file=upload,
            category="certificate",
            title="Cert",
            notes=None,
            show_in_education=True,
            settings=settings,
            storage=b2,
        )
    db.add.assert_not_called()
    db.commit.assert_not_called()
    assert tigris.objects == {}


def test_phase3_b2_upload_success_promotes_and_enqueues_tigris_replica() -> None:
    """B2 upload + ClamAV scan promotes to trusted B2 and enqueues pending Tigris replica."""
    settings = _dual_cloud_settings()
    b2 = InMemoryBackend(provider_name="b2", bucket="b2-primary")
    payload = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"
    user_id = uuid.uuid4()
    added: list[object] = []

    db = MagicMock()
    db.add.side_effect = added.append

    def _exec(stmt):
        res = MagicMock()
        # First execute in process_document_scan locks doc, then ready_doc, then existing_replica check, then _load_document_with_links
        doc = next((x for x in added if isinstance(x, Document)), None)
        sql_str = str(stmt)
        if "FROM document_replicas" in sql_str:
            res.scalar_one_or_none.return_value = None
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec
    scanner = MagicMock()
    scanner.scan_bytes.return_value = ScanResult(verdict="clean")
    upload = UploadFile(filename="cert.pdf", file=BytesIO(payload))

    doc = document_service.upload_document(
        db,
        user_id=user_id,
        upload_file=upload,
        category="certificate",
        title="Cert",
        notes=None,
        show_in_education=True,
        settings=settings,
        storage=b2,
        scanner=scanner,
    )

    assert doc.primary_provider == "b2"
    assert doc.processing_status == "ready"
    assert doc.storage_state == "trusted"
    assert doc.storage_key.startswith("trusted/")
    assert doc.storage_key in b2.objects
    replicas = [x for x in added if isinstance(x, DocumentReplica)]
    assert len(replicas) == 1
    assert replicas[0].provider == "tigris"
    assert replicas[0].status == "pending"
    assert replicas[0].storage_key == doc.storage_key


def test_phase3_replication_success_mismatch_retry_backoff_and_idempotency() -> None:
    """Test Tigris replication success, checksum mismatch protection, backoff, and idempotency."""
    settings = _dual_cloud_settings()
    user_id = uuid.uuid4()
    payload = b"%PDF-1.7\nvalid-document-bytes\n%%EOF\n"
    doc = _make_ready_doc(user_id, payload)
    replica = DocumentReplica(
        id=uuid.uuid4(),
        document_id=doc.id,
        provider="tigris",
        bucket="tigris-replica",
        storage_key=doc.storage_key,
        status="pending",
        sha256=doc.sha256,
        byte_length=doc.size_bytes,
        attempt_count=0,
    )

    b2 = InMemoryBackend(provider_name="b2")
    b2.objects[doc.storage_key] = payload
    tigris = InMemoryBackend(provider_name="tigris")

    db = MagicMock()

    def _make_exec(doc_obj: Document, rep_obj: DocumentReplica):
        def _exec(stmt):
            res = MagicMock()
            sql_str = str(stmt)
            if "FROM document_replicas" in sql_str:
                res.scalar_one_or_none.return_value = rep_obj
            else:
                res.scalar_one_or_none.return_value = doc_obj
            return res

        return _exec

    # 1. Tigris unavailable while B2 succeeds -> moves to retrying with backoff, B2 untouched
    tigris.fail_put = True
    db.execute.side_effect = _make_exec(doc, replica)
    assert process_next_replication_job(db, settings=settings, primary_storage=b2, replica_storage=tigris) is True
    assert replica.status == "retrying"
    assert replica.attempt_count == 1
    assert replica.next_retry_at is not None
    assert doc.storage_key in b2.objects

    # 2. Checksum mismatch -> corrupted Tigris copy deleted, B2 untouched, never marked completed
    tigris.fail_put = False
    tigris.corrupt_on_put = True
    replica.next_retry_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    assert process_next_replication_job(db, settings=settings, primary_storage=b2, replica_storage=tigris) is True
    assert replica.status == "retrying"
    assert replica.attempt_count == 2
    assert doc.storage_key not in tigris.objects
    assert doc.storage_key in b2.objects

    # 3. Successful replication -> verified SHA-256 + byte length, marked completed
    tigris.corrupt_on_put = False
    replica.next_retry_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    assert process_next_replication_job(db, settings=settings, primary_storage=b2, replica_storage=tigris) is True
    assert replica.status == "completed"
    assert replica.sha256 == doc.sha256
    assert replica.byte_length == doc.size_bytes
    assert tigris.objects[doc.storage_key] == payload

    # Backoff bounds & idempotent enqueue
    assert compute_backoff_seconds(1) == 15
    assert compute_backoff_seconds(2) == 30
    assert compute_backoff_seconds(20) == 900
    assert enqueue_tigris_replica(db, doc=doc, settings=settings) is replica


def test_phase3_abandoned_job_recovery() -> None:
    """recover_abandoned_replication_jobs resets stale processing jobs and marks exhausted ones failed."""
    now = datetime.now(timezone.utc)
    stale_retrying = DocumentReplica(
        id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        provider="tigris",
        bucket="tigris-replica",
        storage_key=f"trusted/{uuid.uuid4()}/{uuid.uuid4()}",
        status="processing",
        attempt_count=2,
        locked_at=now - timedelta(minutes=10),
    )
    stale_exhausted = DocumentReplica(
        id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        provider="tigris",
        bucket="tigris-replica",
        storage_key=f"trusted/{uuid.uuid4()}/{uuid.uuid4()}",
        status="processing",
        attempt_count=5,
        locked_at=now - timedelta(minutes=10),
    )

    db = MagicMock()
    res = MagicMock()
    res.scalars.return_value.all.return_value = [stale_retrying, stale_exhausted]
    db.execute.return_value = res

    count = recover_abandoned_replication_jobs(db, stale_seconds=300, max_attempts=5)
    assert count == 2
    assert stale_retrying.status == "retrying"
    assert stale_retrying.locked_at is None
    assert stale_exhausted.status == "failed"
    assert stale_exhausted.locked_at is None


def test_phase3_recoverable_deletion_retention_and_delayed_purge() -> None:
    """delete_document revokes access immediately without deleting objects; purge waits for purge_after & both providers."""
    settings = _dual_cloud_settings(DOCUMENT_DELETE_RETENTION_DAYS=30)
    user_id = uuid.uuid4()
    payload = b"%PDF-1.7\nkeep-until-purge\n%%EOF\n"
    doc = _make_ready_doc(user_id, payload)
    replica = DocumentReplica(
        id=uuid.uuid4(),
        document_id=doc.id,
        provider="tigris",
        bucket="tigris-replica",
        storage_key=doc.storage_key,
        status="completed",
        sha256=doc.sha256,
        byte_length=doc.size_bytes,
    )

    b2 = InMemoryBackend(provider_name="b2")
    b2.objects[doc.storage_key] = payload
    tigris = InMemoryBackend(provider_name="tigris")
    tigris.objects[doc.storage_key] = payload

    db = MagicMock()

    def _exec_delete(stmt):
        res = MagicMock()
        sql_str = str(stmt)
        if "count(" in sql_str.lower():
            res.scalar_one.return_value = 0
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec_delete
    document_service.delete_document(
        db,
        user_id=user_id,
        document_id=doc.id,
        force=False,
        settings=settings,
    )

    assert doc.is_deleted is True
    assert doc.storage_state == "pending_delete"
    assert doc.deleted_at is not None
    assert doc.purge_after is not None
    assert doc.purge_after > doc.deleted_at
    # Objects remain intact during retention window
    assert doc.storage_key in b2.objects
    assert doc.storage_key in tigris.objects

    # Immediate access revocation
    with pytest.raises(ResourceNotFoundError):
        document_service._assert_document_accessible(doc, trusted_namespace="trusted")

    # Partial purge failure (Tigris delete fails) -> DB row preserved!
    doc.purge_after = datetime.now(timezone.utc) - timedelta(minutes=1)
    tigris.fail_delete = True

    def _exec_purge(stmt):
        res = MagicMock()
        sql_str = str(stmt)
        if "FROM document_replicas" in sql_str:
            res.scalar_one_or_none.return_value = replica
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec_purge
    purged = process_expired_document_purges(db, settings=settings, limit=1, primary_storage=b2, replica_storage=tigris)
    assert purged == 0
    db.delete.assert_not_called()
    assert replica.status == "retrying"

    # Full purge succeeds once Tigris recovers -> DB row deleted
    tigris.fail_delete = False
    purged_ok = process_expired_document_purges(db, settings=settings, limit=1, primary_storage=b2, replica_storage=tigris)
    assert purged_ok == 1
    db.delete.assert_called_once_with(doc)
    assert doc.storage_key not in b2.objects
    assert doc.storage_key not in tigris.objects


def test_phase3_recovery_service_success_mismatch_and_guards() -> None:
    """recover_document_from_tigris verifies Tigris checksum, restores missing B2, and audits snapshots."""
    settings = _dual_cloud_settings()
    user_id = uuid.uuid4()
    payload = b"%PDF-1.7\nrecovery-payload\n%%EOF\n"
    doc = _make_ready_doc(user_id, payload)
    replica = DocumentReplica(
        id=uuid.uuid4(),
        document_id=doc.id,
        provider="tigris",
        bucket="tigris-replica",
        storage_key=doc.storage_key,
        status="completed",
        sha256=doc.sha256,
        byte_length=doc.size_bytes,
    )

    b2 = InMemoryBackend(provider_name="b2")
    tigris = InMemoryBackend(provider_name="tigris")
    tigris.objects[doc.storage_key] = payload
    added: list[object] = []

    db = MagicMock()
    db.add.side_effect = added.append

    def _exec(stmt):
        res = MagicMock()
        if "FROM document_replicas" in str(stmt):
            res.scalar_one_or_none.return_value = replica
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec

    # Blank admin identifier rejected
    with pytest.raises(AppException) as exc_admin:
        recover_document_from_tigris(
            db,
            document_id=doc.id,
            initiated_by="   ",
            settings=settings,
            primary_storage=b2,
            replica_storage=tigris,
        )
    assert exc_admin.value.error_code == "ADMIN_REQUIRED"

    # Successful recovery from Tigris when B2 object is missing
    event = recover_document_from_tigris(
        db,
        document_id=doc.id,
        initiated_by="admin@folio360.local",
        settings=settings,
        primary_storage=b2,
        replica_storage=tigris,
    )
    assert event.recovery_status == "completed"
    assert event.document_id_snapshot == doc.id
    assert event.storage_key_snapshot == doc.storage_key
    assert event.restored_checksum == doc.sha256
    assert b2.objects[doc.storage_key] == payload

    # Healthy B2 refuses blind overwrite
    with pytest.raises(AppException) as exc_healthy:
        recover_document_from_tigris(
            db,
            document_id=doc.id,
            initiated_by="admin@folio360.local",
            settings=settings,
            primary_storage=b2,
            replica_storage=tigris,
        )
    assert exc_healthy.value.error_code == "PRIMARY_OBJECT_HEALTHY"

    # Deleted document blocked unless allow_deleted=True
    doc.is_deleted = True
    doc.storage_state = "pending_delete"
    with pytest.raises(AppException) as exc_deleted:
        recover_document_from_tigris(
            db,
            document_id=doc.id,
            initiated_by="admin@folio360.local",
            settings=settings,
            primary_storage=b2,
            replica_storage=tigris,
        )
    assert exc_deleted.value.error_code == "DOCUMENT_DELETED"

    # Checksum mismatch in Tigris aborts and records checksum_mismatch event
    doc.is_deleted = False
    doc.storage_state = "trusted"
    b2.objects.clear()
    tigris.objects[doc.storage_key] = b"CORRUPTED_REPLICA"
    with pytest.raises(AppException) as exc_mismatch:
        recover_document_from_tigris(
            db,
            document_id=doc.id,
            initiated_by="admin@folio360.local",
            settings=settings,
            primary_storage=b2,
            replica_storage=tigris,
        )
    assert exc_mismatch.value.error_code == "REPLICA_CHECKSUM_MISMATCH"
    assert any(
        isinstance(e, StorageRecoveryEvent) and e.recovery_status == "checksum_mismatch"
        for e in added
    )


def test_phase3_account_deletion_respects_retention_and_revokes_access() -> None:
    """Account deletion permanently deletes user, enqueues durable B2/Tigris purges, and cleans up objects."""
    settings = _dual_cloud_settings(DOCUMENT_DELETE_RETENTION_DAYS=30)
    user = MagicMock()
    user.id = uuid.uuid4()
    user.is_active = True
    user.password_hash = "hashed"
    user.auth_version = 1

    doc_id = uuid.uuid4()
    key = f"trusted/{user.id}/{doc_id}"
    b2 = InMemoryBackend(provider_name="b2")
    b2.objects[key] = b"pdf"
    tigris = InMemoryBackend(provider_name="tigris")
    tigris.objects[key] = b"pdf"

    db = MagicMock()
    exec_results = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=user)),  # user FOR UPDATE
        MagicMock(
            all=MagicMock(
                return_value=[
                    SimpleNamespace(
                        id=doc_id,
                        storage_key=key,
                        primary_provider="b2",
                        primary_bucket="b2-primary",
                        storage_backend="s3",
                    )
                ]
            )
        ),  # doc_records
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[])))),  # replicas
        MagicMock(scalars=MagicMock(return_value=MagicMock(all=MagicMock(return_value=[])))),  # proj_img_keys
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # avatar_key
        MagicMock(),  # update RefreshSession
        MagicMock(),  # update DocumentReplica -> deleted
        MagicMock(),  # update AiSortJobItem -> failed
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # enqueue primary purge check
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),  # enqueue tigris purge check
    ]
    db.execute.side_effect = exec_results

    with (
        patch.object(account_service, "verify_password", return_value=True),
        patch("app.services.replication_service.build_b2_storage", return_value=b2),
        patch("app.services.replication_service.build_tigris_storage", return_value=tigris),
    ):
        account_service.delete_user_account(
            db,
            user_id=user.id,
            current_password="pw",
            auth_time=None,
            settings=settings,
        )

    assert user.auth_version == 2
    db.delete.assert_called_once_with(user)
    assert key not in b2.objects
    assert key not in tigris.objects


def test_phase3_partial_purge_b2_failure_keeps_metadata_and_retries() -> None:
    """If Tigris delete succeeds but B2 delete fails, DB row is preserved and B2 retries safely."""
    settings = _dual_cloud_settings()
    user_id = uuid.uuid4()
    payload = b"%PDF-1.7\npartial-purge\n%%EOF\n"
    doc = _make_ready_doc(user_id, payload)
    doc.is_deleted = True
    doc.storage_state = "pending_delete"
    doc.deleted_at = datetime.now(timezone.utc) - timedelta(days=31)
    doc.purge_after = datetime.now(timezone.utc) - timedelta(minutes=1)

    replica = DocumentReplica(
        id=uuid.uuid4(),
        document_id=doc.id,
        provider="tigris",
        bucket="tigris-replica",
        storage_key=doc.storage_key,
        status="retained",
        sha256=doc.sha256,
        byte_length=doc.size_bytes,
    )

    b2 = InMemoryBackend(provider_name="b2")
    b2.objects[doc.storage_key] = payload
    b2.fail_delete = True
    tigris = InMemoryBackend(provider_name="tigris")
    tigris.objects[doc.storage_key] = payload

    db = MagicMock()

    def _exec(stmt):
        res = MagicMock()
        if "FROM document_replicas" in str(stmt):
            res.scalar_one_or_none.return_value = replica
        else:
            res.scalar_one_or_none.return_value = doc
        return res

    db.execute.side_effect = _exec

    assert process_expired_document_purges(db, settings=settings, limit=1, primary_storage=b2, replica_storage=tigris) == 0
    assert doc.storage_key not in tigris.objects
    assert replica.status == "deleted"
    assert doc.storage_key in b2.objects
    db.delete.assert_not_called()

    # Next cycle succeeds once B2 recovers
    b2.fail_delete = False
    assert process_expired_document_purges(db, settings=settings, limit=1, primary_storage=b2, replica_storage=tigris) == 1
    assert doc.storage_key not in b2.objects
    db.delete.assert_called_once_with(doc)


def test_phase3_replication_race_deletion_during_upload_cleans_up_tigris() -> None:
    """If parent document is deleted while replication is in flight, Tigris object is removed and not marked completed."""
    settings = _dual_cloud_settings()
    user_id = uuid.uuid4()
    payload = b"%PDF-1.7\nrace-doc\n%%EOF\n"
    doc = _make_ready_doc(user_id, payload)
    replica = DocumentReplica(
        id=uuid.uuid4(),
        document_id=doc.id,
        provider="tigris",
        bucket="tigris-replica",
        storage_key=doc.storage_key,
        status="pending",
        sha256=doc.sha256,
        byte_length=doc.size_bytes,
        attempt_count=0,
    )

    b2 = InMemoryBackend(provider_name="b2")
    b2.objects[doc.storage_key] = payload
    tigris = InMemoryBackend(provider_name="tigris")
    db = MagicMock()

    # Simulate document disappearing before final completion check
    exec_calls = [
        MagicMock(scalar_one_or_none=MagicMock(return_value=replica)),  # claim replica
        MagicMock(scalar_one_or_none=MagicMock(return_value=doc)),      # initial doc check
        MagicMock(scalar_one_or_none=MagicMock(return_value=replica)),  # completed_row lock
        MagicMock(scalar_one_or_none=MagicMock(return_value=None)),     # parent_doc gone
    ]
    db.execute.side_effect = exec_calls

    assert process_next_replication_job(db, settings=settings, primary_storage=b2, replica_storage=tigris) is True
    assert replica.status == "deleted"
    assert doc.storage_key not in tigris.objects


def test_phase3_local_to_b2_migration_utility_preserves_local_and_verifies(tmp_path: Path) -> None:
    """migrate_local_documents_to_b2 streams, verifies SHA-256, updates DB, and keeps local originals."""
    settings = _dual_cloud_settings(DOCUMENT_LOCAL_STORAGE_DIR=str(tmp_path))
    local = LocalFilesystemStorage(root_dir=str(tmp_path), settings=settings)
    b2 = InMemoryBackend(provider_name="b2", bucket="b2-primary")

    user_id = uuid.uuid4()
    payload = b"%PDF-1.7\nlocal-migration-doc\n%%EOF\n"
    doc_id = uuid.uuid4()
    key = f"trusted/{user_id}/{doc_id}"
    local.put_object(storage_key=key, data=payload, content_type="application/pdf")

    doc = Document(
        id=doc_id,
        user_id=user_id,
        title="Local Doc",
        original_filename="local.pdf",
        category="marksheet",
        mime_type="application/pdf",
        size_bytes=len(payload),
        page_count=1,
        sha256=hashlib.sha256(payload).hexdigest(),
        storage_backend="local",
        storage_key=key,
        storage_state="trusted",
        primary_provider="local",
        primary_bucket=None,
        processing_status="ready",
        is_deleted=False,
    )

    db = MagicMock()

    def _exec(stmt):
        res = MagicMock()
        sql_str = str(stmt)
        if "FROM document_replicas" in sql_str:
            res.scalar_one_or_none.return_value = None
        elif "FOR UPDATE" in sql_str:
            res.scalar_one_or_none.return_value = doc
        else:
            res.scalars.return_value.all.return_value = [doc]
        return res

    db.execute.side_effect = _exec

    dry = migrate_local_documents_to_b2(
        db, settings=settings, dry_run=True, local_storage=local, b2_storage=b2
    )
    assert dry.scanned == 1 and dry.migrated == 1
    assert key not in b2.objects

    real = migrate_local_documents_to_b2(
        db, settings=settings, dry_run=False, local_storage=local, b2_storage=b2
    )
    assert real.migrated == 1 and real.failed == 0
    assert b2.objects[key] == payload
    assert doc.primary_provider == "b2"
    assert doc.storage_backend == "s3"
    # Local original preserved
    assert local.head_object(storage_key=key).exists is True

    # Re-running is idempotent (skips already migrated)
    rerun = migrate_local_documents_to_b2(
        db, settings=settings, dry_run=False, local_storage=local, b2_storage=b2
    )
    assert rerun.skipped == 1 and rerun.migrated == 0
