"""Business-logic service for Resume Studio CRUD, 6 templates, and HTML preview."""

from datetime import datetime, timezone
import html
import math
from typing import Any
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import ResourceNotFoundError, ValidationAppError
from app.models.certificate import Achievement, Certificate
from app.models.education import Education
from app.models.experience import Experience
from app.models.profile import UserProfile
from app.models.project import Project
from app.models.resume import Resume
from app.models.skill import Skill
from app.models.user import User
from app.schemas.resume import (
    ResumeConfigUpdateRequest,
    ResumeContentPayload,
    ResumeCreateRequest,
    ResumeCustomSection,
    ResumeDuplicateRequest,
    ResumeItemOverride,
    ResumeListResponse,
    ResumePersonalConfig,
    ResumeResponse,
    ResumeSectionSchema,
    ResumeSummaryResponse,
    ResumeTemplateResponse,
    ResumeUpdateRequest,
)
from app.services import profile_service

RESUME_TEMPLATES: tuple[ResumeTemplateResponse, ...] = (
    ResumeTemplateResponse(
        id=uuid.UUID("11111111-1111-4111-8111-111111111101"),
        key="ats_standard",
        name="ATS Standard",
        description="Clean, single-column ATS-friendly design.",
        preview_image_url="/templates/ats-standard.png",
    ),
    ResumeTemplateResponse(
        id=uuid.UUID("11111111-1111-4111-8111-111111111102"),
        key="modern_split",
        name="Modern Split",
        description="Two-column layout with skills sidebar.",
        preview_image_url="/templates/modern-split.png",
    ),
    ResumeTemplateResponse(
        id=uuid.UUID("11111111-1111-4111-8111-111111111103"),
        key="professional_classic",
        name="Professional Classic",
        description="Elegant and timeless editorial design.",
        preview_image_url="/templates/professional-classic.png",
    ),
    ResumeTemplateResponse(
        id=uuid.UUID("11111111-1111-4111-8111-111111111104"),
        key="tech_engineering",
        name="Tech & Engineering",
        description="Designed for developers and tech roles.",
        preview_image_url="/templates/tech-engineering.png",
    ),
    ResumeTemplateResponse(
        id=uuid.UUID("11111111-1111-4111-8111-111111111105"),
        key="student_fresher",
        name="Student & Fresher",
        description="Simple and effective for students and freshers.",
        preview_image_url="/templates/student-fresher.png",
    ),
    ResumeTemplateResponse(
        id=uuid.UUID("11111111-1111-4111-8111-111111111106"),
        key="executive_profile",
        name="Executive Profile",
        description="Leadership-first layout for senior candidates.",
        preview_image_url="/templates/executive-profile.png",
    ),
)

_TEMPLATE_BY_ID: dict[uuid.UUID, ResumeTemplateResponse] = {
    tpl.id: tpl for tpl in RESUME_TEMPLATES
}


def list_templates() -> list[ResumeTemplateResponse]:
    """Return the built-in Resume Studio templates."""
    return list(RESUME_TEMPLATES)


def _validate_template_id(template_id: uuid.UUID) -> ResumeTemplateResponse:
    tpl = _TEMPLATE_BY_ID.get(template_id)
    if tpl is None:
        raise ValidationAppError(
            message=f"Unknown resume template_id: {template_id}",
            public_message="Selected resume template is not valid.",
            error_code="INVALID_TEMPLATE",
        )
    return tpl


def _get_owned_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
) -> Resume:
    resume = db.execute(
        select(Resume).where(Resume.id == resume_id, Resume.user_id == user_id)
    ).scalar_one_or_none()
    if resume is None:
        raise ResourceNotFoundError(
            message="Resume not found",
            public_message="Resume not found.",
            error_code="RESUME_NOT_FOUND",
        )
    return resume


def _serialize_sections(sections: list[ResumeSectionSchema]) -> list[dict[str, Any]]:
    return [sec.model_dump(mode="json") for sec in sections]


def _serialize_custom_sections(
    custom_sections: list[ResumeCustomSection],
) -> list[dict[str, Any]]:
    return [sec.model_dump(mode="json") for sec in custom_sections]


def _serialize_overrides(
    overrides: dict[uuid.UUID, ResumeItemOverride],
) -> dict[str, Any]:
    return {str(k): v.model_dump(mode="json") for k, v in overrides.items()}


def to_resume_response(resume: Resume) -> ResumeResponse:
    """Convert an ORM Resume row to a validated ResumeResponse."""
    personal = ResumePersonalConfig.model_validate(resume.personal or {})
    sections = [
        ResumeSectionSchema.model_validate(item) for item in (resume.sections or [])
    ]
    custom_sections = [
        ResumeCustomSection.model_validate(item)
        for item in (resume.custom_sections or [])
    ]
    content = ResumeContentPayload.model_validate(resume.content or {})
    overrides: dict[uuid.UUID, ResumeItemOverride] = {}
    for key, val in (resume.overrides or {}).items():
        try:
            overrides[uuid.UUID(str(key))] = ResumeItemOverride.model_validate(val)
        except (ValueError, TypeError):
            continue

    return ResumeResponse(
        id=resume.id,
        title=resume.title,
        target_role=resume.target_role,
        status=resume.status,  # type: ignore[arg-type]
        template_id=resume.template_id,
        mode=resume.mode,  # type: ignore[arg-type]
        personal=personal,
        summary=resume.summary,
        sections=sections,
        custom_sections=custom_sections,
        overrides=overrides,
        content=content,
        analysis_id=resume.analysis_id,
        last_pdf_at=resume.last_pdf_at,
        created_at=resume.created_at,
        updated_at=resume.updated_at,
    )


def list_resumes(
    db: Session,
    *,
    user_id: uuid.UUID,
    page: int = 1,
    page_size: int = 20,
) -> ResumeListResponse:
    """Return paginated resumes owned by user_id."""
    total = int(
        db.execute(
            select(func.count()).select_from(Resume).where(Resume.user_id == user_id)
        ).scalar_one()
        or 0
    )
    offset = (page - 1) * page_size
    rows = db.execute(
        select(
            Resume.id,
            Resume.title,
            Resume.target_role,
            Resume.status,
            Resume.mode,
            Resume.template_id,
            Resume.updated_at,
            Resume.last_pdf_at,
        )
        .where(Resume.user_id == user_id)
        .order_by(Resume.updated_at.desc(), Resume.created_at.desc())
        .offset(offset)
        .limit(page_size)
    ).all()
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    return ResumeListResponse(
        items=[
            ResumeSummaryResponse(
                id=row.id,
                title=row.title,
                target_role=row.target_role,
                status=row.status,  # type: ignore[arg-type]
                mode=row.mode,  # type: ignore[arg-type]
                template_id=row.template_id,
                updated_at=row.updated_at,
                last_pdf_at=row.last_pdf_at,
            )
            for row in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )


def create_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    payload: ResumeCreateRequest,
) -> ResumeResponse:
    """Create and persist a new resume owned by user_id."""
    _validate_template_id(payload.template_id)
    resume = Resume(
        user_id=user_id,
        title=payload.title,
        target_role=payload.target_role,
        status=payload.status,
        template_id=payload.template_id,
        mode=payload.mode,
        personal=payload.personal.model_dump(mode="json"),
        summary=payload.summary,
        sections=_serialize_sections(payload.sections),
        custom_sections=_serialize_custom_sections(payload.custom_sections),
        overrides=_serialize_overrides(payload.overrides),
        content=payload.content.model_dump(mode="json"),
        analysis_id=payload.analysis_id,
    )
    db.add(resume)
    db.commit()
    db.refresh(resume)
    return to_resume_response(resume)


def get_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
) -> ResumeResponse:
    """Fetch a single resume owned by user_id."""
    resume = _get_owned_resume(db, user_id=user_id, resume_id=resume_id)
    return to_resume_response(resume)


def update_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
    payload: ResumeUpdateRequest,
) -> ResumeResponse:
    """Apply partial updates to an owned resume."""
    resume = _get_owned_resume(db, user_id=user_id, resume_id=resume_id)
    if payload.template_id is not None:
        _validate_template_id(payload.template_id)
        resume.template_id = payload.template_id
    if payload.title is not None:
        resume.title = payload.title
    if "target_role" in payload.model_fields_set:
        resume.target_role = payload.target_role
    if payload.status is not None:
        resume.status = payload.status
    if payload.mode is not None:
        resume.mode = payload.mode
    if payload.personal is not None:
        resume.personal = payload.personal.model_dump(mode="json")
    if "summary" in payload.model_fields_set:
        resume.summary = payload.summary
    if payload.sections is not None:
        resume.sections = _serialize_sections(payload.sections)
    if payload.custom_sections is not None:
        resume.custom_sections = _serialize_custom_sections(payload.custom_sections)
    if payload.overrides is not None:
        resume.overrides = _serialize_overrides(payload.overrides)
    if payload.content is not None:
        resume.content = payload.content.model_dump(mode="json")
    if "analysis_id" in payload.model_fields_set:
        resume.analysis_id = payload.analysis_id

    db.commit()
    db.refresh(resume)
    return to_resume_response(resume)


def update_resume_config(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
    payload: ResumeConfigUpdateRequest,
) -> ResumeResponse:
    """Update layout/section configuration of an owned resume."""
    resume = _get_owned_resume(db, user_id=user_id, resume_id=resume_id)
    if payload.template_id is not None:
        _validate_template_id(payload.template_id)
        resume.template_id = payload.template_id
    if payload.title is not None:
        resume.title = payload.title
    if "target_role" in payload.model_fields_set:
        resume.target_role = payload.target_role
    if payload.status is not None:
        resume.status = payload.status
    if payload.personal is not None:
        resume.personal = payload.personal.model_dump(mode="json")
    if payload.sections is not None:
        resume.sections = _serialize_sections(payload.sections)
    if payload.custom_sections is not None:
        resume.custom_sections = _serialize_custom_sections(payload.custom_sections)

    db.commit()
    db.refresh(resume)
    return to_resume_response(resume)


def duplicate_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
    payload: ResumeDuplicateRequest | None = None,
) -> ResumeResponse:
    """Duplicate an owned resume with a new ID and copy title."""
    source = _get_owned_resume(db, user_id=user_id, resume_id=resume_id)
    new_title = (
        payload.title
        if payload is not None and payload.title is not None
        else f"{source.title[:145]} (Copy)"
    )
    copy = Resume(
        user_id=user_id,
        title=new_title,
        target_role=source.target_role,
        status="draft",
        template_id=source.template_id,
        mode=source.mode,
        personal=dict(source.personal or {}),
        summary=source.summary,
        sections=list(source.sections or []),
        custom_sections=list(source.custom_sections or []),
        overrides=dict(source.overrides or {}),
        content=dict(source.content or {}),
        analysis_id=source.analysis_id,
    )
    db.add(copy)
    db.commit()
    db.refresh(copy)
    return to_resume_response(copy)


def delete_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
) -> None:
    """Delete an owned resume."""
    resume = _get_owned_resume(db, user_id=user_id, resume_id=resume_id)
    db.delete(resume)
    db.commit()


def record_pdf_export(
    db: Session,
    *,
    user_id: uuid.UUID,
    resume_id: uuid.UUID,
) -> datetime:
    """Mark last_pdf_at on the resume and return the timestamp."""
    resume = _get_owned_resume(db, user_id=user_id, resume_id=resume_id)
    now = datetime.now(timezone.utc)
    resume.last_pdf_at = now
    resume.status = "ready"
    db.commit()
    return now


def render_resume_html(
    db: Session,
    *,
    user: User,
    resume_id: uuid.UUID,
) -> str:
    """Render an HTML preview from editable resume content and fallback Folio360 data."""
    resume = to_resume_response(
        _get_owned_resume(db, user_id=user.id, resume_id=resume_id)
    )
    tpl = _TEMPLATE_BY_ID.get(resume.template_id, RESUME_TEMPLATES[0])

    profile = db.execute(
        select(UserProfile).where(UserProfile.user_id == user.id)
    ).scalar_one_or_none()

    full_name = html.escape(
        resume.personal.full_name
        or (profile.full_name if profile and profile.full_name else user.email)
    )
    headline = html.escape(
        resume.personal.headline
        or (profile.headline if profile and profile.headline else "")
    )

    contact_parts: list[str] = []
    if resume.personal.show_email:
        email_val = resume.personal.email or (
            profile.contact_email if profile and profile.contact_email else user.email
        )
        if email_val:
            contact_parts.append(html.escape(email_val))
    if resume.personal.show_phone:
        phone_val = resume.personal.phone or (profile.phone if profile else None)
        if phone_val:
            contact_parts.append(html.escape(phone_val))
    if resume.personal.show_location:
        loc_val = resume.personal.location or (profile.location if profile else None)
        if loc_val:
            contact_parts.append(html.escape(loc_val))

    links_data = profile_service.resolve_profile_links(profile.links if profile else None)
    for key in resume.personal.show_links:
        if key == "website":
            val = resume.personal.website or (profile.website if profile else None)
        elif key == "linkedin":
            val = resume.personal.linkedin or links_data.get("linkedin")
        else:
            val = resume.personal.github or links_data.get("github")
        if val:
            contact_parts.append(html.escape(str(val)))

    # Fallback master queries ONLY for enabled sections whose inline editable content is empty
    needed_fallback_types: set[str] = set()
    for sec in resume.sections:
        if not sec.enabled:
            continue
        if sec.type == "skills" and not resume.content.skills:
            needed_fallback_types.add("skills")
        elif sec.type in ("education", "projects", "experience", "certificates", "achievements"):
            if not getattr(resume.content, sec.type, []):
                needed_fallback_types.add(sec.type)

    educations = (
        {
            e.id: e
            for e in db.execute(select(Education).where(Education.user_id == user.id)).scalars()
        }
        if "education" in needed_fallback_types
        else {}
    )
    projects = (
        {
            p.id: p
            for p in db.execute(select(Project).where(Project.user_id == user.id)).scalars()
        }
        if "projects" in needed_fallback_types
        else {}
    )
    skills = (
        {
            s.id: s
            for s in db.execute(select(Skill).where(Skill.user_id == user.id)).scalars()
        }
        if "skills" in needed_fallback_types
        else {}
    )
    experiences = (
        {
            x.id: x
            for x in db.execute(select(Experience).where(Experience.user_id == user.id)).scalars()
        }
        if "experience" in needed_fallback_types
        else {}
    )
    certificates = (
        {
            c.id: c
            for c in db.execute(select(Certificate).where(Certificate.user_id == user.id)).scalars()
        }
        if "certificates" in needed_fallback_types
        else {}
    )
    achievements = (
        {
            a.id: a
            for a in db.execute(select(Achievement).where(Achievement.user_id == user.id)).scalars()
        }
        if "achievements" in needed_fallback_types
        else {}
    )

    blocks: list[tuple[int, str]] = []
    for sec in sorted(resume.sections, key=lambda s: s.order):
        if not sec.enabled:
            continue
        sec_title = html.escape(sec.title_override or sec.type.replace("_", " ").title())
        body_html = ""

        if sec.type == "summary" and resume.summary:
            body_html = f"<p>{html.escape(resume.summary)}</p>"
        elif sec.type == "skills":
            if resume.content.skills:
                body_html = "<p>" + ", ".join(html.escape(s.name) for s in resume.content.skills) + "</p>"
            else:
                items = [skills[i] for i in sec.item_ids if i in skills] or list(skills.values())
                if items:
                    body_html = "<p>" + ", ".join(html.escape(s.name) for s in items) + "</p>"
        elif sec.type in ("education", "projects", "experience", "certificates", "achievements", "leadership", "publications"):
            inline_entries = getattr(resume.content, sec.type, [])
            if inline_entries:
                parts = []
                for entry in inline_entries:
                    sub = f" — {html.escape(entry.subtitle)}" if entry.subtitle else ""
                    desc = f"<p>{html.escape(entry.description)}</p>" if entry.description else ""
                    bullets_html = (
                        "<ul>" + "".join(f"<li>{html.escape(b)}</li>" for b in entry.bullets) + "</ul>"
                        if entry.bullets
                        else ""
                    )
                    parts.append(f"<div><strong>{html.escape(entry.title)}</strong>{sub}{desc}{bullets_html}</div>")
                body_html = "".join(parts)
            elif sec.type == "education":
                items = [educations[i] for i in sec.item_ids if i in educations] or list(educations.values())
                body_html = "".join(
                    f"<div><strong>{html.escape(e.degree)}</strong> — {html.escape(e.institution)}</div>"
                    for e in items
                )
            elif sec.type == "projects":
                items = [projects[i] for i in sec.item_ids if i in projects] or list(projects.values())
                body_html = "".join(
                    f"<div><strong>{html.escape(p.title)}</strong>: {html.escape(p.summary)}</div>"
                    for p in items
                )
            elif sec.type == "experience":
                items = [experiences[i] for i in sec.item_ids if i in experiences] or list(experiences.values())
                body_html = "".join(
                    f"<div><strong>{html.escape(x.role)}</strong> at {html.escape(x.organization)}</div>"
                    for x in items
                )
            elif sec.type == "certificates":
                items = [certificates[i] for i in sec.item_ids if i in certificates] or list(certificates.values())
                body_html = "".join(
                    f"<div><strong>{html.escape(c.name)}</strong> — {html.escape(c.issuer)}</div>"
                    for c in items
                )
            elif sec.type == "achievements":
                items = [achievements[i] for i in sec.item_ids if i in achievements] or list(achievements.values())
                body_html = "".join(
                    f"<div><strong>{html.escape(a.title)}</strong></div>" for a in items
                )

        if body_html:
            blocks.append((sec.order, f"<section><h2>{sec_title}</h2>{body_html}</section>"))

    for csec in sorted(resume.custom_sections, key=lambda c: c.order):
        if not csec.enabled or not csec.items:
            continue
        items_html = "".join(
            f"<div><strong>{html.escape(item.title)}</strong>"
            + (f" — {html.escape(item.subtitle)}" if item.subtitle else "")
            + (f"<p>{html.escape(item.description)}</p>" if item.description else "")
            + "</div>"
            for item in csec.items
        )
        blocks.append((csec.order, f"<section><h2>{html.escape(csec.title)}</h2>{items_html}</section>"))

    blocks.sort(key=lambda b: b[0])
    contact_line = " | ".join(contact_parts)
    return (
        f'<article class="folio-resume template-{html.escape(tpl.key)}">'
        f"<header><h1>{full_name}</h1>"
        + (f"<p>{headline}</p>" if headline else "")
        + (f"<p>{contact_line}</p>" if contact_line else "")
        + "</header>"
        + "".join(b[1] for b in blocks)
        + "</article>"
    )
