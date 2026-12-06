"""Public profile routes under /api/v1/public/* with strict private-record filtering."""

from fastapi import APIRouter, Depends, Query, Request, Response, status
import math
from sqlalchemy import select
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
    education_service,
    experience_service,
    profile_service,
    project_service,
    sharing_service,
)

router = APIRouter(prefix="/public", tags=["Public Profiles"])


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
    profiles = list(
        db.execute(
            select(UserProfile)
            .where(
                UserProfile.profile_completed.is_(True),
                UserProfile.slug.is_not(None),
            )
            .order_by(UserProfile.updated_at.desc())
            .limit(200)
        )
        .scalars()
        .all()
    )

    q_lower = q.strip().lower() if q else ""
    skill_lower = skill.strip().lower() if skill else ""

    discoverable_profiles = []
    for prof in profiles:
        vis = profile_service.resolve_visibility_settings(prof.visibility_settings)
        raw_discoverable = bool((prof.visibility_settings or {}).get("discoverable", False))
        if not vis["public_enabled"] or not raw_discoverable:
            continue
        if q_lower:
            searchable: list[str] = [part for part in (prof.full_name, prof.slug) if part]
            if vis["public_sections"].get("show_summary", True) and prof.headline:
                searchable.append(prof.headline)
            if vis["public_sections"].get("education", True) and prof.college:
                searchable.append(prof.college)
            haystack = " ".join(searchable).lower()
            if q_lower not in haystack:
                continue
        discoverable_profiles.append((prof, vis))

    user_ids = [prof.user_id for prof, _ in discoverable_profiles]
    skills_by_user: dict[object, list[str]] = {uid: [] for uid in user_ids}
    if user_ids:
        skill_rows = list(
            db.execute(
                select(Skill.user_id, Skill.name)
                .where(Skill.user_id.in_(user_ids))
                .order_by(Skill.created_at.desc())
            ).all()
        )
        for uid, sname in skill_rows:
            bucket = skills_by_user.setdefault(uid, [])
            if sname not in bucket:
                bucket.append(sname)

    cards: list[PublicProfileCard] = []
    for prof, vis in discoverable_profiles:
        user_skills = skills_by_user.get(prof.user_id, [])
        show_photo = bool(vis["public_sections"].get("show_photo", True))
        show_skills = bool(vis["public_sections"].get("skills", True))
        visible_skills = user_skills if show_skills else []
        if skill_lower and not any(skill_lower in s.lower() for s in visible_skills):
            continue
        cards.append(
            PublicProfileCard(
                slug=prof.slug or "",
                full_name=prof.full_name or prof.slug or "",
                headline=(
                    prof.headline
                    if vis["public_sections"].get("show_summary", True)
                    else None
                ),
                avatar_url=(
                    profile_service.resolve_public_avatar_url(prof, settings=settings)
                    if show_photo
                    else None
                ),
                top_skills=visible_skills[:5],
            )
        )

    total = len(cards)
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    offset = (page - 1) * page_size
    return PublicProfileExploreResponse(
        items=cards[offset : offset + page_size],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )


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
    cleaned_slug = normalize_slug(slug.lstrip("@"))
    profile = db.execute(
        select(UserProfile).where(UserProfile.slug == cleaned_slug)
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

    sections_cfg = visibility["public_sections"]
    contact_cfg = visibility["public_contact"]
    links_data = profile_service.resolve_profile_links(profile.links)

    public_educations: list[PublicProfileEducation] = []
    public_academics: PublicProfileAcademics | None = None
    educations_raw = (
        education_service.list_public_educations(
            db,
            user_id=profile.user_id,
            include_documents=bool(sections_cfg["education"]),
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
                documents=[
                    DocumentRef(
                        id=link.document.id,
                        title=link.document.title,
                        category=link.document.category,  # type: ignore[arg-type]
                        mime_type=link.document.mime_type,  # type: ignore[arg-type]
                    )
                    for link in edu.document_links
                    if (
                        link.document is not None
                        and link.document.show_in_education
                        and link.document.processing_status == "ready"
                        and link.document.storage_state == "trusted"
                    )
                ],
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
    if sections_cfg["skills"]:
        skill_rows = list(
            db.execute(
                select(Skill)
                .where(Skill.user_id == profile.user_id)
                .order_by(Skill.created_at.desc())
                .limit(200)
            )
            .scalars()
            .all()
        )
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

    public_experiences = (
        [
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
                    [link.skill.name for link in exp.skill_links if link.skill is not None]
                    if sections_cfg["skills"]
                    else []
                ),
                featured=exp.featured,
            )
            for exp in experience_service.list_public_experiences(
                db,
                user_id=profile.user_id,
                include_skills=bool(sections_cfg["skills"]),
            )
        ]
        if sections_cfg["experience"]
        else []
    )

    public_activities: list[PublicProfileActivity] = []
    if sections_cfg.get("current_activities", False):
        activity_rows = list(
            db.execute(
                select(UserProfileActivity)
                .where(UserProfileActivity.profile_id == profile.id)
                .order_by(UserProfileActivity.display_order.asc())
                .limit(20)
            )
            .scalars()
            .all()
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
        interests=list(profile.interests or []),
        current_activities=public_activities,
        sections=PublicProfileSections(
            education=public_educations,
            academics=public_academics,
            projects=public_projects,
            skills=public_skills,
            certificates=public_certificates,
            experience=public_experiences,
            achievements=public_achievements,
        ),
    )
