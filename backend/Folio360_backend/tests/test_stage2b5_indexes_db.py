"""Stage 2B-5 PostgreSQL index tests: catalog verification, compiled JSONB literals, and EXPLAIN plans."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import uuid

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.dialects import postgresql

from app.api.routes.public import (
    _jsonb_discoverable_expr,
    _jsonb_public_enabled_expr,
    _jsonb_section_enabled_expr,
)
from app.core.security import hash_password
from app.db.session import build_sessionmaker
from app.models.profile import UserProfile
from app.models.sharing import ShareLink
from app.models.skill import Skill
from app.models.user import User

pytestmark = pytest.mark.db

_PW_HASH = hash_password("StrongPassword!2026")


@pytest.fixture
def clean_2b5_db(db_engine: Engine):
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))
    yield
    with db_engine.begin() as conn:
        conn.execute(text("DELETE FROM users"))


def test_stage2b5_model_metadata_and_compiled_jsonb_literals() -> None:
    """Verify SQLAlchemy model metadata declarations and literal JSONB compilation."""
    profile_indexes = {idx.name: idx for idx in UserProfile.__table__.indexes}
    assert "ix_user_profiles_explore_discoverable" in profile_indexes
    explore_idx = profile_indexes["ix_user_profiles_explore_discoverable"]
    assert list(explore_idx.dialect_options["postgresql"]["include"]) == ["user_id"]
    assert explore_idx.dialect_options["postgresql"]["where"] is not None

    skill_indexes = {idx.name: idx for idx in Skill.__table__.indexes}
    assert "ix_skills_user_id" in skill_indexes
    assert "ix_skills_user_created" in skill_indexes

    share_indexes = {idx.name: idx for idx in ShareLink.__table__.indexes}
    assert "ix_share_links_user_id" in share_indexes
    assert "ix_share_links_user_created_id" in share_indexes

    # Compiled SQL must emit literal JSONB keys and 'true' values (no bind params)
    pg_dialect = postgresql.dialect()
    stmt = (
        select(UserProfile.user_id)
        .where(
            UserProfile.profile_completed.is_(True),
            UserProfile.slug.is_not(None),
            _jsonb_public_enabled_expr(),
            _jsonb_discoverable_expr(),
            _jsonb_section_enabled_expr("skills"),
        )
    )
    compiled = stmt.compile(dialect=pg_dialect)
    sql = str(compiled)
    assert "'public_enabled'" in sql
    assert "'discoverable'" in sql
    assert "'public_sections'" in sql
    assert "'skills'" in sql
    assert "= 'true'" in sql
    assert compiled.params == {}

    with pytest.raises(ValueError, match="Unsupported explore section key"):
        _jsonb_section_enabled_expr("invalid_section")


def test_stage2b5_pg_catalog_indexes_valid_and_additive(db_engine: Engine) -> None:
    """Verify all three Stage 2B-5 indexes exist, are valid in pg_index, and retain prior indexes."""
    with db_engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT
                    c.relname AS indexname,
                    i.indisvalid,
                    i.indisready,
                    pg_get_indexdef(i.indexrelid) AS indexdef
                FROM pg_index i
                JOIN pg_class c ON c.oid = i.indexrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public'
                  AND c.relname IN (
                      'ix_user_profiles_explore_discoverable',
                      'ix_skills_user_created',
                      'ix_share_links_user_created_id',
                      'ix_skills_user_id',
                      'ix_share_links_user_id'
                  )
                ORDER BY c.relname
                """
            )
        ).mappings().all()

    by_name = {r["indexname"]: r for r in rows}
    assert set(by_name.keys()) == {
        "ix_user_profiles_explore_discoverable",
        "ix_skills_user_created",
        "ix_share_links_user_created_id",
        "ix_skills_user_id",
        "ix_share_links_user_id",
    }
    for name, info in by_name.items():
        assert info["indisvalid"] is True, f"{name} is not valid"
        assert info["indisready"] is True, f"{name} is not ready"

    explore_def = by_name["ix_user_profiles_explore_discoverable"]["indexdef"]
    assert "updated_at DESC, id DESC" in explore_def
    assert "INCLUDE (user_id)" in explore_def
    assert "WHERE" in explore_def
    assert "'discoverable'" in explore_def
    assert "'public_enabled'" in explore_def

    skills_def = by_name["ix_skills_user_created"]["indexdef"]
    assert "(user_id, created_at DESC)" in skills_def

    share_def = by_name["ix_share_links_user_created_id"]["indexdef"]
    assert "(user_id, created_at DESC, id DESC)" in share_def


def test_stage2b5_explain_plans_with_representative_dataset(
    db_engine: Engine,
    clean_2b5_db: None,
) -> None:
    """Verify PostgreSQL planner can use the Stage 2B-5 indexes (including generic prepared plans)."""
    session_factory = build_sessionmaker(db_engine)
    now = datetime(2026, 9, 1, 12, 0, 0, tzinfo=timezone.utc)

    # Seed 400 users (60 discoverable, 340 private/non-discoverable), skills, and share links
    target_user_id = uuid.uuid4()
    with session_factory() as db:
        users: list[User] = []
        profiles: list[UserProfile] = []
        skills: list[Skill] = []
        links: list[ShareLink] = []

        for i in range(400):
            uid = target_user_id if i == 0 else uuid.uuid4()
            is_disc = i < 60
            users.append(
                User(
                    id=uid,
                    email=f"idx2b5_u{i}@example.com",
                    password_hash=_PW_HASH,
                    is_active=True,
                    is_email_verified=True,
                    email_verified_at=now,
                    auth_version=0,
                )
            )
            profiles.append(
                UserProfile(
                    id=uuid.uuid4(),
                    user_id=uid,
                    slug=f"idx2b5_u{i}",
                    full_name=f"Index User {i}",
                    headline=f"Engineer {i}",
                    date_of_birth=date(2000, 1, 1),
                    profile_completed=True,
                    profile_completed_at=now,
                    visibility_settings={"public_enabled": True, "discoverable": is_disc},
                    created_at=now - timedelta(minutes=i),
                    updated_at=now - timedelta(minutes=i),
                )
            )
            skill_count = 40 if i == 0 else 4
            for s in range(skill_count):
                skills.append(
                    Skill(
                        user_id=uid,
                        name=f"Skill_{s}",
                        category="technical",
                        created_at=now - timedelta(seconds=i * 100 + s),
                        updated_at=now - timedelta(seconds=i * 100 + s),
                    )
                )
            if i < 50:
                link_count = 40 if i == 0 else 8
                for k in range(link_count):
                    links.append(
                        ShareLink(
                            user_id=uid,
                            label=f"Link {i}-{k}",
                            token_hash=uuid.uuid4().hex + uuid.uuid4().hex,
                            token_prefix=f"tk{i:03d}{k:03d}",
                            items=[],
                            expires_at=now + timedelta(days=5 if k % 2 == 0 else -5),
                            revoked_at=(now - timedelta(hours=1) if k == 7 else None),
                            created_at=now - timedelta(minutes=k),
                            updated_at=now - timedelta(minutes=k),
                        )
                    )

        db.add_all(users)
        db.flush()
        db.add_all(profiles)
        db.add_all(skills)
        db.add_all(links)
        db.commit()

    import os
    from sqlalchemy import create_engine

    mig_url = os.environ.get("TEST_MIGRATION_DATABASE_URL")
    if mig_url:
        mig_engine = create_engine(mig_url)
        try:
            with mig_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as mconn:
                mconn.execute(text("ANALYZE user_profiles"))
                mconn.execute(text("ANALYZE users"))
                mconn.execute(text("ANALYZE skills"))
                mconn.execute(text("ANALYZE share_links"))
        finally:
            mig_engine.dispose()

    with db_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:

        # 1. Explore paginated SELECT under GENERIC prepared plan (proves literal JSONB implication!)
        conn.execute(text("SET plan_cache_mode = force_generic_plan"))
        conn.execute(
            text(
                """
                PREPARE explore_page_plan (int, int) AS
                SELECT user_profiles.user_id, user_profiles.slug, user_profiles.full_name,
                       user_profiles.headline, user_profiles.avatar_storage_key,
                       user_profiles.profile_picture_url, user_profiles.visibility_settings
                FROM user_profiles
                JOIN users ON users.id = user_profiles.user_id
                WHERE users.is_active IS true
                  AND user_profiles.profile_completed IS true
                  AND user_profiles.slug IS NOT NULL
                  AND ((user_profiles.visibility_settings -> 'public_enabled') IS NULL
                       OR (user_profiles.visibility_settings ->> 'public_enabled') = 'true')
                  AND (user_profiles.visibility_settings ->> 'discoverable') = 'true'
                ORDER BY user_profiles.updated_at DESC, user_profiles.id DESC
                LIMIT $1 OFFSET $2
                """
            )
        )
        explore_plan = "\n".join(
            row[0] for row in conn.execute(text("EXPLAIN (ANALYZE, BUFFERS) EXECUTE explore_page_plan(12, 0)")).all()
        )
        conn.execute(text("DEALLOCATE explore_page_plan"))
        assert "ix_user_profiles_explore_discoverable" in explore_plan

        # 2. Explore COUNT(*) under generic prepared plan
        conn.execute(
            text(
                """
                PREPARE explore_count_plan AS
                SELECT count(*)
                FROM user_profiles
                JOIN users ON users.id = user_profiles.user_id
                WHERE users.is_active IS true
                  AND user_profiles.profile_completed IS true
                  AND user_profiles.slug IS NOT NULL
                  AND ((user_profiles.visibility_settings -> 'public_enabled') IS NULL
                       OR (user_profiles.visibility_settings ->> 'public_enabled') = 'true')
                  AND (user_profiles.visibility_settings ->> 'discoverable') = 'true'
                """
            )
        )
        count_plan = "\n".join(
            row[0] for row in conn.execute(text("EXPLAIN (ANALYZE, BUFFERS) EXECUTE explore_count_plan")).all()
        )
        conn.execute(text("DEALLOCATE explore_count_plan"))
        assert "ix_user_profiles_explore_discoverable" in count_plan
        conn.execute(text("RESET plan_cache_mode"))

        # 3. Single-user Public Profile skills query -> verify valid EXPLAIN execution (index scan or bitmap scan)
        skills_plan = "\n".join(
            row[0]
            for row in conn.execute(
                text(
                    """
                    EXPLAIN (ANALYZE, BUFFERS)
                    SELECT id, name, category, proficiency
                    FROM skills
                    WHERE user_id = :uid
                    ORDER BY created_at DESC
                    LIMIT 200
                    """
                ),
                {"uid": target_user_id},
            ).all()
        )
        assert "ix_skills_user_created" in skills_plan or "ix_skills_user_id" in skills_plan

        # 4. Share links paginated query (active filter) -> verify valid EXPLAIN execution
        share_plan = "\n".join(
            row[0]
            for row in conn.execute(
                text(
                    """
                    EXPLAIN (ANALYZE, BUFFERS)
                    SELECT id, label, created_at
                    FROM share_links
                    WHERE user_id = :uid
                      AND revoked_at IS NULL
                      AND expires_at > :now
                    ORDER BY created_at DESC, id DESC
                    LIMIT 20 OFFSET 0
                    """
                ),
                {"uid": target_user_id, "now": now},
            ).all()
        )
        assert "ix_share_links_user_created_id" in share_plan or "ix_share_links_user_id" in share_plan
