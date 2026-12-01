"""Server-side Folio360 context aggregation service for grounded Resume AI."""

from dataclasses import dataclass, field
from typing import Any
import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.models.certificate import Achievement, Certificate
from app.models.education import Education
from app.models.experience import Experience, ExperienceSkill
from app.models.github import GitHubConnection
from app.models.profile import UserProfile
from app.models.project import Project
from app.models.skill import Skill
from app.models.user import User


@dataclass
class Folio360ResumeContext:
    """Authorized, deduplicated Folio360 portfolio context for a single user."""

    user_id: uuid.UUID
    full_name: str
    headline: str | None
    email: str | None
    phone: str | None
    location: str | None
    linkedin: str | None
    github: str | None
    website: str | None
    bio: str | None
    interests: list[str] = field(default_factory=list)
    activities: list[dict[str, str | None]] = field(default_factory=list)
    education: list[dict[str, Any]] = field(default_factory=list)
    projects: list[dict[str, Any]] = field(default_factory=list)
    skills: list[dict[str, Any]] = field(default_factory=list)
    experience: list[dict[str, Any]] = field(default_factory=list)
    certificates: list[dict[str, Any]] = field(default_factory=list)
    achievements: list[dict[str, Any]] = field(default_factory=list)
    leadership: list[dict[str, Any]] = field(default_factory=list)
    publications: list[dict[str, Any]] = field(default_factory=list)
    missing_info_notices: list[str] = field(default_factory=list)


def gather_user_resume_context(
    db: Session,
    *,
    user: User,
) -> Folio360ResumeContext:
    """Retrieve and organize authorized Folio360 module records for resume generation."""
    profile = db.execute(
        select(UserProfile)
        .options(selectinload(UserProfile.activities))
        .where(UserProfile.user_id == user.id)
    ).scalar_one_or_none()

    github_conn = db.execute(
        select(GitHubConnection).where(GitHubConnection.user_id == user.id)
    ).scalar_one_or_none()

    educations = db.execute(
        select(Education)
        .where(Education.user_id == user.id)
        .order_by(Education.is_current.desc(), Education.end_year.desc().nullslast(), Education.start_year.desc().nullslast())
    ).scalars().all()

    projects = db.execute(
        select(Project)
        .where(Project.user_id == user.id)
        .order_by(Project.featured.desc(), Project.display_order.asc(), Project.created_at.desc())
    ).scalars().all()

    skills_raw = db.execute(
        select(Skill)
        .where(Skill.user_id == user.id)
        .order_by(Skill.created_at.asc())
    ).scalars().all()

    certificates = db.execute(
        select(Certificate)
        .where(Certificate.user_id == user.id)
        .order_by(Certificate.featured.desc(), Certificate.display_order.asc(), Certificate.issue_date.desc().nullslast())
    ).scalars().all()

    experiences = db.execute(
        select(Experience)
        .options(selectinload(Experience.skill_links).selectinload(ExperienceSkill.skill))
        .where(Experience.user_id == user.id)
        .order_by(Experience.is_current.desc(), Experience.start_date.desc())
    ).scalars().all()

    achievements_raw = db.execute(
        select(Achievement)
        .where(Achievement.user_id == user.id)
        .order_by(Achievement.featured.desc(), Achievement.display_order.asc(), Achievement.date.desc().nullslast())
    ).scalars().all()

    links = profile.links if profile and isinstance(profile.links, dict) else {}
    github_url = links.get("github") or (f"https://github.com/{github_conn.username}" if github_conn else None)
    full_name = (
        profile.full_name.strip()
        if profile and profile.full_name
        else user.email.split("@", 1)[0]
    )

    # Deduplicate skills case-insensitively while preserving order
    seen_skills: set[str] = set()
    skills_list: list[dict[str, Any]] = []
    for sk in skills_raw:
        low = sk.name.strip().lower()
        if not low or low in seen_skills:
            continue
        seen_skills.add(low)
        skills_list.append(
            {
                "id": sk.id,
                "name": sk.name.strip(),
                "category": sk.category,
                "proficiency": sk.proficiency,
            }
        )

    edu_list: list[dict[str, Any]] = []
    for edu in educations:
        grade_str: str | None = None
        if edu.result_value:
            grade_str = (
                f"CGPA: {edu.result_value}"
                if edu.result_type == "cgpa"
                else str(edu.result_value)
            )
        elif edu.computed_cgpa is not None:
            grade_str = f"CGPA: {edu.computed_cgpa}"

        edu_list.append(
            {
                "id": edu.id,
                "title": " — ".join(p for p in (edu.degree, edu.branch or edu.programme) if p),
                "degree": edu.degree,
                "branch": edu.branch,
                "specialization": edu.specialization,
                "institution": edu.institution,
                "university_or_board": edu.university_or_board,
                "location": ", ".join(p for p in (edu.state, edu.country) if p) or None,
                "start_year": str(edu.start_year) if edu.start_year else None,
                "end_year": "Present" if edu.is_current else (str(edu.end_year) if edu.end_year else None),
                "is_current": edu.is_current,
                "grade": grade_str,
                "description": edu.description,
                "achievements": list(edu.achievements or []),
            }
        )

    proj_list: list[dict[str, Any]] = []
    for proj in projects:
        proj_list.append(
            {
                "id": proj.id,
                "title": proj.title,
                "summary": proj.summary,
                "description": proj.description,
                "category": proj.category,
                "technologies": list(proj.technologies or []),
                "github_url": proj.github_url,
                "live_url": proj.live_url,
                "start_date": proj.start_date.isoformat()[:7] if proj.start_date else None,
                "end_date": "Present" if proj.is_ongoing else (proj.end_date.isoformat()[:7] if proj.end_date else None),
                "is_ongoing": proj.is_ongoing,
                "featured": proj.featured,
            }
        )

    exp_list: list[dict[str, Any]] = []
    leadership_list: list[dict[str, Any]] = []
    for exp in experiences:
        linked_skills = [
            link.skill.name
            for link in exp.skill_links
            if link.skill is not None
        ]
        entry = {
            "id": exp.id,
            "type": exp.type,
            "role": exp.role,
            "organization": exp.organization,
            "location": exp.location or ("Remote" if exp.is_remote else None),
            "organization_url": exp.organization_url,
            "start_date": exp.start_date.isoformat()[:7],
            "end_date": "Present" if exp.is_current else (exp.end_date.isoformat()[:7] if exp.end_date else None),
            "is_current": exp.is_current,
            "description": exp.description,
            "highlights": list(exp.highlights or []),
            "skills": linked_skills,
        }
        if exp.type in ("leadership", "volunteering"):
            leadership_list.append(entry)
        else:
            exp_list.append(entry)

    cert_list: list[dict[str, Any]] = [
        {
            "id": cert.id,
            "name": cert.name,
            "issuer": cert.issuer,
            "category": cert.category,
            "issue_date": cert.issue_date.isoformat()[:7] if cert.issue_date else None,
            "credential_id": cert.credential_id,
            "verification_url": cert.verification_url,
        }
        for cert in certificates
    ]

    ach_list: list[dict[str, Any]] = []
    pub_list: list[dict[str, Any]] = []
    for ach in achievements_raw:
        item = {
            "id": ach.id,
            "title": ach.title,
            "category": ach.category,
            "organization": ach.organization,
            "date": ach.date.isoformat()[:7] if ach.date else None,
            "description": ach.description,
            "featured": ach.featured,
        }
        if ach.category == "publication":
            pub_list.append(item)
        elif ach.category == "leadership":
            leadership_list.append(
                {
                    "id": ach.id,
                    "type": "leadership",
                    "role": ach.title,
                    "organization": ach.organization or "Leadership",
                    "location": None,
                    "organization_url": None,
                    "start_date": ach.date.isoformat()[:7] if ach.date else None,
                    "end_date": None,
                    "is_current": False,
                    "description": ach.description,
                    "highlights": [],
                    "skills": [],
                }
            )
        else:
            ach_list.append(item)

    missing_notices: list[str] = []
    if not profile or not profile.phone:
        missing_notices.append("Phone number is not set in your Folio360 profile.")
    if not profile or not profile.bio:
        missing_notices.append("Profile bio is empty; AI will summarize using your recorded projects and education.")
    if not edu_list:
        missing_notices.append("No education records found in Folio360.")
    if not skills_list:
        missing_notices.append("No skills listed in the Skills module yet.")
    if not proj_list:
        missing_notices.append("No projects found in the Projects module.")
    if not exp_list:
        missing_notices.append("No internship or work experience recorded yet.")

    return Folio360ResumeContext(
        user_id=user.id,
        full_name=full_name,
        headline=profile.headline if profile else None,
        email=(profile.contact_email if profile and profile.contact_email else user.email),
        phone=profile.phone if profile else None,
        location=profile.location if profile else None,
        linkedin=links.get("linkedin"),
        github=github_url,
        website=profile.website if profile else None,
        bio=profile.bio if profile else None,
        interests=list(profile.interests or []) if profile else [],
        activities=[
            {"key": a.activity_key, "label": a.custom_label, "description": a.description}
            for a in (profile.activities if profile else [])
        ],
        education=edu_list,
        projects=proj_list,
        skills=skills_list,
        experience=exp_list,
        certificates=cert_list,
        achievements=ach_list,
        leadership=leadership_list,
        publications=pub_list,
        missing_info_notices=missing_notices,
    )
