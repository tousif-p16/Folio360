"""Unit tests for Resume Studio schemas, 6 templates, grounded AI, and error handling."""

import json
import uuid

import httpx
import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.schemas.resume import (
    ResumeAiAssistRequest,
    ResumeConfigUpdateRequest,
    ResumeContentPayload,
    ResumeCreateRequest,
    ResumeCustomSection,
    ResumeCustomSectionItem,
    ResumeEntryItem,
    ResumeJobAnalyzeRequest,
    ResumePersonalConfig,
    ResumeSectionSchema,
    ResumeSkillEntry,
    ResumeUpdateRequest,
)
from app.services.ai_analyzer_provider import (
    AIAnalyzerConfigError,
    AIProviderOutputError,
    AIProviderRateLimitError,
    AIProviderTimeoutError,
)
from app.services.resume_ai_service import (
    analyze_job_description,
    assist_resume_section,
)
from app.services.resume_service import RESUME_TEMPLATES, list_templates


def test_builtin_templates_count_and_keys() -> None:
    templates = list_templates()
    assert len(templates) == 6
    keys = [t.key for t in templates]
    assert keys == [
        "ats_standard",
        "modern_split",
        "professional_classic",
        "tech_engineering",
        "student_fresher",
        "executive_profile",
    ]
    assert templates[0].name == "ATS Standard"


def test_resume_create_validates_blank_title() -> None:
    with pytest.raises(ValidationError):
        ResumeCreateRequest(
            title="   ",
            template_id=RESUME_TEMPLATES[0].id,
        )


def test_section_title_override_enforces_max_80_chars() -> None:
    sec_ok = ResumeSectionSchema(type="summary", enabled=True, order=0, title_override="A" * 80)
    assert len(sec_ok.title_override or "") == 80
    with pytest.raises(ValidationError):
        ResumeSectionSchema(type="summary", enabled=True, order=0, title_override="A" * 81)


def test_resume_create_accepts_content_custom_sections_and_personal_fields() -> None:
    item_id = uuid.uuid4()
    payload = ResumeCreateRequest(
        title="Software Engineer Resume",
        target_role="Backend Engineer",
        status="draft",
        template_id=RESUME_TEMPLATES[0].id,
        personal=ResumePersonalConfig(
            show_email=True,
            show_phone=True,
            show_location=True,
            full_name="Tousif Pasha",
            email="tousif@example.com",
            linkedin="https://linkedin.com/in/tousifpasha",
        ),
        summary="  Focused backend engineer  ",
        sections=[
            ResumeSectionSchema(type="summary", enabled=True, order=0),
            ResumeSectionSchema(type="projects", enabled=True, order=1, item_ids=[item_id]),
            ResumeSectionSchema(type="leadership", enabled=True, order=2),
            ResumeSectionSchema(type="publications", enabled=False, order=3),
        ],
        content=ResumeContentPayload(
            skills=[ResumeSkillEntry(name="Python", category="technical")],
            projects=[
                ResumeEntryItem(
                    title="Folio360",
                    bullets=["  Built REST APIs with FastAPI  ", ""],
                )
            ],
        ),
        custom_sections=[
            ResumeCustomSection(
                title="Patents",
                enabled=True,
                order=4,
                items=[
                    ResumeCustomSectionItem(
                        title="Distributed Consensus Patent",
                        subtitle="USPTO",
                        date="2025",
                        bullets=["  Designed fault-tolerant protocol  ", ""],
                    )
                ],
            )
        ],
    )
    assert payload.title == "Software Engineer Resume"
    assert payload.target_role == "Backend Engineer"
    assert payload.summary == "Focused backend engineer"
    assert payload.content.projects[0].bullets == ["Built REST APIs with FastAPI"]
    assert payload.custom_sections[0].items[0].bullets == ["Designed fault-tolerant protocol"]


def test_resume_update_requires_at_least_one_field() -> None:
    with pytest.raises(ValidationError):
        ResumeUpdateRequest()


def test_resume_config_update_requires_at_least_one_field() -> None:
    with pytest.raises(ValidationError):
        ResumeConfigUpdateRequest()


def test_ai_assist_does_not_fabricate_metrics_in_mock_mode() -> None:
    mock_settings = Settings(ENVIRONMENT="development", AI_ANALYZER_PROVIDER="mock")
    resp = assist_resume_section(
        ResumeAiAssistRequest(
            action="improve_impact",
            section_type="experience",
            text="Worked on backend endpoints for user authentication.",
        ),
        settings=mock_settings,
    )
    assert resp.suggested_text is not None
    assert "Built" in resp.suggested_text
    assert len(resp.missing_metric_prompts) >= 1
    assert "No qualifications" in resp.disclaimer


def test_ai_assist_analyze_project_asks_when_brief() -> None:
    mock_settings = Settings(ENVIRONMENT="development", AI_ANALYZER_PROVIDER="mock")
    resp = assist_resume_section(
        ResumeAiAssistRequest(
            action="analyze_project",
            section_type="projects",
            text="Built app",
        ),
        settings=mock_settings,
    )
    assert len(resp.missing_metric_prompts) >= 1
    assert "brief" in resp.guidance_notes[0].lower()


def test_ai_assist_suggest_skills_separates_documented_and_inferred() -> None:
    mock_settings = Settings(ENVIRONMENT="development", AI_ANALYZER_PROVIDER="mock")
    resp = assist_resume_section(
        ResumeAiAssistRequest(
            action="suggest_skills",
            section_type="skills",
            text="Built REST APIs using FastAPI, PostgreSQL, and Docker.",
        ),
        settings=mock_settings,
    )
    assert "FastAPI" in resp.inferred_skills
    assert "PostgreSQL" in resp.inferred_skills


def test_ai_assist_error_handling_config_rate_limit_timeout_and_bad_json() -> None:
    no_key_settings = Settings(ENVIRONMENT="development", AI_ANALYZER_PROVIDER="gemini", AI_ANALYZER_API_KEY=None)
    with pytest.raises(AIAnalyzerConfigError):
        assist_resume_section(
            ResumeAiAssistRequest(action="improve_writing", text="Built backend services."),
            settings=no_key_settings,
        )

    gemini_settings = Settings(
        ENVIRONMENT="development",
        AI_ANALYZER_PROVIDER="gemini",
        AI_ANALYZER_API_KEY="test-key-not-real",
        AI_ANALYZER_MODEL="gemini-3.5-flash-lite",
    )

    def _rate_limit(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": "rate_limit"})

    with httpx.Client(transport=httpx.MockTransport(_rate_limit)) as client:
        with pytest.raises(AIProviderRateLimitError):
            assist_resume_section(
                ResumeAiAssistRequest(action="improve_writing", text="Built backend services."),
                settings=gemini_settings,
                client=client,
            )

    def _timeout(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    with httpx.Client(transport=httpx.MockTransport(_timeout)) as client:
        with pytest.raises(AIProviderTimeoutError):
            assist_resume_section(
                ResumeAiAssistRequest(action="improve_writing", text="Built backend services."),
                settings=gemini_settings,
                client=client,
            )

    def _malformed(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "not valid json{"}]}}]},
        )

    with httpx.Client(transport=httpx.MockTransport(_malformed)) as client:
        with pytest.raises(AIProviderOutputError):
            assist_resume_section(
                ResumeAiAssistRequest(action="improve_writing", text="Built backend services."),
                settings=gemini_settings,
                client=client,
            )

    def _valid_gemini(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "suggested_text": "Engineered reliable REST APIs.",
                                            "suggested_bullets": [],
                                            "documented_skills": ["Python"],
                                            "inferred_skills": ["FastAPI"],
                                            "missing_metric_prompts": [],
                                            "guidance_notes": ["Tightened phrasing."],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(_valid_gemini)) as client:
        ok = assist_resume_section(
            ResumeAiAssistRequest(action="improve_writing", text="Built APIs."),
            settings=gemini_settings,
            client=client,
        )
        assert ok.suggested_text == "Engineered reliable REST APIs."
        assert ok.documented_skills == ["Python"]
        assert ok.inferred_skills == ["FastAPI"]


def test_job_analyzer_returns_grounded_matches_and_disclaimer() -> None:
    mock_settings = Settings(ENVIRONMENT="development", AI_ANALYZER_PROVIDER="mock")
    resp = analyze_job_description(
        ResumeJobAnalyzeRequest(
            job_description=(
                "Looking for a Backend Engineer skilled in Python, FastAPI, PostgreSQL, "
                "Docker, and Kubernetes to build reliable APIs."
            ),
            skills=["Python", "FastAPI"],
            projects=[{"title": "Folio360", "summary": "Academic portfolio built with FastAPI and PostgreSQL"}],
            experience_bullets=["Worked on API routes."],
        ),
        settings=mock_settings,
    )
    assert "Python" in resp.matching_skills
    assert "FastAPI" in resp.matching_skills
    assert any(p.title == "Folio360" for p in resp.relevant_projects)
    assert "does not guarantee" in resp.disclaimer


def test_generate_resume_from_context_grounds_ids_and_ignores_hallucinations(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace
    from app.schemas.resume import ResumeAiGenerateRequest
    from app.services import resume_ai_service
    from app.services.resume_context_service import Folio360ResumeContext

    proj_id = uuid.uuid4()
    skill_id = uuid.uuid4()
    edu_id = uuid.uuid4()
    hallucinated_id = uuid.uuid4()
    fake_user = SimpleNamespace(id=uuid.uuid4(), full_name="Tousif Pasha", email="tousif@example.com")

    ctx = Folio360ResumeContext(
        user_id=fake_user.id,
        full_name="Tousif Pasha",
        headline="CS Student",
        email="tousif@example.com",
        phone=None,
        location="Bengaluru",
        linkedin=None,
        github="https://github.com/tousif",
        website=None,
        bio="CS undergraduate building FastAPI apps.",
        education=[
            {
                "id": edu_id,
                "title": "B.E. — Computer Science",
                "degree": "B.E.",
                "branch": "Computer Science",
                "specialization": None,
                "institution": "KSSEM",
                "university_or_board": "VTU",
                "location": "Bengaluru, India",
                "start_year": "2023",
                "end_year": "Present",
                "is_current": True,
                "grade": "CGPA: 8.8",
                "description": None,
                "achievements": ["Dean's List"],
            }
        ],
        projects=[
            {
                "id": proj_id,
                "title": "Folio360",
                "summary": "Portfolio platform",
                "description": "Built backend routes with FastAPI.",
                "category": "Web Platform",
                "technologies": ["Python", "FastAPI"],
                "github_url": "https://github.com/tousif/folio360",
                "live_url": None,
                "start_date": None,
                "end_date": None,
                "is_ongoing": False,
                "featured": True,
            }
        ],
        skills=[{"id": skill_id, "name": "FastAPI", "category": "technical", "proficiency": "advanced"}],
        missing_info_notices=["Work experience not recorded yet — left out rather than invented."],
    )

    monkeypatch.setattr(resume_ai_service, "gather_user_resume_context", lambda db, user: ctx)

    gemini_settings = Settings(
        ENVIRONMENT="development",
        AI_ANALYZER_PROVIDER="gemini",
        AI_ANALYZER_API_KEY="test-key-not-real",
        AI_ANALYZER_MODEL="gemini-3.5-flash-lite",
    )

    def _gemini_with_hallucinated_id(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "summary": "Computer Science undergraduate focused on FastAPI backend systems.",
                                            "section_order": ["summary", "projects", "skills", "education"],
                                            "ordered_skill_ids": [str(hallucinated_id), str(skill_id)],
                                            "project_updates": [
                                                {
                                                    "id": str(proj_id),
                                                    "summary": "Full-stack academic portfolio system.",
                                                    "bullets": ["Engineered REST APIs using FastAPI."],
                                                },
                                                {
                                                    "id": str(hallucinated_id),
                                                    "summary": "Fabricated project",
                                                    "bullets": ["Invented metric 99%"],
                                                },
                                            ],
                                            "experience_updates": [],
                                            "generation_notes": ["Prioritized backend projects first."],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            },
        )

    req = ResumeAiGenerateRequest(
        purpose="Software Engineer",
        template_id=RESUME_TEMPLATES[0].id,
        selected_education_ids=[edu_id],
        selected_project_ids=[proj_id],
        selected_skill_ids=[skill_id],
        selected_experience_ids=[],
        selected_certificate_ids=[],
        selected_achievement_ids=[],
        selected_leadership_ids=[],
        selected_publication_ids=[],
    )

    with httpx.Client(transport=httpx.MockTransport(_gemini_with_hallucinated_id)) as client:
        res = resume_ai_service.generate_resume_from_context(
            db=None,  # type: ignore[arg-type]
            user=fake_user,  # type: ignore[arg-type]
            payload=req,
            settings=gemini_settings,
            client=client,
        )

    assert res.resume_draft.target_role == "Software Engineer"
    assert res.resume_draft.summary == "Computer Science undergraduate focused on FastAPI backend systems."
    assert [e.title for e in res.resume_draft.content.education] == ["B.E. — Computer Science"]
    assert [p.title for p in res.resume_draft.content.projects] == ["Folio360"]
    assert res.resume_draft.content.projects[0].bullets == ["Engineered REST APIs using FastAPI."]
    assert [s.name for s in res.resume_draft.content.skills] == ["FastAPI"]
    assert res.resume_draft.content.experience == []
    assert "Prioritized backend projects first." in res.generation_notes
    assert any("not recorded" in n for n in res.missing_info_notices)
    assert "No qualifications" in res.disclaimer
