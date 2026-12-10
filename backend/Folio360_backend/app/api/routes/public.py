"""Public profile routes under /api/v1/public/* with strict private-record filtering."""

import math
from typing import Any
import uuid

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy import case, exists, func, select, text
from sqlalchemy.orm import Session

from app.api.deps.auth import (
    get_current_settings,
    get_optional_current_user,
    rate_limit_dependency,
    resolve_client_ip,
)
from app.core.config import Settings
from app.core.exceptions import ResourceNotFoundError
from app.core.username import normalize_slug
from app.db.base import escape_like
from app.db.session import get_db
from app.models.profile import UserProfile, UserProfileActivity
from app.models.skill import Skill
from app.models.user import User
from app.schemas.document import DocumentRef
from app.schemas.public import (
    PublicProfileAcademics,
    PublicProfileAchievement,
    PublicProfileActivity,
    PublicProfileCard,
    PublicProfileCertificate,
    PublicProfileDocument,
    PublicProfileEducation,
    PublicProfileExperience,
    PublicProfileExploreResponse,
    PublicProfileLinks,
    PublicProfileProject,
    PublicProfileProjectImage,
    PublicProfileResponse,
    PublicProfileSections,
    PublicProfileSkill,
)
from app.services import (
    certificate_service,
    document_service,
    education_service,
    experience_service,
    profile_service,
    project_service,
    sharing_service,
)
from app.services.storage_service import safe_content_disposition

router = APIRouter(prefix="/public", tags=["Public Profiles"])


_ALLOWED_EXPLORE_SECTION_KEYS: frozenset[str] = frozenset(
    {"show_summary", "education", "skills"}
)


def _jsonb_public_enabled_expr():
    """SQL predicate matching resolve_visibility_settings()['public_enabled'] (default True).

    Uses fixed SQL literals so PostgreSQL can prove partial-index implication
    under both custom and generic prepared plans.
    """
    return text(
        "((user_profiles.visibility_settings -> 'public_enabled') IS NULL "
        "OR (user_profiles.visibility_settings ->> 'public_enabled') = 'true')"
    )


def _jsonb_discoverable_expr():
    """SQL predicate matching bool((visibility_settings or {}).get('discoverable', False)).

    Uses fixed SQL literals so PostgreSQL can prove partial-index implication
    under both custom and generic prepared plans.
    """
    return text("(user_profiles.visibility_settings ->> 'discoverable') = 'true'")


def _jsonb_section_enabled_expr(section_key: str):
    """SQL predicate matching resolve_visibility_settings()['public_sections'][key] (default True)."""
    if section_key not in _ALLOWED_EXPLORE_SECTION_KEYS:
        raise ValueError(f"Unsupported explore section key: {section_key!r}")
    return text(
        f"((user_profiles.visibility_settings -> 'public_sections' -> '{section_key}') IS NULL "
        f"OR (user_profiles.visibility_settings -> 'public_sections' ->> '{section_key}') = 'true')"
    )


@router.get(
    "/profiles/explore",
    response_model=PublicProfileExploreResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("public:explore", limit=60, window_seconds=900))
    ],
    summary="List discoverable public Folio360 profiles",
)
def explore_public_profiles(
    q: str | None = Query(default=None, max_length=100),
    skill: str | None = Query(default=None, max_length=60),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=12, ge=1, le=50),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> PublicProfileExploreResponse:
    """Return paginated public profiles opted into Explore discovery."""
    q_lower = q.strip().lower() if q else ""
    skill_lower = skill.strip().lower() if skill else ""

    filters = [
        User.is_active.is_(True),
        UserProfile.profile_completed.is_(True),
        UserProfile.slug.is_not(None),
        _jsonb_public_enabled_expr(),
        _jsonb_discoverable_expr(),
    ]

    if q_lower:
        q_pattern = f"%{escape_like(q_lower)}%"
        haystack_expr = func.concat_ws(
            " ",
            UserProfile.full_name,
            UserProfile.slug,
            case((_jsonb_section_enabled_expr("show_summary"), UserProfile.headline), else_=None),
            case((_jsonb_section_enabled_expr("education"), UserProfile.college), else_=None),
        )
        filters.append(haystack_expr.ilike(q_pattern, escape="\\"))

    if skill_lower:
        skill_pattern = f"%{escape_like(skill_lower)}%"
        filters.append(_jsonb_section_enabled_expr("skills"))
        filters.append(
            exists(
                select(1).where(
                    Skill.user_id == UserProfile.user_id,
                    Skill.name.ilike(skill_pattern, escape="\\"),
                )
            )
        )

    total = int(
        db.execute(
            select(func.count())
            .select_from(UserProfile)
            .join(User, User.id == UserProfile.user_id)
            .where(*filters)
        ).scalar_one()
        or 0
    )
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    offset = (page - 1) * page_size
    if total == 0 or offset >= total:
        return PublicProfileExploreResponse(
            items=[],
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )

    page_rows = list(
        db.execute(
            select(
                UserProfile.user_id,
                UserProfile.slug,
                UserProfile.full_name,
                UserProfile.headline,
                UserProfile.avatar_storage_key,
                UserProfile.profile_picture_url,
                UserProfile.visibility_settings,
            )
            .join(User, User.id == UserProfile.user_id)
            .where(*filters)
            .order_by(UserProfile.updated_at.desc(), UserProfile.id.desc())
            .offset(offset)
            .limit(page_size)
        ).all()
    )

    resolved_page = [
        (row, profile_service.resolve_visibility_settings(row.visibility_settings))
        for row in page_rows
    ]
    skill_enabled_user_ids = [
        row.user_id
        for row, vis in resolved_page
        if vis["public_sections"].get("skills", True)
    ]
    skills_by_user: dict[object, list[str]] = {}
    if skill_enabled_user_ids:
        skill_rows = db.execute(
            select(Skill.user_id, Skill.name)
            .where(Skill.user_id.in_(skill_enabled_user_ids))
            .order_by(Skill.created_at.desc())
        ).all()
        for uid, sname in skill_rows:
            bucket = skills_by_user.setdefault(uid, [])
            if len(bucket) < 5 and sname not in bucket:
                bucket.append(sname)

    cards: list[PublicProfileCard] = []
    for row, vis in resolved_page:
        show_photo = bool(vis["public_sections"].get("show_photo", True))
        show_skills = bool(vis["public_sections"].get("skills", True))
        visible_skills = skills_by_user.get(row.user_id, []) if show_skills else []
        cards.append(
            PublicProfileCard(
                slug=row.slug or "",
                full_name=row.full_name or row.slug or "",
                headline=(
                    row.headline
                    if vis["public_sections"].get("show_summary", True)
                    else None
                ),
                avatar_url=(
                    profile_service.resolve_public_avatar_url(row, settings=settings)
                    if show_photo
                    else None
                ),
                top_skills=visible_skills[:5],
            )
        )

    return PublicProfileExploreResponse(
        items=cards,
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )


def _resolve_public_profile_or_404(
    db: Session,
    slug: str,
) -> tuple[UserProfile, dict[str, Any]]:
    """Fetch an active, completed, publicly-enabled profile or raise 404."""
    cleaned_slug = normalize_slug(slug.lstrip("@"))
    profile = db.execute(
        select(UserProfile)
        .join(User, User.id == UserProfile.user_id)
        .where(
            UserProfile.slug == cleaned_slug,
            User.is_active.is_(True),
        )
    ).scalar_one_or_none()
    if profile is None or not profile.profile_completed or not profile.slug:
        raise ResourceNotFoundError(
            message="Public profile not found",
            public_message="Public profile not found.",
            error_code="NOT_FOUND",
        )

    visibility = profile_service.resolve_visibility_settings(profile.visibility_settings)
    if not visibility["public_enabled"]:
        raise ResourceNotFoundError(
            message="Public profile is disabled",
            public_message="Public profile not found.",
            error_code="NOT_FOUND",
        )
    return profile, visibility


@router.get(
    "/profiles/{slug}",
    response_model=PublicProfileResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("public:profile", limit=60, window_seconds=900))
    ],
    summary="Get a user's public Folio360 profile (excludes private projects and records)",
)
def get_public_profile(
    slug: str,
    request: Request,
    response: Response,
    src: str | None = Query(default=None, max_length=24),
    viewer: User | None = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> PublicProfileResponse:
    """Return publicly visible profile sections for slug, strictly excluding private items."""
    response.headers["Cache-Control"] = "no-store"
    profile, visibility = _resolve_public_profile_or_404(db, slug)

    sections_cfg = visibility["public_sections"]
    contact_cfg = visibility["public_contact"]
    links_data = profile_service.resolve_profile_links(profile.links)

    public_educations: list[PublicProfileEducation] = []
    public_academics: PublicProfileAcademics | None = None
    educations_raw = (
        education_service.list_public_educations(
            db,
            user_id=profile.user_id,
            include_documents=False,
        )
        if (sections_cfg["education"] or sections_cfg["academics_cgpa"])
        else []
    )
    if sections_cfg["education"]:
        public_educations = [
            PublicProfileEducation(
                institution=edu.institution,
                university_or_board=edu.university_or_board,
                education_level=edu.education_level,
                degree=edu.degree,
                programme=edu.programme,
                branch=edu.branch,
                specialization=edu.specialization,
                country=edu.country,
                state=edu.state,
                start_month=edu.start_month,
                start_year=edu.start_year,
                end_month=edu.end_month,
                end_year=edu.end_year,
                is_current=edu.is_current,
                description=edu.description,
                result=(
                    edu.result_value
                    if (
                        edu.show_result_publicly
                        and (edu.result_type != "cgpa" or sections_cfg["academics_cgpa"])
                    )
                    else None
                ),
                achievements=list(edu.achievements or []),
                documents=[],
            )
            for edu in educations_raw
            if edu.visibility == "public"
        ]

    if sections_cfg["academics_cgpa"]:
        for edu in educations_raw:
            if edu.visibility != "public" or not edu.show_result_publicly:
                continue
            if edu.computed_cgpa is not None:
                public_academics = PublicProfileAcademics(
                    cgpa=round(float(edu.computed_cgpa), 2)
                )
                break
            if edu.result_type == "cgpa" and edu.result_value:
                try:
                    public_academics = PublicProfileAcademics(
                        cgpa=round(float(edu.result_value.strip()), 2)
                    )
                    break
                except ValueError:
                    continue

    public_skills: list[PublicProfileSkill] = []
    skill_name_by_id: dict[uuid.UUID, str] = {}
    if sections_cfg["skills"]:
        skill_rows = list(
            db.execute(
                select(Skill.id, Skill.name, Skill.category, Skill.proficiency)
                .where(Skill.user_id == profile.user_id)
                .order_by(Skill.created_at.desc())
                .limit(200)
            ).all()
        )
        skill_name_by_id = {sk.id: sk.name for sk in skill_rows}
        public_skills = [
            PublicProfileSkill(
                name=sk.name,
                category=sk.category,
                proficiency=sk.proficiency,
            )
            for sk in skill_rows
        ]

    public_projects = (
        [
            PublicProfileProject(
                title=proj.title,
                summary=proj.summary,
                description=proj.description,
                category=proj.category,
                technologies=list(proj.technologies or []),
                images=[
                    PublicProfileProjectImage(
                        url=project_service.build_project_image_url(
                            img,
                            is_public_project=True,
                            settings=settings,
                        ),
                        alt=img.alt,
                    )
                    for img in proj.images
                ],
                github_url=proj.github_url,
                live_url=proj.live_url,
                start_date=proj.start_date.isoformat() if proj.start_date else None,
                end_date=proj.end_date.isoformat() if proj.end_date else None,
                featured=proj.featured,
            )
            for proj in project_service.list_public_projects(db, user_id=profile.user_id)
        ]
        if sections_cfg["projects"]
        else []
    )

    public_certificates = (
        [
            PublicProfileCertificate(
                name=cert.name,
                issuer=cert.issuer,
                category=cert.category,
                issue_date=cert.issue_date.isoformat() if cert.issue_date else None,
                expiry_date=cert.expiry_date.isoformat() if cert.expiry_date else None,
                credential_id=cert.credential_id,
                verification_url=cert.verification_url,
                verification_status=cert.verification_status,
                featured=cert.featured,
                document=(
                    PublicProfileDocument(
                        id=str(cert.document.id),
                        title=cert.document.title,
                        category=cert.document.category,
                        upload_destination=cert.document.upload_destination,
                        mime_type=cert.document.mime_type,
                        size_bytes=cert.document.size_bytes,
                        uploaded_at=cert.document.created_at.isoformat(),
                        content_url=f"{settings.API_V1_PREFIX}/public/profiles/{profile.slug}/documents/{cert.document.id}",
                    )
                    if cert.document is not None
                    and not cert.document.is_deleted
                    and cert.document.processing_status == "ready"
                    and cert.document.storage_state == "trusted"
                    and cert.document.visibility == "public"
                    else None
                ),
            )
            for cert in certificate_service.list_public_certificates(db, user_id=profile.user_id)
        ]
        if sections_cfg["certificates"]
        else []
    )

    public_achievements = (
        [
            PublicProfileAchievement(
                title=ach.title,
                category=ach.category,
                organization=ach.organization,
                date=ach.date.isoformat() if ach.date else None,
                description=ach.description,
                featured=ach.featured,
            )
            for ach in certificate_service.list_public_achievements(db, user_id=profile.user_id)
        ]
        if sections_cfg["achievements"]
        else []
    )

    public_experiences: list[PublicProfileExperience] = []
    if sections_cfg["experience"]:
        experiences_raw = experience_service.list_public_experiences(
            db,
            user_id=profile.user_id,
            include_skills=bool(sections_cfg["skills"]),
            load_skill_entities=False,
        )
        if sections_cfg["skills"]:
            missing_skill_ids = {
                link.skill_id
                for exp in experiences_raw
                for link in exp.skill_links
                if link.skill_id not in skill_name_by_id
            }
            if missing_skill_ids:
                missing_skill_rows = db.execute(
                    select(Skill.id, Skill.name).where(
                        Skill.user_id == profile.user_id,
                        Skill.id.in_(missing_skill_ids),
                    )
                ).all()
                for sk_id, sk_name in missing_skill_rows:
                    skill_name_by_id[sk_id] = sk_name
        public_experiences = [
            PublicProfileExperience(
                type=exp.type,
                organization=exp.organization,
                role=exp.role,
                location=exp.location,
                is_remote=exp.is_remote,
                organization_url=exp.organization_url,
                start_date=exp.start_date.isoformat(),
                end_date=exp.end_date.isoformat() if exp.end_date else None,
                is_current=exp.is_current,
                description=exp.description,
                highlights=list(exp.highlights or []),
                skills=(
                    [
                        skill_name_by_id[link.skill_id]
                        for link in exp.skill_links
                        if link.skill_id in skill_name_by_id
                    ]
                    if sections_cfg["skills"]
                    else []
                ),
                featured=exp.featured,
            )
            for exp in experiences_raw
        ]

    public_activities: list[PublicProfileActivity] = []
    if sections_cfg.get("current_activities", False):
        activity_rows = list(
            db.execute(
                select(
                    UserProfileActivity.activity_key,
                    UserProfileActivity.custom_label,
                    UserProfileActivity.description,
                )
                .where(UserProfileActivity.profile_id == profile.id)
                .order_by(UserProfileActivity.display_order.asc())
                .limit(20)
            ).all()
        )
        public_activities = [
            PublicProfileActivity(
                key=act.activity_key,
                label=act.custom_label,
                description=act.description,
            )
            for act in activity_rows
        ]

    view_source = "qr" if src == "qr" else "public"
    purpose_header = request.headers.get("sec-purpose") or request.headers.get("purpose")
    if sharing_service.should_record_portfolio_view(
        owner_user_id=profile.user_id,
        viewer_user_id=viewer.id if viewer is not None else None,
        request_host=request.headers.get("host"),
        referer_header=request.headers.get("referer"),
        origin_header=request.headers.get("origin"),
        client_ip=resolve_client_ip(request),
        purpose_header=purpose_header,
    ):
        try:
            sharing_service.record_portfolio_view(
                db,
                owner_user_id=profile.user_id,
                source=view_source,
                referer_header=request.headers.get("referer"),
            )
        except Exception:
            db.rollback()

    public_documents = [
        PublicProfileDocument(
            id=str(doc.id),
            title=doc.title,
            category=doc.category,
            upload_destination=doc.upload_destination,
            mime_type=doc.mime_type,
            size_bytes=doc.size_bytes,
            uploaded_at=doc.created_at.isoformat(),
            content_url=f"{settings.API_V1_PREFIX}/public/profiles/{profile.slug}/documents/{doc.id}",
        )
        for doc in document_service.list_public_documents(db, user_id=profile.user_id)
    ]

    is_owner = bool(viewer is not None and viewer.id == profile.user_id)

    return PublicProfileResponse(
        slug=profile.slug,
        is_owner=is_owner,
        full_name=profile.full_name or profile.slug,
        headline=profile.headline if sections_cfg.get("show_summary", True) else None,
        bio=profile.bio if sections_cfg.get("show_summary", True) else None,
        avatar_url=(
            profile_service.resolve_public_avatar_url(profile, settings=settings)
            if sections_cfg.get("show_photo", True)
            else None
        ),
        college=profile.college if sections_cfg.get("education", True) else None,
        department=profile.department if sections_cfg.get("education", True) else None,
        academic_year=profile.academic_year if sections_cfg.get("education", True) else None,
        graduation_year=profile.graduation_year if sections_cfg.get("education", True) else None,
        location=profile.location if contact_cfg["show_location"] else None,
        contact_email=profile.contact_email if contact_cfg["show_email"] else None,
        phone=profile.phone if contact_cfg["show_phone"] else None,
        links=PublicProfileLinks(
            linkedin=links_data["linkedin"],
            github=links_data["github"] if sections_cfg.get("show_github", True) else None,
            website=profile.website,
            other=links_data["other"],
        ),
        interests=[],
        current_activities=public_activities,
        sections=PublicProfileSections(
            education=public_educations,
            academics=public_academics,
            projects=public_projects,
            skills=public_skills,
            certificates=public_certificates,
            experience=public_experiences,
            achievements=public_achievements,
            documents=public_documents,
        ),
    )


@router.get(
    "/profiles/{slug}/documents/{document_id}",
    status_code=status.HTTP_200_OK,
    dependencies=[
        Depends(rate_limit_dependency("public:profile-document", limit=120, window_seconds=900))
    ],
    summary="Serve an explicitly public document attached to a user's public profile",
)
def stream_public_profile_document(
    slug: str,
    document_id: uuid.UUID,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_current_settings),
) -> Response:
    """Serve document bytes only when profile is public and document visibility is public."""
    profile, _vis = _resolve_public_profile_or_404(db, slug)
    doc, content = document_service.get_public_document_content(
        db,
        user_id=profile.user_id,
        document_id=document_id,
        settings=settings,
    )
    return Response(
        content=content,
        media_type=doc.mime_type,
        headers={
            "Content-Disposition": safe_content_disposition(
                "inline",
                doc.original_filename,
            ),
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "public, max-age=300",
        },
    )
