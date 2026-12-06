"""Stage 2B-2 DB integration tests: sharing batching/SQL pagination/analytics and resume queries."""

from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
import uuid

import pytest
from sqlalchemy import Engine, event, text

from app.core.config import Settings
from app.core.exceptions import ValidationAppError
from app.core.security import hash_password
from app.db.session import build_sessionmaker
from app.models.certificate import Certificate
from app.models.education import Education
from app.models.profile import UserProfile
from app.models.project import Project
from app.models.sharing import PortfolioViewDailyStat, ShareLink
from app.models.skill import Skill
from app.models.user import User
from app.schemas.resume import (
    ResumeContentPayload,
    ResumeCreateRequest,
    ResumeEntryItem,
    ResumeSectionSchema,
    ResumeSkillEntry,
)
from app.schemas.sharing import ShareItemInput, ShareLinkCreateRequest
from app.services import resume_service, sharing_service

pytestmark = pytest.mark.db


@contextmanager
def _count_sql(engine: Engine):
    statements: list[str] = []

    def _before_execute(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", _before_execute)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", _before_execute)


@pytest.fixture
def clean_2b2_db(db_engine: Engine):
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
        headline="Backend Engineer",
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


def _settings() -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        JWT_SECRET_KEY="stage2b2-db-jwt-secret-key-at-least-32-chars",
        FRONTEND_BASE_URL="http://localhost:5173",
        BACKEND_BASE_URL="http://localhost:8000",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
    )


def test_sharing_batching_ordering_ownership_sql_pagination_and_analytics(
    db_engine: Engine,
    clean_2b2_db: None,
) -> None:
    """Verify batched share resolution/access, order preservation, ownership, SQL pagination, and analytics."""
    alice = _create_user_with_profile(db_engine, email="alice.2b2@example.com", slug="alice_2b2")
    bob = _create_user_with_profile(db_engine, email="bob.2b2@example.com", slug="bob_2b2")
    session_factory = build_sessionmaker(db_engine)
    settings = _settings()

    with session_factory() as db:
        # Seed 6 projects, 2 educations, 2 certificates for Alice + 1 project for Bob
        alice_projects = [
            Project(
                user_id=alice.id,
                title=f"Project {i}",
                summary=f"Summary {i}",
                visibility="private",
            )
            for i in range(6)
        ]
        alice_edus = [
            Education(
                user_id=alice.id,
                institution=f"University {i}",
                degree=f"B.Tech {i}",
            )
            for i in range(2)
        ]
        alice_certs = [
            Certificate(
                user_id=alice.id,
                name=f"Cert {i}",
                issuer=f"Issuer {i}",
            )
            for i in range(2)
        ]
        bob_project = Project(
            user_id=bob.id,
            title="Bob Secret Project",
            summary="Should never be shareable by Alice",
            visibility="private",
        )
        db.add_all([*alice_projects, *alice_edus, *alice_certs, bob_project])
        db.commit()

        # 1. Cross-user item rejected
        with pytest.raises(ValidationAppError) as exc_info:
            sharing_service.create_share_link(
                db,
                user_id=alice.id,
                payload=ShareLinkCreateRequest(
                    label="Unauthorized",
                    expires_at=datetime.now(timezone.utc) + timedelta(days=5),
                    items=[ShareItemInput(type="project", id=bob_project.id)],
                ),
                settings=settings,
            )
        assert exc_info.value.error_code == "INVALID_SHARE_ITEM"

        # 2. Create share link with 10 interleaved items (3 types -> max 3 SELECTs for _resolve_owned_items)
        ordered_items = [
            ShareItemInput(type="project", id=alice_projects[3].id),
            ShareItemInput(type="education", id=alice_edus[1].id),
            ShareItemInput(type="project", id=alice_projects[0].id),
            ShareItemInput(type="certificate", id=alice_certs[0].id),
            ShareItemInput(type="project", id=alice_projects[5].id),
            ShareItemInput(type="education", id=alice_edus[0].id),
            ShareItemInput(type="project", id=alice_projects[1].id),
            ShareItemInput(type="certificate", id=alice_certs[1].id),
            ShareItemInput(type="project", id=alice_projects[2].id),
            ShareItemInput(type="project", id=alice_projects[4].id),
        ]
        with _count_sql(db_engine) as create_stmts:
            link_resp = sharing_service.create_share_link(
                db,
                user_id=alice.id,
                payload=ShareLinkCreateRequest(
                    label="Full Pack",
                    expires_at=datetime.now(timezone.utc) + timedelta(days=5),
                    items=ordered_items,
                ),
                settings=settings,
            )
        create_selects = [s for s in create_stmts if s.lstrip().upper().startswith("SELECT")]
        entity_selects = [s for s in create_selects if "FROM share_links" not in s]
        assert len(entity_selects) == 3  # 1 per item type (project, education, certificate), NOT 10!
        assert len(create_selects) == 4  # 3 entity batches + 1 db.refresh(link), NOT 11!
        raw_token = link_resp.url.rsplit("/", 1)[-1]

        # 3. Access shared bundle: preserves exact order & runs bounded SELECTs (link+user, profile, 3 batches = 5)
        with _count_sql(db_engine) as access_stmts:
            bundle = sharing_service.access_shared_bundle(db, raw_token=raw_token, settings=settings)
        select_count_access = sum(1 for s in access_stmts if s.lstrip().upper().startswith("SELECT"))
        assert select_count_access == 5  # NOT 2 + 10 = 12!
        assert [(i.type, i.data.get("title") or i.data.get("degree") or i.data.get("name")) for i in bundle.items] == [
            ("project", "Project 3"),
            ("education", "B.Tech 1"),
            ("project", "Project 0"),
            ("certificate", "Cert 0"),
            ("project", "Project 5"),
            ("education", "B.Tech 0"),
            ("project", "Project 1"),
            ("certificate", "Cert 1"),
            ("project", "Project 2"),
            ("project", "Project 4"),
        ]

        # 4. SQL status filtering & pagination in list_share_links
        link_active_2 = sharing_service.create_share_link(
            db,
            user_id=alice.id,
            payload=ShareLinkCreateRequest(
                label="Active 2",
                expires_at=datetime.now(timezone.utc) + timedelta(days=2),
                items=[],
            ),
            settings=settings,
        )
        link_to_revoke = sharing_service.create_share_link(
            db,
            user_id=alice.id,
            payload=ShareLinkCreateRequest(
                label="Revoked One",
                expires_at=datetime.now(timezone.utc) + timedelta(days=2),
                items=[],
            ),
            settings=settings,
        )
        sharing_service.revoke_share_link(db, user_id=alice.id, link_id=link_to_revoke.id)

        # Insert an already-expired link directly
        expired_row = ShareLink(
            user_id=alice.id,
            label="Expired One",
            token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
            token_prefix="exp12345",
            items=[],
            expires_at=datetime.now(timezone.utc) - timedelta(hours=2),
        )
        db.add(expired_row)
        db.commit()

        active_p1 = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="active", page=1, page_size=1, settings=settings
        )
        assert active_p1.total == 2
        assert active_p1.total_pages == 2
        assert len(active_p1.items) == 1
        assert active_p1.items[0].id == link_active_2.id

        expired_list = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="expired", page=1, page_size=10, settings=settings
        )
        assert expired_list.total == 1
        assert expired_list.items[0].label == "Expired One"

        revoked_list = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="revoked", page=1, page_size=10, settings=settings
        )
        assert revoked_list.total == 1
        assert revoked_list.items[0].label == "Revoked One"

        # 5. Analytics conditional FILTER aggregation (3 queries total instead of 5)
        today = datetime.now(timezone.utc).date()
        db.add_all(
            [
                PortfolioViewDailyStat(owner_user_id=alice.id, view_date=today, view_count=5),
                PortfolioViewDailyStat(owner_user_id=alice.id, view_date=today - timedelta(days=4), view_count=3),
                PortfolioViewDailyStat(owner_user_id=alice.id, view_date=today - timedelta(days=15), view_count=7),
                PortfolioViewDailyStat(owner_user_id=alice.id, view_date=today - timedelta(days=45), view_count=10),
            ]
        )
        db.commit()

        with _count_sql(db_engine) as analytics_stmts:
            analytics = sharing_service.get_portfolio_analytics(db, user_id=alice.id)
        assert len(analytics_stmts) == 3  # 1 FILTER totals + 1 14-day trend + 1 recent events (down from 5)
        assert analytics.total_views == 25
        assert analytics.views_last_7_days == 8
        assert analytics.views_last_30_days == 15


def test_resume_list_projection_and_render_conditional_fallbacks(
    db_engine: Engine,
    clean_2b2_db: None,
) -> None:
    """Verify list_resumes avoids JSONB columns and render_resume_html skips fallback queries when inline content exists."""
    alice = _create_user_with_profile(db_engine, email="alice.res2b2@example.com", slug="alice_res2b2")
    session_factory = build_sessionmaker(db_engine)

    with session_factory() as db:
        # Seed legacy portfolio rows
        edu = Education(user_id=alice.id, institution="IIT Demo", degree="B.Tech CS")
        proj = Project(user_id=alice.id, title="Legacy Project", summary="Legacy summary", visibility="private")
        skill = Skill(user_id=alice.id, name="PostgreSQL", category="Databases")
        db.add_all([edu, proj, skill])
        db.commit()

        tpl_id = resume_service.list_templates()[0].id

        # 1. Resume WITH inline content populated for enabled sections
        inline_resume = resume_service.create_resume(
            db,
            user_id=alice.id,
            payload=ResumeCreateRequest(
                title="Inline Resume",
                target_role="Systems Engineer",
                template_id=tpl_id,
                sections=[
                    ResumeSectionSchema(type="education", enabled=True, order=0, item_ids=[]),
                    ResumeSectionSchema(type="projects", enabled=True, order=1, item_ids=[]),
                    ResumeSectionSchema(type="skills", enabled=True, order=2, item_ids=[]),
                ],
                content=ResumeContentPayload(
                    education=[ResumeEntryItem(id=uuid.uuid4(), title="B.Tech CS", subtitle="IIT Demo")],
                    projects=[ResumeEntryItem(id=uuid.uuid4(), title="Inline Project", description="Fast backend")],
                    skills=[ResumeSkillEntry(id=uuid.uuid4(), name="Python", category="Languages")],
                ),
            ),
        )

        # 2. Legacy resume with EMPTY inline content (must still fall back to portfolio tables)
        legacy_resume = resume_service.create_resume(
            db,
            user_id=alice.id,
            payload=ResumeCreateRequest(
                title="Legacy Resume",
                target_role="Backend Engineer",
                template_id=tpl_id,
                sections=[
                    ResumeSectionSchema(type="education", enabled=True, order=0, item_ids=[]),
                    ResumeSectionSchema(type="projects", enabled=True, order=1, item_ids=[]),
                    ResumeSectionSchema(type="skills", enabled=True, order=2, item_ids=[]),
                ],
                content=ResumeContentPayload(),
            ),
        )

        # Verify list_resumes projection excludes JSONB columns and preserves all 8 fields
        with _count_sql(db_engine) as list_stmts:
            listed = resume_service.list_resumes(db, user_id=alice.id, page=1, page_size=10)
        assert listed.total == 2
        assert {item.title for item in listed.items} == {"Inline Resume", "Legacy Resume"}
        select_list_sql = [s for s in list_stmts if "FROM resumes" in s and "count(" not in s.lower()][0]
        for excluded_col in ("resumes.content", "resumes.personal", "resumes.sections", "resumes.custom_sections", "resumes.overrides"):
            assert excluded_col not in select_list_sql

        # Verify render_resume_html on inline_resume runs ZERO fallback table queries (only resume + profile = 2)
        with _count_sql(db_engine) as inline_stmts:
            inline_html = resume_service.render_resume_html(db, user=alice, resume_id=inline_resume.id)
        assert len(inline_stmts) == 2  # Down from 8!
        assert "Inline Project" in inline_html
        assert "Python" in inline_html

        # Verify render_resume_html on legacy_resume fetches ONLY the 3 needed fallback tables (2 + 3 = 5, not 8)
        with _count_sql(db_engine) as legacy_stmts:
            legacy_html = resume_service.render_resume_html(db, user=alice, resume_id=legacy_resume.id)
        assert len(legacy_stmts) == 5  # resume + profile + education + project + skill (skipped experience/cert/achievement)
        assert "Legacy Project" in legacy_html
        assert "IIT Demo" in legacy_html
        assert "PostgreSQL" in legacy_html

        # 3. Mixed resume: education populated inline, projects empty (needs fallback), skills disabled (must skip fallback)
        mixed_resume = resume_service.create_resume(
            db,
            user_id=alice.id,
            payload=ResumeCreateRequest(
                title="Mixed Resume",
                target_role="Platform Engineer",
                template_id=tpl_id,
                sections=[
                    ResumeSectionSchema(type="education", enabled=True, order=0, item_ids=[]),
                    ResumeSectionSchema(type="projects", enabled=True, order=1, item_ids=[]),
                    ResumeSectionSchema(type="skills", enabled=False, order=2, item_ids=[]),
                ],
                content=ResumeContentPayload(
                    education=[
                        ResumeEntryItem(
                            id=uuid.uuid4(),
                            title="M.Tech Distributed Systems",
                            subtitle="Inline University",
                        )
                    ],
                ),
            ),
        )
        with _count_sql(db_engine) as mixed_stmts:
            mixed_html = resume_service.render_resume_html(db, user=alice, resume_id=mixed_resume.id)
        assert len(mixed_stmts) == 3  # resume + profile + projects ONLY (skipped education, disabled skills, and others)
        assert "M.Tech Distributed Systems" in mixed_html
        assert "Inline University" in mixed_html
        assert "Legacy Project" in mixed_html
        assert "IIT Demo" not in mixed_html
        assert "PostgreSQL" not in mixed_html


def test_share_links_deterministic_tie_pagination_and_status_boundaries(
    db_engine: Engine,
    clean_2b2_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify deterministic id-DESC pagination on created_at ties, revoked+expired precedence, and expires_at == now."""
    alice = _create_user_with_profile(db_engine, email="alice.ties2b2@example.com", slug="alice_ties2b2")
    session_factory = build_sessionmaker(db_engine)
    settings = _settings()

    frozen_now = datetime(2026, 6, 15, 12, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(sharing_service, "_now_utc", lambda: frozen_now)

    # 4 active links with IDENTICAL created_at and controlled UUIDs to verify deterministic id DESC order
    tied_ids = [
        uuid.UUID("00000000-0000-4000-8000-000000000001"),
        uuid.UUID("00000000-0000-4000-8000-000000000002"),
        uuid.UUID("00000000-0000-4000-8000-000000000003"),
        uuid.UUID("00000000-0000-4000-8000-000000000004"),
    ]
    tied_created_at = frozen_now - timedelta(hours=1)

    with session_factory() as db:
        for idx, link_id in enumerate(tied_ids):
            db.add(
                ShareLink(
                    id=link_id,
                    user_id=alice.id,
                    label=f"Tied Active {idx + 1}",
                    token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
                    token_prefix=f"tie{idx + 1:05d}",
                    items=[],
                    expires_at=frozen_now + timedelta(days=1),
                    created_at=tied_created_at,
                    updated_at=tied_created_at,
                )
            )

        # Boundary link 1: expires_at == now -> MUST be classified as expired (not active)
        exact_boundary_expired = ShareLink(
            id=uuid.UUID("00000000-0000-4000-8000-000000000010"),
            user_id=alice.id,
            label="Exact Boundary Expired",
            token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
            token_prefix="bndexp01",
            items=[],
            expires_at=frozen_now,
            created_at=tied_created_at - timedelta(minutes=10),
            updated_at=tied_created_at - timedelta(minutes=10),
        )
        # Boundary link 2: expires_at == now + 1 microsecond -> MUST be classified as active
        just_active = ShareLink(
            id=uuid.UUID("00000000-0000-4000-8000-000000000011"),
            user_id=alice.id,
            label="Just Active",
            token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
            token_prefix="bndact01",
            items=[],
            expires_at=frozen_now + timedelta(microseconds=1),
            created_at=tied_created_at - timedelta(minutes=20),
            updated_at=tied_created_at - timedelta(minutes=20),
        )
        # Precedence link: BOTH revoked_at is set AND expires_at < now -> MUST be revoked (NOT expired)
        revoked_and_expired = ShareLink(
            id=uuid.UUID("00000000-0000-4000-8000-000000000012"),
            user_id=alice.id,
            label="Revoked And Expired",
            token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
            token_prefix="revexp01",
            items=[],
            expires_at=frozen_now - timedelta(hours=3),
            revoked_at=frozen_now - timedelta(hours=2),
            created_at=tied_created_at - timedelta(minutes=30),
            updated_at=tied_created_at - timedelta(minutes=30),
        )
        db.add_all([exact_boundary_expired, just_active, revoked_and_expired])
        db.commit()

        # 1. Deterministic pagination across pages on identical created_at (active links: 4 tied + 1 older just_active = 5)
        p1 = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="active", page=1, page_size=2, settings=settings
        )
        p2 = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="active", page=2, page_size=2, settings=settings
        )
        p3 = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="active", page=3, page_size=2, settings=settings
        )
        assert p1.total == 5
        assert p1.total_pages == 3
        assert [item.id for item in p1.items] == [tied_ids[3], tied_ids[2]]
        assert [item.id for item in p2.items] == [tied_ids[1], tied_ids[0]]
        assert [item.id for item in p3.items] == [just_active.id]
        assert all(item.status == "active" for item in [*p1.items, *p2.items, *p3.items])

        # 2. Exact expires_at == now is expired; revoked+expired is excluded from expired
        expired_page = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="expired", page=1, page_size=10, settings=settings
        )
        assert expired_page.total == 1
        assert [item.id for item in expired_page.items] == [exact_boundary_expired.id]
        assert expired_page.items[0].status == "expired"

        # 3. Revoked takes precedence over expired
        revoked_page = sharing_service.list_share_links(
            db, user_id=alice.id, status_filter="revoked", page=1, page_size=10, settings=settings
        )
        assert revoked_page.total == 1
        assert [item.id for item in revoked_page.items] == [revoked_and_expired.id]
        assert revoked_page.items[0].status == "revoked"
