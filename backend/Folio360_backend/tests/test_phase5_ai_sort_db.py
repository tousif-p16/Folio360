"""Real PostgreSQL integration tests for Phase 5 AI Sort concurrency, SKIP LOCKED, and Stage 6 coexistence."""

from datetime import datetime, timedelta, timezone
import hashlib
from pathlib import Path
import threading
import uuid

import pymupdf
import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError

from app.core.config import Settings
from app.core.security import hash_password
from app.db.session import build_sessionmaker
from app.models.ai_sort_job import AiSortJob, AiSortJobItem
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.models.user import User
from app.schemas.ai_sort import AiSortConfirmItemRequest
from app.services import ai_sort_service, document_analysis_service
from app.services.ai_analyzer_provider import MockDocumentAnalyzer
from app.services.ai_sort_provider import MockAiSortProvider
from app.services.storage_service import LocalFilesystemStorage


def _make_pdf(text_content: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text_content)
    return doc.tobytes()


@pytest.fixture
def clean_phase5_db(db_engine: Engine):
    """Ensure clean users/documents/jobs tables around each DB test."""
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM ai_sort_job_items"))
        conn.execute(text("DELETE FROM ai_sort_jobs"))
        conn.execute(text("DELETE FROM document_analyses"))
        conn.execute(text("DELETE FROM document_replicas"))
        conn.execute(text("DELETE FROM documents"))
        conn.execute(text("DELETE FROM users"))
    yield
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM ai_sort_job_items"))
        conn.execute(text("DELETE FROM ai_sort_jobs"))
        conn.execute(text("DELETE FROM document_analyses"))
        conn.execute(text("DELETE FROM document_replicas"))
        conn.execute(text("DELETE FROM documents"))
        conn.execute(text("DELETE FROM users"))


def _seed_user_and_docs(
    db_engine: Engine,
    *,
    storage_dir: Path,
    texts: list[str],
) -> tuple[User, list[Document], Settings]:
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        STORAGE_BACKEND="local",
        DOCUMENT_LOCAL_STORAGE_DIR=str(storage_dir),
        AI_ANALYZER_PROVIDER="mock",
        AI_ANALYZER_PROCESSING_MODE="inline",
        AI_SORT_PROVIDER="mock",
    )
    storage = LocalFilesystemStorage(root_dir=str(storage_dir), settings=settings)
    session_factory = build_sessionmaker(db_engine)
    user = User(
        id=uuid.uuid4(),
        email=f"p5_{uuid.uuid4().hex[:8]}@folio360.test",
        password_hash=hash_password("StrongPassword!2026"),
        is_active=True,
        is_email_verified=True,
        email_verified_at=datetime.now(timezone.utc),
        auth_version=0,
    )
    docs: list[Document] = []
    with session_factory() as db:
        db.add(user)
        db.flush()
        for idx, txt in enumerate(texts):
            payload = _make_pdf(txt)
            doc_id = uuid.uuid4()
            key = f"trusted/{user.id}/{doc_id}"
            storage.put_object(storage_key=key, data=payload, content_type="application/pdf")
            d = Document(
                id=doc_id,
                user_id=user.id,
                title=f"Doc {idx}",
                original_filename=f"doc_{idx}.pdf",
                category="other",
                mime_type="application/pdf",
                size_bytes=len(payload),
                page_count=1,
                sha256=hashlib.sha256(payload).hexdigest(),
                storage_backend="local",
                storage_key=key,
                storage_state="trusted",
                primary_provider="local",
                processing_status="ready",
                is_deleted=False,
            )
            db.add(d)
            docs.append(d)
        db.commit()
    return user, docs, settings


@pytest.mark.db
def test_phase5_db_concurrent_skip_locked_workers_and_coexistence(
    db_engine: Engine,
    tmp_path: Path,
    clean_phase5_db,
) -> None:
    """Two real PostgreSQL sessions claiming AI Sort items with SKIP LOCKED process every item once without collisions."""
    del clean_phase5_db
    user, docs, settings = _seed_user_and_docs(
        db_engine,
        storage_dir=tmp_path,
        texts=[
            "Official Semester Transcript Computer Science Grade A",
            "Course Completion Certificate in Distributed Systems",
            "Software Engineering Offer Letter",
            "Research Paper and Project Report",
        ],
    )
    session_factory = build_sessionmaker(db_engine)

    with session_factory() as db:
        job = ai_sort_service.create_ai_sort_job(
            db,
            user_id=user.id,
            document_ids=[d.id for d in docs],
            settings=settings,
        )
        job_id = job.id

    counts = [0, 0]
    errors: list[Exception] = []

    def _worker(slot: int) -> None:
        try:
            with session_factory() as wdb:
                while ai_sort_service.process_next_ai_sort_item(
                    wdb,
                    settings=settings,
                    provider=MockAiSortProvider(),
                ):
                    counts[slot] += 1
        except Exception as exc:
            errors.append(exc)

    t1 = threading.Thread(target=_worker, args=(0,))
    t2 = threading.Thread(target=_worker, args=(1,))
    t1.start()
    t2.start()
    t1.join(timeout=15)
    t2.join(timeout=15)

    assert not errors
    assert sum(counts) == 4

    with session_factory() as db:
        finished = db.execute(select(AiSortJob).where(AiSortJob.id == job_id)).scalar_one()
        assert finished.status == "completed"
        assert finished.completed_documents == 4
        assert finished.failed_documents == 0

        # Run Stage 6 on first doc after AI Sort -> both coexist on the same DocumentAnalysis row
        s6 = document_analysis_service.request_document_analysis(
            db,
            user_id=user.id,
            document_id=docs[0].id,
            settings=settings,
            provider=MockDocumentAnalyzer(),
        )
        assert s6.status == "completed"
        assert s6.ai_sort_status == "completed"
        assert s6.ai_sort_document_type == "academic_transcript"
        assert s6.suggested_category == "marksheet"

        # Confirm classification -> protected against silent overwrite
        ai_sort_service.confirm_ai_sort_results(
            db,
            user_id=user.id,
            confirmations=[AiSortConfirmItemRequest(document_id=docs[0].id, category="marksheet")],
            settings=settings,
        )
        refreshed_doc = db.execute(select(Document).where(Document.id == docs[0].id)).scalar_one()
        assert refreshed_doc.category == "marksheet"


@pytest.mark.db
def test_phase5_db_stale_fencing_and_constraints(
    db_engine: Engine,
    tmp_path: Path,
    clean_phase5_db,
) -> None:
    """Verify PostgreSQL fencing prevents stale DocumentAnalysis/item overwrites and CHECK constraints enforce bounds."""
    del clean_phase5_db
    user, docs, settings = _seed_user_and_docs(
        db_engine,
        storage_dir=tmp_path,
        texts=["Official Bachelor Degree Diploma"],
    )
    session_factory = build_sessionmaker(db_engine)
    with session_factory() as db:
        job = ai_sort_service.create_ai_sort_job(
            db,
            user_id=user.id,
            document_ids=[docs[0].id],
            settings=settings,
        )
        job_id = job.id

    worker1_in_provider = threading.Event()
    release_worker1 = threading.Event()
    mock_provider = MockAiSortProvider()

    class _SlowStaleProvider:
        provider_name = "mock"
        model_name = "stale-mock"

        def classify_pages(self, **kwargs):
            worker1_in_provider.set()
            assert release_worker1.wait(timeout=10)
            return mock_provider.classify_pages(**kwargs)

    w1_errors: list[Exception] = []

    def _stale_worker() -> None:
        try:
            with session_factory() as wdb:
                ai_sort_service.process_next_ai_sort_item(
                    wdb,
                    settings=settings,
                    provider=_SlowStaleProvider(),
                )
        except Exception as exc:
            w1_errors.append(exc)

    t1 = threading.Thread(target=_stale_worker)
    t1.start()
    assert worker1_in_provider.wait(timeout=10)

    # Simulate stale timeout recovery + newer attempt completion in another PostgreSQL session
    with session_factory() as db:
        item = db.execute(select(AiSortJobItem).where(AiSortJobItem.job_id == job_id)).scalar_one()
        item.locked_at = datetime.now(timezone.utc) - timedelta(seconds=600)
        db.commit()
        assert ai_sort_service.recover_abandoned_ai_sort_items(db, stale_seconds=60) == 1
        item.next_retry_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()
        assert ai_sort_service.process_next_ai_sort_item(db, settings=settings, provider=mock_provider) is True

    release_worker1.set()
    t1.join(timeout=10)
    assert not w1_errors

    with session_factory() as db:
        final_item = db.execute(select(AiSortJobItem).where(AiSortJobItem.job_id == job_id)).scalar_one()
        assert final_item.status == "completed"
        assert final_item.attempt_count == 2
        analysis = db.execute(
            select(DocumentAnalysis).where(DocumentAnalysis.document_id == docs[0].id)
        ).scalar_one()
        assert analysis.ai_sort_model_name == "mock-ai-sort-v1"

        # Enforce PostgreSQL CHECK constraints on isolated ai_sort_* columns
        analysis.ai_sort_status = "invalid_status"
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()

        analysis = db.execute(
            select(DocumentAnalysis).where(DocumentAnalysis.document_id == docs[0].id)
        ).scalar_one()
        analysis.ai_sort_confidence = 1.500
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
