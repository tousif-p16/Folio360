"""Database integration tests for Resume Studio routes and ownership isolation."""

import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Engine

from app.core.config import Settings
from app.core.security import create_access_token, hash_password
from app.db.session import build_sessionmaker
from app.main import create_app
from app.models.user import User
from app.services.resume_service import RESUME_TEMPLATES


def _build_test_app(test_database_url: str) -> TestClient:
    settings = Settings(
        ENVIRONMENT="development",
        DATABASE_URL=test_database_url,
        JWT_SECRET_KEY="resume-studio-test-secret-key-at-least-32-chars",
        RATE_LIMIT_ENABLED=False,
    )
    return TestClient(create_app(settings))


def _create_verified_user(db_engine: Engine, *, email: str) -> tuple[User, dict[str, str]]:
    session_local = build_sessionmaker(db_engine)
    with session_local() as db:
        user = User(
            email=email,
            password_hash=hash_password("ValidPass123!"),
            is_verified=True,
            is_active=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        token = create_access_token(
            user_id=user.id,
            auth_version=user.auth_version,
            settings=Settings(
                ENVIRONMENT="development",
                JWT_SECRET_KEY="resume-studio-test-secret-key-at-least-32-chars",
            ),
        )
        return user, {"Authorization": f"Bearer {token}"}


@pytest.mark.db
def test_resume_crud_duplicate_config_preview_and_ownership(
    db_engine: Engine,
    test_database_url: str,
) -> None:
    _, owner_headers = _create_verified_user(
        db_engine, email=f"resume_owner_{uuid.uuid4().hex[:8]}@example.com"
    )
    _, other_headers = _create_verified_user(
        db_engine, email=f"resume_other_{uuid.uuid4().hex[:8]}@example.com"
    )

    with _build_test_app(test_database_url) as client:
        # 1. List templates
        tpl_resp = client.get("/api/v1/resumes/templates", headers=owner_headers)
        assert tpl_resp.status_code == 200
        assert len(tpl_resp.json()["items"]) == 4

        # 2. Create resume
        create_resp = client.post(
            "/api/v1/resumes",
            headers=owner_headers,
            json={
                "title": "Backend Engineer CV",
                "template_id": str(RESUME_TEMPLATES[0].id),
                "summary": "Building reliable systems.",
                "sections": [
                    {"type": "summary", "enabled": True, "order": 0, "item_ids": []},
                    {"type": "projects", "enabled": True, "order": 1, "item_ids": []},
                ],
                "custom_sections": [
                    {
                        "title": "Publications",
                        "enabled": True,
                        "order": 2,
                        "items": [{"title": "Paper A", "bullets": ["Point 1"]}],
                    }
                ],
            },
        )
        assert create_resp.status_code == 201
        created = create_resp.json()
        resume_id = created["id"]
        assert created["title"] == "Backend Engineer CV"
        assert len(created["custom_sections"]) == 1

        # 3. Other user cannot access or mutate
        assert client.get(f"/api/v1/resumes/{resume_id}", headers=other_headers).status_code == 404
        assert (
            client.patch(
                f"/api/v1/resumes/{resume_id}",
                headers=other_headers,
                json={"title": "Hacked"},
            ).status_code
            == 404
        )
        assert client.delete(f"/api/v1/resumes/{resume_id}", headers=other_headers).status_code == 404

        # 4. Update & config update
        patch_resp = client.patch(
            f"/api/v1/resumes/{resume_id}",
            headers=owner_headers,
            json={"title": "Staff Engineer CV"},
        )
        assert patch_resp.status_code == 200
        assert patch_resp.json()["title"] == "Staff Engineer CV"

        cfg_resp = client.patch(
            f"/api/v1/resumes/{resume_id}/config",
            headers=owner_headers,
            json={"template_id": str(RESUME_TEMPLATES[1].id)},
        )
        assert cfg_resp.status_code == 200
        assert cfg_resp.json()["template_id"] == str(RESUME_TEMPLATES[1].id)

        # 5. Preview & PDF timestamp
        preview_resp = client.post(
            f"/api/v1/resumes/{resume_id}/preview",
            headers=owner_headers,
        )
        assert preview_resp.status_code == 200
        assert "Building reliable systems." in preview_resp.json()["html"]

        pdf_resp = client.post(
            f"/api/v1/resumes/{resume_id}/generate-pdf",
            headers=owner_headers,
        )
        assert pdf_resp.status_code == 200
        assert pdf_resp.json()["generated_at"] is not None

        # 6. Duplicate & delete
        dup_resp = client.post(
            f"/api/v1/resumes/{resume_id}/duplicate",
            headers=owner_headers,
        )
        assert dup_resp.status_code == 201
        dup_id = dup_resp.json()["id"]
        assert dup_id != resume_id
        assert "(Copy)" in dup_resp.json()["title"]

        list_resp = client.get("/api/v1/resumes", headers=owner_headers)
        assert list_resp.status_code == 200
        assert list_resp.json()["total"] == 2

        assert client.delete(f"/api/v1/resumes/{dup_id}", headers=owner_headers).status_code == 204
        assert client.delete(f"/api/v1/resumes/{resume_id}", headers=owner_headers).status_code == 204
