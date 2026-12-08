"""Owner-scoped Overview dashboard aggregation service."""

from datetime import datetime, timedelta, timezone
from typing import Any
import uuid

from sqlalchemy import String, and_, func, literal, not_, or_, select, union_all
from sqlalchemy.orm import Session, selectinload

from app.models.certificate import Achievement, Certificate
from app.models.document import Document
from app.models.document_analysis import DocumentAnalysis
from app.models.education import Education
from app.models.experience import Experience
from app.models.profile import UserProfile
from app.models.project import Project
from app.models.skill import Skill
from app.models.user import User
from app.schemas.analytics import (
    ActivityVerb,
    DashboardActivityEvent,
    DashboardCompleteness,
    DashboardContinueItem,
    DashboardCounts,
    DashboardSummaryResponse,
)

_MAX_CONTINUE_ITEMS = 4
_MAX_RECENT_ACTIVITY = 8
_UPDATE_THRESHOLD = timedelta(seconds=1)


def _normalize_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _resolve_first_name(profile: UserProfile | None, user: User) -> str:
    if profile is not None and profile.full_name:
        cleaned = profile.full_name.strip()
        if cleaned:
            return cleaned.split()[0]
    if profile is not None and profile.slug:
        cleaned_slug = profile.slug.strip()
        if cleaned_slug:
            return cleaned_slug
    local_part = user.email.split("@", 1)[0].strip() if user.email else ""
    return local_part or "there"


def _fetch_dashboard_counts(db: Session, *, user_id: uuid.UUID) -> dict[str, int]:
    """Fetch all portfolio entity counts and pending document reviews in one SQL round-trip."""
    unstarted_ai_sort_only = and_(
        DocumentAnalysis.status == "pending",
        DocumentAnalysis.attempts == 0,
        DocumentAnalysis.extracted_data.is_(None),
        DocumentAnalysis.ai_sort_status.is_not(None),
        DocumentAnalysis.provider_name == "none",
    )
    pending_analysis_doc_ids = select(DocumentAnalysis.document_id).where(
        DocumentAnalysis.user_id == user_id,
        DocumentAnalysis.status.in_(("pending", "processing")),
        not_(unstarted_ai_sort_only),
    )
    row = db.execute(
        select(
            select(func.count()).select_from(Project).where(Project.user_id == user_id).scalar_subquery().label("projects"),
            select(func.count()).select_from(Skill).where(Skill.user_id == user_id).scalar_subquery().label("skills"),
            select(func.count()).select_from(Certificate).where(Certificate.user_id == user_id).scalar_subquery().label("certificates"),
            select(func.count()).select_from(Achievement).where(Achievement.user_id == user_id).scalar_subquery().label("achievements"),
            select(func.count()).select_from(Experience).where(Experience.user_id == user_id).scalar_subquery().label("experience"),
            select(func.count()).select_from(Document).where(
                Document.user_id == user_id,
                Document.is_deleted.is_(False),
            ).scalar_subquery().label("documents"),
            select(func.count()).select_from(Education).where(Education.user_id == user_id).scalar_subquery().label("education"),
            select(func.count(Document.id))
            .where(
                Document.user_id == user_id,
                Document.is_deleted.is_(False),
                or_(
                    Document.processing_status.in_(("pending_scan", "scanning")),
                    Document.id.in_(pending_analysis_doc_ids),
                ),
            )
            .scalar_subquery()
            .label("pending_reviews"),
        )
    ).one()
    return {
        "projects": int(row.projects or 0),
        "skills": int(row.skills or 0),
        "certificates": int(row.certificates or 0),
        "achievements": int(row.achievements or 0),
        "experience": int(row.experience or 0),
        "documents": int(row.documents or 0),
        "education": int(row.education or 0),
        "pending_reviews": int(row.pending_reviews or 0),
    }


def _has_profile_details(profile: UserProfile | None) -> bool:
    if profile is None:
        return False
    return bool(
        profile.bio
        or profile.profile_picture_url
        or profile.interests
        or profile.activities
    )


def _compute_completeness_percent(
    *,
    profile: UserProfile | None,
    education_count: int,
    projects_count: int,
    skills_count: int,
    experience_count: int,
    credentials_count: int,
    documents_count: int,
) -> int:
    score = 0
    if profile is not None and profile.profile_completed:
        score += 10
    if _has_profile_details(profile):
        score += 10
    if education_count > 0:
        score += 15
    if projects_count > 0:
        score += 15
    if skills_count > 0:
        score += 15
    if experience_count > 0:
        score += 15
    if credentials_count > 0:
        score += 10
    if documents_count > 0:
        score += 10
    return score


def _build_continue_items(
    *,
    profile: UserProfile | None,
    education_count: int,
    projects_count: int,
    skills_count: int,
    experience_count: int,
    credentials_count: int,
    documents_count: int,
) -> list[DashboardContinueItem]:
    suggestions: list[DashboardContinueItem] = []

    if profile is None or not profile.profile_completed:
        suggestions.append(
            DashboardContinueItem(
                key="profile_setup",
                label="Complete your profile",
                action_route="/onboarding/profile",
            )
        )
    elif not _has_profile_details(profile):
        suggestions.append(
            DashboardContinueItem(
                key="profile_details",
                label="Add bio and interests to your profile",
                action_route="/workspace/profile",
            )
        )

    if education_count == 0:
        suggestions.append(
            DashboardContinueItem(
                key="education_records",
                label="Add education records",
                action_route="/workspace/education",
            )
        )
    if projects_count == 0:
        suggestions.append(
            DashboardContinueItem(
                key="projects_update",
                label="Add your projects",
                action_route="/workspace/projects",
            )
        )
    if skills_count == 0:
        suggestions.append(
            DashboardContinueItem(
                key="skills_added",
                label="Add your skills",
                action_route="/workspace/skills",
            )
        )
    if experience_count == 0:
        suggestions.append(
            DashboardContinueItem(
                key="experience_added",
                label="Add work or internship experience",
                action_route="/workspace/experience",
            )
        )
    if credentials_count == 0:
        suggestions.append(
            DashboardContinueItem(
                key="certificates_added",
                label="Add certificates or achievements",
                action_route="/workspace/certificates",
            )
        )
    if documents_count == 0:
        suggestions.append(
            DashboardContinueItem(
                key="documents_vault",
                label="Upload supporting documents",
                action_route="/workspace/documents",
            )
        )

    return suggestions[:_MAX_CONTINUE_ITEMS]


def _make_activity_event(
    *,
    record_id: uuid.UUID,
    created_at: datetime,
    updated_at: datetime,
    entity_type: str,
    label: str,
    create_verb: ActivityVerb = "created",
) -> DashboardActivityEvent:
    created_utc = _normalize_utc(created_at)
    updated_utc = _normalize_utc(updated_at)
    is_updated = (updated_utc - created_utc) > _UPDATE_THRESHOLD
    event_time = updated_utc if updated_utc >= created_utc else created_utc
    verb: ActivityVerb = "updated" if is_updated else create_verb
    return DashboardActivityEvent(
        id=record_id,
        verb=verb,
        entity_type=entity_type,
        entity_id=record_id,
        label=label,
        created_at=event_time,
    )


def _recent_branch(model: type, user_id: uuid.UUID, entity_type: str, label_expr: Any) -> Any:
    return (
        select(
            model.id.label("record_id"),
            model.created_at.label("created_at"),
            model.updated_at.label("updated_at"),
            literal(entity_type, String).label("entity_type"),
            label_expr.label("label"),
        )
        .where(model.user_id == user_id)
        .order_by(model.updated_at.desc(), model.created_at.desc())
        .limit(_MAX_RECENT_ACTIVITY)
    )


def _build_recent_activity(
    db: Session,
    *,
    user_id: uuid.UUID,
    profile: UserProfile | None,
) -> list[DashboardActivityEvent]:
    events: list[DashboardActivityEvent] = []

    if profile is not None:
        events.append(
            _make_activity_event(
                record_id=profile.id,
                created_at=profile.created_at,
                updated_at=profile.updated_at,
                entity_type="profile",
                label="Profile details",
            )
        )

    doc_branch = (
        select(
            Document.id.label("record_id"),
            Document.created_at.label("created_at"),
            Document.updated_at.label("updated_at"),
            literal("document", String).label("entity_type"),
            Document.title.label("label"),
        )
        .where(
            Document.user_id == user_id,
            Document.is_deleted.is_(False),
        )
        .order_by(Document.updated_at.desc(), Document.created_at.desc())
        .limit(_MAX_RECENT_ACTIVITY)
    )

    combined = union_all(
        _recent_branch(Project, user_id, "project", Project.title),
        doc_branch,
        _recent_branch(
            Education,
            user_id,
            "education",
            func.concat(Education.degree, " · ", Education.institution),
        ),
        _recent_branch(Skill, user_id, "skill", Skill.name),
        _recent_branch(Certificate, user_id, "certificate", Certificate.name),
        _recent_branch(Achievement, user_id, "achievement", Achievement.title),
        _recent_branch(
            Experience,
            user_id,
            "experience",
            func.concat(Experience.role, " · ", Experience.organization),
        ),
    )

    for row in db.execute(combined).all():
        events.append(
            _make_activity_event(
                record_id=row.record_id,
                created_at=row.created_at,
                updated_at=row.updated_at,
                entity_type=row.entity_type,
                label=row.label,
                create_verb="uploaded" if row.entity_type == "document" else "created",
            )
        )

    events.sort(
        key=lambda ev: (ev.created_at, ev.entity_type, str(ev.entity_id or ev.id)),
        reverse=True,
    )
    return events[:_MAX_RECENT_ACTIVITY]


def get_dashboard_summary(db: Session, *, user: User) -> DashboardSummaryResponse:
    """Compute the owner-scoped Overview dashboard summary for an authenticated user."""
    profile = db.execute(
        select(UserProfile)
        .options(selectinload(UserProfile.activities))
        .where(UserProfile.user_id == user.id)
    ).scalar_one_or_none()

    counts = _fetch_dashboard_counts(db, user_id=user.id)
    projects_count = counts["projects"]
    skills_count = counts["skills"]
    certificates_count = counts["certificates"]
    achievements_count = counts["achievements"]
    experience_count = counts["experience"]
    documents_count = counts["documents"]
    education_count = counts["education"]
    pending_reviews = counts["pending_reviews"]

    credentials_count = certificates_count + achievements_count
    percent = _compute_completeness_percent(
        profile=profile,
        education_count=education_count,
        projects_count=projects_count,
        skills_count=skills_count,
        experience_count=experience_count,
        credentials_count=credentials_count,
        documents_count=documents_count,
    )
    continue_items = _build_continue_items(
        profile=profile,
        education_count=education_count,
        projects_count=projects_count,
        skills_count=skills_count,
        experience_count=experience_count,
        credentials_count=credentials_count,
        documents_count=documents_count,
    )
    recent_activity = _build_recent_activity(
        db,
        user_id=user.id,
        profile=profile,
    )

    return DashboardSummaryResponse(
        first_name=_resolve_first_name(profile, user),
        slug=profile.slug if profile and profile.slug else None,
        avatar_url=(
            profile.profile_picture_url
            if profile and profile.profile_picture_url
            else None
        ),
        completeness=DashboardCompleteness(percent=percent),
        continue_items=continue_items,
        counts=DashboardCounts(
            projects=projects_count,
            skills=skills_count,
            certificates=certificates_count,
            experience=experience_count,
            documents=documents_count,
            pending_reviews=pending_reviews,
        ),
        recent_activity=recent_activity,
    )
