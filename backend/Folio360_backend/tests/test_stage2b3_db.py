"""Stage 2B-3 PostgreSQL integration tests: Explore SQL pushdown/projection and Public Profile query reduction."""

from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Engine, event, text

from app.core.config import Settings
from app.core.security import hash_password
from app.core.username import ACTIVITY_KEYS
from app.db.session import build_sessionmaker
from app.main import create_app
from app.models.certificate import Achievement, Certificate
from app.models.education import Education
from app.models.experience import Experience, ExperienceSkill
from app.models.profile import UserProfile, UserProfileActivity
from app.models.project import Project, ProjectImage
from app.models.skill import Skill
from app.models.user import User

pytestmark = pytest.mark.db

_PW_HASH = hash_password("StrongPassword!2026")


@contextmanager
def _capture_sql(engine: Engine):
    statements: list[tuple[str, object]] = []

    def _before_execute(_conn, _cursor, statement, parameters, _context, _executemany):
        statements.append((" ".join(statement.split()), parameters))

    event.listen(engine, "before_cursor_execute", _before_execute)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", _before_execute)


@pytest.fixture
def clean_2b3_db(db_engine: Engine):
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))
    yield
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))


def _make_app(db_engine: Engine):
    settings = Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL=db_engine.url.render_as_string(hide_password=False),
        JWT_SECRET_KEY="stage2b3-db-jwt-secret-key-at-least-32-chars",
        FRONTEND_BASE_URL="http://localhost:5173",
        BACKEND_BASE_URL="http://localhost:8000",
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
    )
    return create_app(settings=settings)


def _seed_profile(
    db,
    *,
    slug: str | None,
    full_name: str | None = None,
    headline: str | None = None,
    college: str | None = None,
    is_active: bool = True,
    profile_completed: bool = True,
    visibility_settings: dict | None = None,
    profile_id: uuid.UUID | None = None,
    updated_at: datetime | None = None,
    skills: list[str] | None = None,
) -> tuple[User, UserProfile, list[Skill]]:
    now = updated_at or datetime.now(timezone.utc)
    user = User(
        id=uuid.uuid4(),
        email=f"{slug or uuid.uuid4().hex[:12]}@example.com",
        password_hash=_PW_HASH,
        is_active=is_active,
        is_email_verified=True,
        email_verified_at=now,
        auth_version=0,
    )
    profile = UserProfile(
        id=profile_id or uuid.uuid4(),
        user_id=user.id,
        slug=slug,
        full_name=full_name if full_name is not None else (f"Name {slug}" if slug else None),
        headline=headline,
        college=college,
        date_of_birth=date(2000, 1, 1) if profile_completed else None,
        profile_completed=profile_completed,
        profile_completed_at=now if profile_completed else None,
        visibility_settings=visibility_settings if visibility_settings is not None else {},
        created_at=now,
        updated_at=now,
    )
    db.add(user)
    db.flush()
    db.add(profile)
    db.flush()

    created_skills: list[Skill] = []
    for idx, sname in enumerate(skills or []):
        sk = Skill(
            user_id=user.id,
            name=sname,
            category="technical",
            proficiency="advanced",
            created_at=now + timedelta(seconds=idx),
            updated_at=now + timedelta(seconds=idx),
        )
        db.add(sk)
        created_skills.append(sk)
    if created_skills:
        db.flush()
    return user, profile, created_skills


def test_explore_sql_privacy_search_wildcards_and_projection(
    db_engine: Engine,
    clean_2b3_db: None,
) -> None:
    """Verify Explore enforces visibility, privacy-safe q/skill search, LIKE escaping, and column projection in SQL."""
    session_factory = build_sessionmaker(db_engine)
    base_time = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)

    with session_factory() as db:
        # 1. Discoverable + explicit public_enabled=True, all sections enabled
        _seed_profile(
            db,
            slug="alice_open",
            full_name="Alice Open",
            headline="Distributed Systems Architect",
            college="MIT Campus",
            visibility_settings={"public_enabled": True, "discoverable": True},
            updated_at=base_time + timedelta(minutes=10),
            skills=["Python", "PostgreSQL", "Rust"],
        )
        # 2. Discoverable + MISSING public_enabled key (must default to True)
        _seed_profile(
            db,
            slug="bob_default_pub",
            full_name="Bob DefaultPub",
            headline="100% Backend_Dev",
            college="Stanford Tech",
            visibility_settings={"discoverable": True},
            updated_at=base_time + timedelta(minutes=9),
            skills=["Go", "Kubernetes"],
        )
        # 3. Discoverable, but show_summary=False, education=False, skills=False
        _seed_profile(
            db,
            slug="carol_hidden_secs",
            full_name="Carol PrivateSecs",
            headline="SecretHeadlineToken",
            college="SecretCollegeToken",
            visibility_settings={
                "public_enabled": True,
                "discoverable": True,
                "public_sections": {
                    "show_summary": False,
                    "education": False,
                    "skills": False,
                },
            },
            updated_at=base_time + timedelta(minutes=8),
            skills=["SecretSkillToken", "Python"],
        )
        # 4. Excluded: discoverable=False
        _seed_profile(
            db,
            slug="dave_not_disc",
            full_name="Dave NotDisc",
            visibility_settings={"public_enabled": True, "discoverable": False},
            updated_at=base_time + timedelta(minutes=7),
            skills=["Python"],
        )
        # 5. Excluded: missing discoverable key (must default to False)
        _seed_profile(
            db,
            slug="eve_missing_disc",
            full_name="Eve MissingDisc",
            visibility_settings={"public_enabled": True},
            updated_at=base_time + timedelta(minutes=6),
            skills=["Python"],
        )
        # 6. Excluded: public_enabled=False even though discoverable=True
        _seed_profile(
            db,
            slug="frank_disabled",
            full_name="Frank Disabled",
            visibility_settings={"public_enabled": False, "discoverable": True},
            updated_at=base_time + timedelta(minutes=5),
            skills=["Python"],
        )
        # 7. Excluded: inactive user
        _seed_profile(
            db,
            slug="grace_inactive",
            full_name="Grace Inactive",
            is_active=False,
            visibility_settings={"public_enabled": True, "discoverable": True},
            updated_at=base_time + timedelta(minutes=4),
            skills=["Python"],
        )
        # 8. Excluded: incomplete profile
        _seed_profile(
            db,
            slug=None,
            full_name=None,
            profile_completed=False,
            visibility_settings={"public_enabled": True, "discoverable": True},
            updated_at=base_time + timedelta(minutes=3),
            skills=["Python"],
        )
        db.commit()

    app = _make_app(db_engine)
    with TestClient(app) as client:
        engine = app.state.db_engine

        # Baseline Explore: only the 3 eligible discoverable profiles appear, and private columns are NOT selected
        with _capture_sql(engine) as stmts:
            res = client.get("/api/v1/public/profiles/explore?page=1&page_size=12")
        assert res.status_code == 200
        data = res.json()
        assert data["total"] == 3
        assert [item["slug"] for item in data["items"]] == [
            "alice_open",
            "bob_default_pub",
            "carol_hidden_secs",
        ]
        # Carol's headline and top_skills must be hidden
        carol_card = data["items"][2]
        assert carol_card["headline"] is None
        assert carol_card["top_skills"] == []

        # Inspect SQL: COUNT + projected SELECT + Skills query (only for alice & bob, NOT carol)
        assert len(stmts) == 3
        page_sql = stmts[1][0]
        for forbidden_col in (
            "user_profiles.date_of_birth",
            "user_profiles.contact_email",
            "user_profiles.phone",
            "user_profiles.bio",
            "user_profiles.links",
            "user_profiles.interests",
        ):
            assert forbidden_col not in page_sql
        skill_sql = stmts[2][0]
        assert "FROM skills" in skill_sql
        assert "user_profiles" not in skill_sql

        # Privacy oracle check 1: headline cannot match when show_summary=False
        res_hidden_hl = client.get("/api/v1/public/profiles/explore?q=SecretHeadlineToken")
        assert res_hidden_hl.status_code == 200
        assert res_hidden_hl.json()["total"] == 0

        # Privacy oracle check 2: college cannot match when education=False
        res_hidden_col = client.get("/api/v1/public/profiles/explore?q=SecretCollegeToken")
        assert res_hidden_col.status_code == 200
        assert res_hidden_col.json()["total"] == 0

        # Full name and slug STILL match even when show_summary=False and education=False
        assert client.get("/api/v1/public/profiles/explore?q=Carol").json()["total"] == 1
        assert client.get("/api/v1/public/profiles/explore?q=carol_hidden_secs").json()["total"] == 1

        # Cross-field match preserved (slug + headline, and headline + college)
        res_cross = client.get("/api/v1/public/profiles/explore?q=alice_open%20Distributed")
        assert res_cross.status_code == 200
        assert [i["slug"] for i in res_cross.json()["items"]] == ["alice_open"]

        res_cross2 = client.get("/api/v1/public/profiles/explore?q=Architect%20MIT")
        assert res_cross2.status_code == 200
        assert [i["slug"] for i in res_cross2.json()["items"]] == ["alice_open"]

        # Wildcard escaping: '%' and '_' match literally (only Bob has '100% Backend_Dev')
        res_pct = client.get("/api/v1/public/profiles/explore?q=100%25")
        assert [i["slug"] for i in res_pct.json()["items"]] == ["bob_default_pub"]

        res_underscore = client.get("/api/v1/public/profiles/explore?q=Backend_Dev")
        assert [i["slug"] for i in res_underscore.json()["items"]] == ["bob_default_pub"]

        # Bare '%' must NOT match everyone as an unrestricted wildcard
        res_bare_pct = client.get("/api/v1/public/profiles/explore?q=%25")
        assert [i["slug"] for i in res_bare_pct.json()["items"]] == ["bob_default_pub"]

        # Skill privacy oracle: carol has SecretSkillToken & Python, but public_sections.skills=False
        res_secret_skill = client.get("/api/v1/public/profiles/explore?skill=SecretSkillToken")
        assert res_secret_skill.json()["total"] == 0

        res_py_skill = client.get("/api/v1/public/profiles/explore?skill=python")
        assert [i["slug"] for i in res_py_skill.json()["items"]] == ["alice_open"]


def test_explore_pagination_ties_over_200_and_bounded_skills(
    db_engine: Engine,
    clean_2b3_db: None,
) -> None:
    """Verify deterministic tie pagination, >200 discoverable profiles (no truncation), and skipped skill queries."""
    session_factory = build_sessionmaker(db_engine)
    tied_ts = datetime(2026, 7, 1, 10, 0, 0, tzinfo=timezone.utc)

    tied_ids = [
        uuid.UUID("00000000-0000-4000-8000-000000000101"),
        uuid.UUID("00000000-0000-4000-8000-000000000102"),
        uuid.UUID("00000000-0000-4000-8000-000000000103"),
        uuid.UUID("00000000-0000-4000-8000-000000000104"),
    ]

    with session_factory() as db:
        # 4 newest profiles with IDENTICAL updated_at -> deterministic id DESC order
        for idx, pid in enumerate(tied_ids):
            _seed_profile(
                db,
                slug=f"tied_u{idx + 1}",
                full_name=f"Tied User {idx + 1}",
                visibility_settings={"public_enabled": True, "discoverable": True},
                profile_id=pid,
                updated_at=tied_ts,
                skills=["Python", "FastAPI"],
            )
        # 201 additional older discoverable profiles -> total 205 (> 200 cap!)
        # Make the oldest 2 hide their skills so last page has ONLY skills-hidden profiles
        for i in range(201):
            hide_skills = i >= 199
            _seed_profile(
                db,
                slug=f"bulk_u{i:03d}",
                full_name=f"Bulk User {i:03d}",
                visibility_settings={
                    "public_enabled": True,
                    "discoverable": True,
                    "public_sections": {"skills": not hide_skills},
                },
                updated_at=tied_ts - timedelta(seconds=i + 1),
                skills=["TypeScript"] if not hide_skills else ["HiddenSkill"],
            )
        db.commit()

    app = _make_app(db_engine)
    with TestClient(app) as client:
        engine = app.state.db_engine

        # 1. Total is 205 (no 200 cap) and tied profiles are deterministically ordered id DESC across pages
        p1 = client.get("/api/v1/public/profiles/explore?page=1&page_size=2").json()
        p2 = client.get("/api/v1/public/profiles/explore?page=2&page_size=2").json()
        assert p1["total"] == 205
        assert p1["total_pages"] == 103
        assert [i["slug"] for i in p1["items"]] == ["tied_u4", "tied_u3"]
        assert [i["slug"] for i in p2["items"]] == ["tied_u2", "tied_u1"]

        # 2. Last page (page 103, 1 item: bulk_u200) is reachable AND skips skills query because skills=False
        with _capture_sql(engine) as last_stmts:
            p_last = client.get("/api/v1/public/profiles/explore?page=103&page_size=2")
        assert p_last.status_code == 200
        assert [i["slug"] for i in p_last.json()["items"]] == ["bulk_u200"]
        assert p_last.json()["items"][0]["top_skills"] == []
        assert len(last_stmts) == 2  # COUNT + page SELECT only (0 skills queries!)
        assert not any("FROM skills" in sql for sql, _ in last_stmts)

        # 3. Empty result skips both page SELECT and skills query (only 1 COUNT query!)
        with _capture_sql(engine) as empty_stmts:
            res_empty = client.get("/api/v1/public/profiles/explore?skill=NoSuchSkillXYZ")
        assert res_empty.status_code == 200
        assert res_empty.json()["total"] == 0
        assert res_empty.json()["items"] == []
        assert len(empty_stmts) == 1  # COUNT(*) only!


def test_public_profile_eliminates_duplicate_skills_query_and_supports_fallback(
    db_engine: Engine,
    clean_2b3_db: None,
) -> None:
    """Verify Public Profile avoids duplicate skills query, uses batched fallback beyond 200 skills, and projects activities."""
    session_factory = build_sessionmaker(db_engine)
    base_time = datetime(2026, 8, 1, 12, 0, 0, tzinfo=timezone.utc)
    valid_act_keys = [k for k in ACTIVITY_KEYS if k != "other"]

    with session_factory() as db:
        # User 1: Normal full profile (skills + experience + projects + activities)
        u1, p1, sk1 = _seed_profile(
            db,
            slug="pub_no_dup",
            full_name="Pub NoDup",
            headline="Systems Engineer",
            visibility_settings={
                "public_enabled": True,
                "public_sections": {
                    "show_summary": True,
                    "show_photo": True,
                    "show_github": True,
                    "education": True,
                    "academics_cgpa": False,
                    "skills": True,
                    "projects": True,
                    "certificates": True,
                    "experience": True,
                    "achievements": True,
                    "current_activities": True,
                },
            },
            updated_at=base_time,
            skills=["Python", "PostgreSQL", "FastAPI"],
        )
        exp1 = Experience(
            user_id=u1.id,
            type="internship",
            organization="Acme Corp",
            role="Backend Intern",
            start_date=date(2025, 1, 1),
            visibility="public",
        )
        db.add(exp1)
        db.flush()
        db.add_all([ExperienceSkill(experience_id=exp1.id, skill_id=sk.id) for sk in sk1])
        db.add_all(
            [
                UserProfileActivity(
                    profile_id=p1.id,
                    activity_key=valid_act_keys[1],
                    custom_label=None,
                    description="Second activity",
                    display_order=1,
                ),
                UserProfileActivity(
                    profile_id=p1.id,
                    activity_key=valid_act_keys[0],
                    custom_label=None,
                    description="First activity",
                    display_order=0,
                ),
            ]
        )

        # User 2: >200 skills where experience links to the OLDEST skill (outside top-200 LIMIT)
        many_skills = [f"Skill_{i:03d}" for i in range(205)]
        u2, _p2, sk2 = _seed_profile(
            db,
            slug="pub_fallback_sk",
            full_name="Pub Fallback",
            visibility_settings={"public_enabled": True},
            updated_at=base_time,
            skills=many_skills,
        )
        oldest_skill = sk2[0]  # Skill_000 has earliest created_at -> excluded from top-200 DESC
        newest_skill = sk2[-1]  # Skill_204 is in top-200 DESC
        exp2 = Experience(
            user_id=u2.id,
            type="internship",
            organization="Deep Systems",
            role="Research Intern",
            start_date=date(2025, 2, 1),
            visibility="public",
        )
        db.add(exp2)
        db.flush()
        db.add_all(
            [
                ExperienceSkill(experience_id=exp2.id, skill_id=newest_skill.id),
                ExperienceSkill(experience_id=exp2.id, skill_id=oldest_skill.id),
            ]
        )

        # User 3: skills=False, experience=True -> experience.skills == [] and 0 skills/experience_skills queries
        u3, _p3, sk3 = _seed_profile(
            db,
            slug="pub_skills_off",
            full_name="Pub SkillsOff",
            visibility_settings={
                "public_enabled": True,
                "public_sections": {"skills": False, "experience": True},
            },
            updated_at=base_time,
            skills=["HiddenPython"],
        )
        exp3 = Experience(
            user_id=u3.id,
            type="internship",
            organization="Stealth Co",
            role="Engineer",
            start_date=date(2025, 3, 1),
            visibility="public",
        )
        db.add(exp3)
        db.flush()
        db.add(ExperienceSkill(experience_id=exp3.id, skill_id=sk3[0].id))
        db.commit()

    app = _make_app(db_engine)
    with TestClient(app) as client:
        engine = app.state.db_engine

        # 1. Normal profile: ONLY 1 SELECT FROM skills (no duplicate query!), projected columns, exact experience skills & activities
        with _capture_sql(engine) as stmts_1:
            r1 = client.get("/api/v1/public/profiles/pub_no_dup", headers={"host": "localhost"})
        assert r1.status_code == 200
        body1 = r1.json()
        assert set(body1["sections"]["experience"][0]["skills"]) == {"Python", "PostgreSQL", "FastAPI"}
        assert [a["description"] for a in body1["current_activities"]] == [
            "First activity",
            "Second activity",
        ]
        skill_selects_1 = [s for s, _ in stmts_1 if "FROM skills" in s]
        assert len(skill_selects_1) == 1  # Eliminated duplicate skills SELECT!
        assert "skills.created_at" not in skill_selects_1[0].split("FROM")[0]
        act_selects_1 = [s for s, _ in stmts_1 if "FROM user_profile_activities" in s]
        assert len(act_selects_1) == 1
        assert "user_profile_activities.created_at" not in act_selects_1[0].split("FROM")[0]

        # 2. >200 skills fallback: exactly 2 SELECT FROM skills (top-200 + 1 batched missing-ID fallback)
        with _capture_sql(engine) as stmts_2:
            r2 = client.get("/api/v1/public/profiles/pub_fallback_sk", headers={"host": "localhost"})
        assert r2.status_code == 200
        exp2_skills = r2.json()["sections"]["experience"][0]["skills"]
        assert "Skill_000" in exp2_skills
        assert "Skill_204" in exp2_skills
        skill_selects_2 = [s for s, _ in stmts_2 if "FROM skills" in s]
        assert len(skill_selects_2) == 2

        # 3. skills=False, experience=True: experience.skills == [] and ZERO skills/experience_skills queries
        with _capture_sql(engine) as stmts_3:
            r3 = client.get("/api/v1/public/profiles/pub_skills_off", headers={"host": "localhost"})
        assert r3.status_code == 200
        assert r3.json()["sections"]["skills"] == []
        assert r3.json()["sections"]["experience"][0]["skills"] == []
        assert not any("FROM skills" in s or "FROM experience_skills" in s for s, _ in stmts_3)
