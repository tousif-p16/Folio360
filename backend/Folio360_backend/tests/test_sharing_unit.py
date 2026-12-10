"""Unit tests for Sharing & QR schemas and privacy helpers."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import uuid

from fastapi import Response
import pytest
from pydantic import ValidationError
from starlette.requests import Request

from app.api.routes.public import get_public_profile, router as public_router
from app.core.config import Settings
from app.schemas.profile import PublicSettingsResponse
from app.schemas.public import PublicProfileCard, PublicProfileExploreResponse, PublicProfileResponse
from app.schemas.sharing import ShareItemInput, ShareLinkCreateRequest
from app.services.profile_service import resolve_visibility_settings
from app.services.sharing_service import (
    MAX_RECENT_VIEW_EVENTS,
    extract_referrer_domain,
    is_loopback_host,
    prune_recent_portfolio_views,
    should_record_portfolio_view,
)


def test_share_link_accepts_all_supported_item_types_and_rejects_unknown() -> None:
    for item_type in (
        "education",
        "certificate",
        "project",
        "experience",
        "achievement",
        "skill",
        "document",
        "resume",
    ):
        parsed = ShareItemInput(type=item_type, id=uuid.uuid4())  # type: ignore[arg-type]
        assert parsed.type == item_type

    with pytest.raises(ValidationError):
        ShareItemInput(type="unknown_type", id=uuid.uuid4())  # type: ignore[arg-type]


def test_share_link_rejects_blank_label() -> None:
    with pytest.raises(ValidationError):
        ShareLinkCreateRequest(
            label="   ",
            items=[],
            expires_at=datetime.now(timezone.utc) + timedelta(days=7),
        )


def test_visibility_defaults_keep_contact_private_and_sections_safe() -> None:
    resolved = resolve_visibility_settings(None)
    model = PublicSettingsResponse(**resolved)
    assert model.public_contact.show_email is False
    assert model.public_contact.show_phone is False
    assert model.public_contact.show_location is False
    assert model.public_sections.show_photo is True
    assert model.public_sections.show_summary is True
    assert model.public_sections.show_github is True
    assert model.public_sections.current_activities is False


def test_extract_referrer_domain_strips_path_and_query() -> None:
    assert (
        extract_referrer_domain("https://www.linkedin.com/in/example?trk=123")
        == "www.linkedin.com"
    )
    assert extract_referrer_domain(None) is None


def test_recent_view_limit_and_pruning_helper() -> None:
    assert MAX_RECENT_VIEW_EVENTS == 10

    class _ScalarListResult:
        def __init__(self, ids: list[uuid.UUID]) -> None:
            self._ids = ids

        def scalars(self) -> "_ScalarListResult":
            return self

        def all(self) -> list[uuid.UUID]:
            return self._ids

    class _FakeDb:
        def __init__(self, stale_ids: list[uuid.UUID]) -> None:
            self._stale_ids = stale_ids
            self.executed: list[object] = []

        def execute(self, stmt: object) -> _ScalarListResult:
            self.executed.append(stmt)
            return _ScalarListResult(self._stale_ids if len(self.executed) == 1 else [])

    stale = [uuid.uuid4(), uuid.uuid4()]
    db = _FakeDb(stale)
    pruned = prune_recent_portfolio_views(db, owner_user_id=uuid.uuid4())  # type: ignore[arg-type]
    assert pruned == 2
    assert len(db.executed) == 2

    empty_db = _FakeDb([])
    assert prune_recent_portfolio_views(empty_db, owner_user_id=uuid.uuid4()) == 0  # type: ignore[arg-type]
    assert len(empty_db.executed) == 1


def test_public_explore_route_precedes_slug_route_and_includes_academic_fields() -> None:
    paths = [getattr(route, "path", None) for route in public_router.routes]
    explore_idx = paths.index("/public/profiles/explore")
    slug_idx = paths.index("/public/profiles/{slug}")
    assert explore_idx < slug_idx

    card = PublicProfileCard(
        slug="alex_mercer",
        full_name="Alex Mercer",
        headline="CSE Student",
        top_skills=["Python"],
    )
    explore = PublicProfileExploreResponse(
        items=[card],
        page=1,
        page_size=4,
        total=1,
        total_pages=1,
        has_next=False,
    )
    assert explore.items[0].slug == "alex_mercer"
    assert explore.items[0].top_skills == ["Python"]
    for field in ("college", "department", "academic_year", "graduation_year"):
        assert field in PublicProfileResponse.model_fields


def test_loopback_host_detection_and_view_filtering_rules() -> None:
    owner_id = uuid.uuid4()
    other_id = uuid.uuid4()

    for loopback in ("localhost", "localhost:5173", "app.localhost", "127.0.0.1", "127.0.0.1:8000", "::1", "[::1]:8000", "0.0.0.0"):
        assert is_loopback_host(loopback) is True

    for public_host in ("folio360.in", "www.linkedin.com", "203.0.113.10", None, ""):
        assert is_loopback_host(public_host) is False

    # Owner visits are excluded
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            viewer_user_id=owner_id,
            request_host="folio360.in",
            client_ip="203.0.113.10",
        )
        is False
    )

    # Localhost / loopback Host, Referer, Origin, or client_ip are excluded
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            request_host="localhost:8000",
        )
        is False
    )
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            request_host="127.0.0.1:8000",
        )
        is False
    )
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            request_host="folio360.in",
            referer_header="http://localhost:5173/@prajwal",
        )
        is False
    )
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            request_host="folio360.in",
            origin_header="http://127.0.0.1:5173",
        )
        is False
    )
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            request_host="folio360.in",
            client_ip="127.0.0.1",
        )
        is False
    )
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            request_host="folio360.in",
            purpose_header="prefetch",
        )
        is False
    )

    # Anonymous external visitor and authenticated non-owner visitor are counted
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            viewer_user_id=None,
            request_host="folio360.in",
            referer_header="https://www.linkedin.com/in/recruiter",
            client_ip="203.0.113.10",
        )
        is True
    )
    assert (
        should_record_portfolio_view(
            owner_user_id=owner_id,
            viewer_user_id=other_id,
            request_host="folio360.in",
            client_ip="203.0.113.11",
        )
        is True
    )


def test_get_public_profile_hides_headline_and_bio_when_show_summary_disabled() -> None:
    fake_profile = SimpleNamespace(
        user_id=uuid.uuid4(),
        slug="priya_nair",
        full_name="Dr. Priya Nair",
        headline="Clinical Researcher",
        bio="Translational medicine lead.",
        profile_picture_url=None,
        avatar_storage_key=None,
        college=None,
        department=None,
        academic_year=None,
        graduation_year=None,
        location="Bengaluru",
        contact_email="priya@example.org",
        phone="+91-9999999999",
        website=None,
        links={},
        interests=["Hidden"],
        profile_completed=True,
        visibility_settings={
            "public_enabled": True,
            "public_sections": {
                "show_summary": False,
                "education": False,
                "academics_cgpa": False,
                "projects": False,
                "skills": False,
                "certificates": False,
                "experience": False,
                "achievements": False,
            },
            "public_contact": {
                "show_email": False,
                "show_phone": False,
                "show_location": False,
            },
        },
    )

    class _FakeExecResult:
        def scalar_one_or_none(self) -> object:
            return fake_profile

        def scalars(self) -> object:
            return SimpleNamespace(all=lambda: [])

    class _FakeDb:
        def execute(self, _stmt: object) -> _FakeExecResult:
            return _FakeExecResult()

    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/v1/public/profiles/priya_nair",
            "headers": [(b"host", b"localhost:8000")],
            "client": ("127.0.0.1", 12345),
        }
    )
    response = Response()
    payload = get_public_profile(
        slug="priya_nair",
        request=request,
        response=response,
        src=None,
        viewer=None,
        db=_FakeDb(),  # type: ignore[arg-type]
        settings=Settings(),
    )

    assert response.headers["Cache-Control"] == "no-store"
    assert payload.headline is None
    assert payload.bio is None
    assert payload.location is None
    assert payload.contact_email is None
    assert payload.phone is None
    assert payload.current_activities == []


def test_get_public_profile_current_activities_privacy_and_opt_in() -> None:
    profile_id = uuid.uuid4()
    user_id = uuid.uuid4()
    saved_activities = [
        SimpleNamespace(
            activity_key="studying",
            custom_label=None,
            description="Pursuing B.Tech in Computer Science",
            display_order=0,
        ),
        SimpleNamespace(
            activity_key="interning",
            custom_label=None,
            description="Backend Engineering Intern",
            display_order=1,
        ),
        SimpleNamespace(
            activity_key="job_seeking",
            custom_label=None,
            description=None,
            display_order=2,
        ),
    ]

    def _make_profile(vis_settings: dict[str, object] | None) -> SimpleNamespace:
        return SimpleNamespace(
            id=profile_id,
            user_id=user_id,
            slug="activity_user",
            full_name="Aarav Sharma",
            headline="CS Student",
            bio="Building backend systems.",
            profile_picture_url=None,
            avatar_storage_key=None,
            college=None,
            department=None,
            academic_year=None,
            graduation_year=None,
            location=None,
            contact_email=None,
            phone=None,
            website=None,
            links={},
            interests=[],
            profile_completed=True,
            visibility_settings=vis_settings,
        )

    class _FakeDb:
        def __init__(self, prof: SimpleNamespace) -> None:
            self.prof = prof
            self.calls = 0
            self.activity_calls = 0

        def execute(self, stmt: object) -> object:
            self.calls += 1
            if self.calls == 1:
                return SimpleNamespace(scalar_one_or_none=lambda: self.prof)
            if "user_profile_activities" in str(stmt):
                self.activity_calls += 1
                return SimpleNamespace(
                    all=lambda: saved_activities,
                    scalars=lambda: SimpleNamespace(all=lambda: saved_activities),
                )
            return SimpleNamespace(
                all=lambda: [],
                scalars=lambda: SimpleNamespace(all=lambda: []),
            )

    def _make_request() -> Request:
        return Request(
            {
                "type": "http",
                "method": "GET",
                "path": "/api/v1/public/profiles/activity_user",
                "headers": [(b"host", b"localhost:8000")],
                "client": ("127.0.0.1", 12345),
            }
        )

    # 1. Existing user with no visibility_settings -> activities default to private
    db_default = _FakeDb(_make_profile(None))
    payload_default = get_public_profile(
        slug="activity_user",
        request=_make_request(),
        response=Response(),
        src=None,
        viewer=None,
        db=db_default,  # type: ignore[arg-type]
        settings=Settings(),
    )
    assert payload_default.current_activities == []

    # 2. Explicitly disabled -> activities hidden
    db_hidden = _FakeDb(
        _make_profile(
            {
                "public_enabled": True,
                "public_sections": {
                    "education": False,
                    "academics_cgpa": False,
                    "projects": False,
                    "skills": False,
                    "certificates": False,
                    "experience": False,
                    "achievements": False,
                    "current_activities": False,
                },
            }
        )
    )
    payload_hidden = get_public_profile(
        slug="activity_user",
        request=_make_request(),
        response=Response(),
        src=None,
        viewer=None,
        db=db_hidden,  # type: ignore[arg-type]
        settings=Settings(),
    )
    assert payload_hidden.current_activities == []
    assert db_hidden.activity_calls == 0  # No DB query issued for hidden activities

    # 3. Explicitly enabled -> ordered activities with optional descriptions exposed
    db_enabled = _FakeDb(
        _make_profile(
            {
                "public_enabled": True,
                "public_sections": {
                    "education": False,
                    "academics_cgpa": False,
                    "projects": False,
                    "skills": False,
                    "certificates": False,
                    "experience": False,
                    "achievements": False,
                    "current_activities": True,
                },
            }
        )
    )
    payload_enabled = get_public_profile(
        slug="activity_user",
        request=_make_request(),
        response=Response(),
        src=None,
        viewer=None,
        db=db_enabled,  # type: ignore[arg-type]
        settings=Settings(),
    )
    assert [a.model_dump() for a in payload_enabled.current_activities] == [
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


def test_get_public_profile_is_owner_uses_stable_user_ids() -> None:
    owner_id = uuid.uuid4()
    other_id = uuid.uuid4()
    profile = SimpleNamespace(
        id=uuid.uuid4(),
        user_id=owner_id,
        slug="dfdbdjfkdjf",
        full_name="Account Owner",
        headline="Engineer",
        bio=None,
        profile_picture_url=None,
        avatar_storage_key=None,
        college=None,
        department=None,
        academic_year=None,
        graduation_year=None,
        location=None,
        contact_email=None,
        phone=None,
        website=None,
        links={},
        interests=[],
        profile_completed=True,
        visibility_settings={
            "public_enabled": True,
            "public_sections": {
                "education": False,
                "academics_cgpa": False,
                "projects": False,
                "skills": False,
                "certificates": False,
                "experience": False,
                "achievements": False,
                "current_activities": False,
            },
        },
    )

    class _FakeDb:
        def execute(self, _stmt: object) -> object:
            return SimpleNamespace(
                scalar_one_or_none=lambda: profile,
                scalars=lambda: SimpleNamespace(all=lambda: []),
            )

    def _req() -> Request:
        return Request(
            {
                "type": "http",
                "method": "GET",
                "path": "/api/v1/public/profiles/dfdbdjfkdjf",
                "headers": [(b"host", b"localhost:8000")],
                "client": ("127.0.0.1", 12345),
            }
        )

    # 1. Anonymous visitor -> is_owner=False
    anon = get_public_profile(
        slug="dfdbdjfkdjf",
        request=_req(),
        response=Response(),
        src=None,
        viewer=None,
        db=_FakeDb(),  # type: ignore[arg-type]
        settings=Settings(),
    )
    assert anon.is_owner is False

    # 2. Different authenticated user -> is_owner=False
    other = get_public_profile(
        slug="dfdbdjfkdjf",
        request=_req(),
        response=Response(),
        src=None,
        viewer=SimpleNamespace(id=other_id),  # type: ignore[arg-type]
        db=_FakeDb(),  # type: ignore[arg-type]
        settings=Settings(),
    )
    assert other.is_owner is False

    # 3. Authenticated owner (stable user_id match) -> is_owner=True
    owner = get_public_profile(
        slug="dfdbdjfkdjf",
        request=_req(),
        response=Response(),
        src=None,
        viewer=SimpleNamespace(id=owner_id),  # type: ignore[arg-type]
        db=_FakeDb(),  # type: ignore[arg-type]
        settings=Settings(),
    )
    assert owner.is_owner is True

