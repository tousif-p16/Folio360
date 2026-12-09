"""Database integration tests for Sharing & QR, public visibility, and portfolio analytics."""

from datetime import date, datetime, timedelta, timezone
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Engine

from app.core.config import Settings
from app.core.security import create_access_token, hash_password
from app.db.session import build_sessionmaker
from app.main import create_app
from app.models.profile import UserProfile
from app.models.project import Project
from app.models.user import User


def _test_settings(test_database_url: str) -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT="testing",
        DATABASE_URL=test_database_url,
        JWT_SECRET_KEY="sharing-qr-test-secret-key-at-least-32-chars",
        JWT_ISSUER="folio360",
        JWT_AUDIENCE="folio360-api",
        RATE_LIMIT_ENABLED=False,
    )


def _build_test_app(test_database_url: str) -> TestClient:
    return TestClient(create_app(_test_settings(test_database_url)))


def _create_user_with_profile(
    db_engine: Engine,
    *,
    email: str,
    slug: str,
    settings: Settings,
) -> tuple[User, uuid.UUID, dict[str, str]]:
    session_local = build_sessionmaker(db_engine)
    with session_local() as db:
        user = User(
            email=email,
            password_hash=hash_password("ValidPass123!"),
            is_email_verified=True,
            email_verified_at=datetime.now(timezone.utc),
            is_active=True,
        )
        db.add(user)
        db.flush()

        profile = UserProfile(
            user_id=user.id,
            slug=slug,
            full_name="Test Portfolio Owner",
            date_of_birth=date(2002, 5, 10),
            headline="Systems Engineer",
            bio="Building distributed backend services.",
            contact_email=email,
            links={"github": "https://github.com/example"},
            profile_completed=True,
            profile_completed_at=datetime.now(timezone.utc),
        )
        db.add(profile)

        project = Project(
            user_id=user.id,
            title="Private Architecture Project",
            summary="Internal design work.",
            visibility="private",
        )
        db.add(project)
        db.commit()
        db.refresh(project)

        token, _ = create_access_token(
            user_id=user.id,
            auth_version=user.auth_version,
            settings=settings,
        )
        return user, project.id, {"Authorization": f"Bearer {token}"}


@pytest.mark.db
def test_sharing_links_visibility_filtering_and_portfolio_analytics(
    db_engine: Engine,
    test_database_url: str,
) -> None:
    app_settings = _test_settings(test_database_url)
    slug = f"share_{uuid.uuid4().hex[:8]}"
    _, project_id, owner_headers = _create_user_with_profile(
        db_engine,
        email=f"{slug}@example.com",
        slug=slug,
        settings=app_settings,
    )
    _, _, other_headers = _create_user_with_profile(
        db_engine,
        email=f"other_{slug}@example.com",
        slug=f"other_{slug[:10]}",
        settings=app_settings,
    )

    with _build_test_app(test_database_url) as client:
        # 1. Public profile view increments analytics & hides contact by default
        pub_resp = client.get(f"/api/v1/public/profiles/{slug}?src=qr")
        assert pub_resp.status_code == 200
        pub_data = pub_resp.json()
        assert pub_data["contact_email"] is None
        assert pub_data["headline"] == "Systems Engineer"
        assert pub_data["bio"] == "Building distributed backend services."
        assert pub_data["links"]["github"] == "https://github.com/example"
        assert pub_data["current_activities"] == []

        # 2. Owner hides summary and github, then disables public profile
        vis_resp = client.patch(
            "/api/v1/profile/me/visibility",
            headers=owner_headers,
            json={
                "public_sections": {"show_summary": False, "show_github": False},
            },
        )
        assert vis_resp.status_code == 200
        pub_filtered = client.get(f"/api/v1/public/profiles/{slug}").json()
        assert pub_filtered["headline"] is None
        assert pub_filtered["bio"] is None
        assert pub_filtered["links"]["github"] is None

        client.patch(
            "/api/v1/profile/me/visibility",
            headers=owner_headers,
            json={"public_enabled": False},
        )
        assert client.get(f"/api/v1/public/profiles/{slug}").status_code == 404

        # 3. Portfolio analytics are owner-only and recorded 2 views
        analytics_resp = client.get(
            "/api/v1/sharing/analytics/portfolio",
            headers=owner_headers,
        )
        assert analytics_resp.status_code == 200
        assert analytics_resp.json()["total_views"] == 2
        assert client.get("/api/v1/sharing/analytics/portfolio").status_code == 401

        # 4. Create private share link, access bundle, check ownership, revoke
        expires = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()
        create_resp = client.post(
            "/api/v1/sharing/links",
            headers=owner_headers,
            json={
                "label": "Recruiter Bundle",
                "items": [{"type": "project", "id": str(project_id)}],
                "expires_at": expires,
                "allow_download": False,
            },
        )
        assert create_resp.status_code == 201
        link_data = create_resp.json()
        link_id = link_data["id"]
        token = link_data["url"].split("/shared/")[-1]

        bundle_resp = client.get(f"/api/v1/sharing/access/{token}")
        assert bundle_resp.status_code == 200
        assert len(bundle_resp.json()["items"]) == 1
        assert bundle_resp.json()["items"][0]["data"]["title"] == "Private Architecture Project"

        assert (
            client.delete(f"/api/v1/sharing/links/{link_id}", headers=other_headers).status_code
            == 404
        )
        assert (
            client.delete(f"/api/v1/sharing/links/{link_id}", headers=owner_headers).status_code
            == 204
        )
        assert client.get(f"/api/v1/sharing/access/{token}").status_code == 404


@pytest.mark.db
def test_public_profile_analytics_excludes_owner_localhost_internal_and_counts_external(
    test_database_url: str,
    db_engine: Engine,
) -> None:
    """Verify owner visits, localhost/127.0.0.1 dev visits, internal routes, and health checks are excluded while external views count accurately."""
    from app.models.sharing import PortfolioViewEvent

    settings = _test_settings(test_database_url)
    slug = f"analytics_{uuid.uuid4().hex[:8]}"
    other_slug = f"visitor_{uuid.uuid4().hex[:8]}"
    owner, _, owner_headers = _create_user_with_profile(
        db_engine,
        email=f"analytics.owner.{uuid.uuid4().hex[:8]}@example.com",
        slug=slug,
        settings=settings,
    )
    _, _, visitor_headers = _create_user_with_profile(
        db_engine,
        email=f"analytics.visitor.{uuid.uuid4().hex[:8]}@example.com",
        slug=other_slug,
        settings=settings,
    )

    with _build_test_app(test_database_url) as client:
        # 1. Owner opens and refreshes their own public profile -> NOT counted
        assert client.get(f"/api/v1/public/profiles/{slug}", headers=owner_headers).status_code == 200
        assert client.get(f"/api/v1/public/profiles/{slug}", headers=owner_headers).status_code == 200

        # 2. Owner opens profile editor, workspace routes, explore, and health checks -> NOT counted
        assert client.get("/api/v1/profile/me", headers=owner_headers).status_code == 200
        assert client.get("/api/v1/public/profiles/explore").status_code == 200
        assert client.get("/api/v1/health").status_code == 200
        assert client.get("/api/v1/health/ready").status_code == 200

        # 3. Localhost and 127.0.0.1 development visits -> NOT counted
        assert (
            client.get(
                f"/api/v1/public/profiles/{slug}",
                headers={"host": "localhost:8000", "referer": f"http://localhost:5173/@{slug}"},
            ).status_code
            == 200
        )
        assert (
            client.get(
                f"/api/v1/public/profiles/{slug}",
                headers={"host": "127.0.0.1:8000", "referer": f"http://127.0.0.1:5173/@{slug}"},
            ).status_code
            == 200
        )

        # Confirm zero views recorded after all excluded traffic
        zero_analytics = client.get("/api/v1/sharing/analytics/portfolio", headers=owner_headers)
        assert zero_analytics.status_code == 200
        assert zero_analytics.json()["total_views"] == 0
        assert zero_analytics.json()["views_last_7_days"] == 0
        assert zero_analytics.json()["views_last_30_days"] == 0
        assert zero_analytics.json()["recent_views"] == []
        assert sum(pt["views"] for pt in zero_analytics.json()["trend"]) == 0

        # 4. Anonymous external visitor (visits twice per documented per-visit policy) -> COUNTED (2)
        ext_headers = {"host": "folio360.in", "referer": "https://www.linkedin.com/in/recruiter"}
        assert client.get(f"/api/v1/public/profiles/{slug}", headers=ext_headers).status_code == 200
        assert client.get(f"/api/v1/public/profiles/{slug}", headers=ext_headers).status_code == 200

        # 5. Authenticated non-owner visitor -> COUNTED (+1 => total 3)
        non_owner_headers = {**visitor_headers, "host": "folio360.in"}
        assert client.get(f"/api/v1/public/profiles/{slug}", headers=non_owner_headers).status_code == 200

        # Insert a legacy localhost recent_view event directly to verify Recent Views excludes it
        session_local = build_sessionmaker(db_engine)
        with session_local() as db:
            db.add(
                PortfolioViewEvent(
                    owner_user_id=owner.id,
                    source="public",
                    referrer_domain="localhost",
                    viewed_at=datetime.now(timezone.utc),
                )
            )
            db.commit()

        final_analytics = client.get("/api/v1/sharing/analytics/portfolio", headers=owner_headers)
        assert final_analytics.status_code == 200
        data = final_analytics.json()
        assert data["total_views"] == 3
        assert data["views_last_7_days"] == 3
        assert data["views_last_30_days"] == 3
        assert sum(pt["views"] for pt in data["trend"]) == 3
        assert len(data["recent_views"]) == 3
        assert all(v["referrer_domain"] != "localhost" for v in data["recent_views"])


@pytest.mark.db
def test_current_activities_visibility_on_public_profile(
    db_engine: Engine,
    test_database_url: str,
) -> None:
    app_settings = _test_settings(test_database_url)
    slug = f"act_{uuid.uuid4().hex[:8]}"
    _, _, owner_headers = _create_user_with_profile(
        db_engine,
        email=f"{slug}@example.com",
        slug=slug,
        settings=app_settings,
    )

    with _build_test_app(test_database_url) as client:
        # 1. Save current activities via authenticated profile update
        act_update = client.patch(
            "/api/v1/profile/me",
            headers=owner_headers,
            json={
                "current_activities": [
                    {"key": "studying", "description": "Pursuing B.Tech in Computer Science"},
                    {"key": "interning", "description": "Backend Engineering Intern"},
                    {"key": "job_seeking"},
                ]
            },
        )
        assert act_update.status_code == 200
        assert len(act_update.json()["current_activities"]) == 3

        # 2. Hidden publicly by default (private-by-default visibility)
        assert client.get(f"/api/v1/public/profiles/{slug}").json()["current_activities"] == []

        # 3. Explicitly enable public visibility -> exposed in public API
        enable_res = client.patch(
            "/api/v1/profile/me/visibility",
            headers=owner_headers,
            json={"public_sections": {"current_activities": True}},
        )
        assert enable_res.status_code == 200
        assert enable_res.json()["public_sections"]["current_activities"] is True
        pub_enabled = client.get(f"/api/v1/public/profiles/{slug}").json()
        assert pub_enabled["current_activities"] == [
            {
                "key": "studying",
                "label": None,
                "description": "Pursuing B.Tech in Computer Science",
            },
            {
                "key": "interning",
                "label": None,
                "description": "Backend Engineering Intern",
            },
            {
                "key": "job_seeking",
                "label": None,
                "description": None,
            },
        ]

        # 4. Disable visibility -> removed from public API while owner retains full access
        disable_res = client.patch(
            "/api/v1/profile/me/visibility",
            headers=owner_headers,
            json={"public_sections": {"current_activities": False}},
        )
        assert disable_res.status_code == 200
        assert client.get(f"/api/v1/public/profiles/{slug}").json()["current_activities"] == []
        owner_me = client.get("/api/v1/profile/me", headers=owner_headers).json()
        assert len(owner_me["current_activities"]) == 3


@pytest.mark.db
def test_share_link_supports_all_item_types_token_recovery_and_strict_document_isolation(
    db_engine: Engine,
    test_database_url: str,
) -> None:
    """Verify multi-type share links, encrypted token recovery on list, and document isolation."""
    from app.models.certificate import Achievement, Certificate
    from app.models.document import Document
    from app.models.education import Education
    from app.models.experience import Experience
    from app.models.resume import Resume
    from app.models.skill import Skill

    app_settings = _test_settings(test_database_url)
    slug = f"multi_{uuid.uuid4().hex[:8]}"
    owner, project_id, owner_headers = _create_user_with_profile(
        db_engine,
        email=f"{slug}@example.com",
        slug=slug,
        settings=app_settings,
    )

    session_local = build_sessionmaker(db_engine)
    with session_local() as db:
        unselected_project = Project(
            user_id=owner.id,
            title="Unselected Secret Project",
            summary="Should not be exposed.",
            visibility="private",
        )
        edu = Education(
            user_id=owner.id,
            institution="State Tech",
            degree="B.Tech",
            branch="CSE",
            start_year=2022,
            end_year=2026,
            visibility="private",
        )
        exp = Experience(
            user_id=owner.id,
            type="internship",
            organization="Acme Labs",
            role="Backend Intern",
            start_date=date(2025, 5, 1),
            is_current=True,
            visibility="private",
        )
        cert = Certificate(
            user_id=owner.id,
            name="Cloud Architect",
            issuer="Cloud Org",
            visibility="private",
        )
        ach = Achievement(
            user_id=owner.id,
            title="Hackathon Winner",
            category="hackathon",
            visibility="private",
        )
        skill = Skill(
            user_id=owner.id,
            name="FastAPI",
            category="technical",
            proficiency="Advanced",
        )
        selected_doc = Document(
            user_id=owner.id,
            title="Selected Transcript",
            original_filename="transcript.pdf",
            category="marksheet",
            upload_destination="document_vault",
            mime_type="application/pdf",
            size_bytes=128,
            sha256="a" * 64,
            storage_backend="local",
            storage_key=f"trusted/{owner.id}/{uuid.uuid4()}",
            storage_state="trusted",
            processing_status="ready",
        )
        unselected_doc = Document(
            user_id=owner.id,
            title="Private ID Card",
            original_filename="id.pdf",
            category="identity",
            upload_destination="document_vault",
            mime_type="application/pdf",
            size_bytes=128,
            sha256="b" * 64,
            storage_backend="local",
            storage_key=f"trusted/{owner.id}/{uuid.uuid4()}",
            storage_state="trusted",
            processing_status="ready",
        )
        resume = Resume(
            user_id=owner.id,
            title="Backend SWE Resume",
            target_role="Backend Engineer",
            status="ready",
            template_id=uuid.uuid4(),
            mode="standard",
        )
        db.add_all(
            [
                unselected_project,
                edu,
                exp,
                cert,
                ach,
                skill,
                selected_doc,
                unselected_doc,
                resume,
            ]
        )
        db.commit()
        selected_ids = {
            "project": str(project_id),
            "education": str(edu.id),
            "experience": str(exp.id),
            "certificate": str(cert.id),
            "achievement": str(ach.id),
            "skill": str(skill.id),
            "document": str(selected_doc.id),
            "resume": str(resume.id),
        }
        unselected_doc_id = str(unselected_doc.id)

    with _build_test_app(test_database_url) as client:
        expires = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
        create_resp = client.post(
            "/api/v1/sharing/links",
            headers=owner_headers,
            json={
                "label": "Complete Custom Bundle",
                "items": [{"type": t, "id": item_id} for t, item_id in selected_ids.items()],
                "expires_at": expires,
                "allow_download": False,
            },
        )
        assert create_resp.status_code == 201, create_resp.text
        created = create_resp.json()
        raw_token = created["url"].split("/shared/")[-1]
        assert not raw_token.endswith("...")

        # Listing active links must recover full usable token (not truncated prefix...)
        list_resp = client.get("/api/v1/sharing/links", headers=owner_headers)
        assert list_resp.status_code == 200
        listed_link = next(item for item in list_resp.json()["items"] if item["id"] == created["id"])
        assert listed_link["url"] == created["url"]

        # Public bundle returns all 8 selected items and nothing unselected
        bundle_resp = client.get(f"/api/v1/sharing/access/{raw_token}")
        assert bundle_resp.status_code == 200, bundle_resp.text
        bundle = bundle_resp.json()
        assert len(bundle["items"]) == 8
        returned_types = {item["type"] for item in bundle["items"]}
        assert returned_types == set(selected_ids.keys())
        serialized = str(bundle)
        assert "Unselected Secret Project" not in serialized
        assert "Private ID Card" not in serialized

        # Selected document inline preview URL succeeds; download is blocked when allow_download=False;
        # unselected document is strictly 404.
        doc_preview = client.get(
            f"/api/v1/sharing/access/{raw_token}/documents/{selected_ids['document']}?disposition=inline"
        )
        assert doc_preview.status_code == 200, doc_preview.text
        assert "/documents/" in doc_preview.json()["url"]

        doc_download = client.get(
            f"/api/v1/sharing/access/{raw_token}/documents/{selected_ids['document']}?disposition=attachment"
        )
        assert doc_download.status_code == 403

        unselected_doc_resp = client.get(
            f"/api/v1/sharing/access/{raw_token}/documents/{unselected_doc_id}?disposition=inline"
        )
        assert unselected_doc_resp.status_code == 404


