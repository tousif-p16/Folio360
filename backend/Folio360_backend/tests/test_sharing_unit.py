"""Unit tests for Sharing & QR schemas and privacy helpers."""

from datetime import datetime, timedelta, timezone
import uuid

import pytest
from pydantic import ValidationError

from app.api.routes.public import router as public_router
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


def test_share_link_rejects_document_type() -> None:
    with pytest.raises(ValidationError):
        ShareItemInput(type="document", id=uuid.uuid4())  # type: ignore[arg-type]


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
