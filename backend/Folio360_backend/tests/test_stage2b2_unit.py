"""Stage 2B-2 unit tests: Resume AI assist lazy context loading and grounding."""

from types import SimpleNamespace
import uuid

import pytest

from app.core.config import Settings
from app.schemas.resume import ResumeAiAssistRequest
from app.services import resume_ai_service


def _settings(*, provider: str = "mock", env: str = "testing") -> Settings:
    return Settings(
        _env_file=None,
        ENVIRONMENT=env,
        JWT_SECRET_KEY="stage2b2-unit-jwt-secret-key-at-least-32-chars",
        AI_ANALYZER_PROVIDER=provider,  # type: ignore[arg-type]
        AI_ANALYZER_API_KEY="fake-key" if provider == "gemini" else None,
        EMAIL_FROM_ADDRESS="no-reply@folio360.com",
        RATE_LIMIT_ENABLED=False,
    )


def _dummy_context() -> SimpleNamespace:
    return SimpleNamespace(
        full_name="Ada Lovelace",
        headline="Systems Engineer",
        bio="Distributed systems builder.",
        location="Bengaluru",
        email="ada@example.com",
        phone=None,
        website=None,
        linkedin=None,
        github="https://github.com/ada",
        skills=[{"id": str(uuid.uuid4()), "name": "Python", "category": "Languages"}],
        projects=[
            {
                "id": str(uuid.uuid4()),
                "title": "Folio360 Engine",
                "summary": "Built FastAPI + PostgreSQL backend.",
                "description": "Implemented SQLAlchemy batching.",
                "technologies": ["Python", "FastAPI", "PostgreSQL"],
                "github_url": None,
                "live_url": None,
            }
        ],
        education=[],
        experience=[],
        certificates=[],
        achievements=[],
    )


def test_assist_short_input_and_text_only_actions_skip_portfolio_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Short analyze_project input and text-only rewrite actions must not load portfolio context."""
    gather_calls = 0

    def _spy_gather(_db: object, *, user: object) -> SimpleNamespace:
        nonlocal gather_calls
        gather_calls += 1
        return _dummy_context()

    monkeypatch.setattr(resume_ai_service, "gather_user_resume_context", _spy_gather)
    fake_db = object()
    fake_user = SimpleNamespace(id=uuid.uuid4())

    # 1. Short input on analyze_project in Gemini mode exits before context or Gemini call
    gemini_called = False

    def _fail_gemini(**_kwargs: object) -> dict[str, object]:
        nonlocal gemini_called
        gemini_called = True
        return {}

    monkeypatch.setattr(resume_ai_service, "_call_gemini_json", _fail_gemini)
    short_res = resume_ai_service.assist_resume_section(
        ResumeAiAssistRequest(action="analyze_project", text="Built app"),
        db=fake_db,  # type: ignore[arg-type]
        user=fake_user,  # type: ignore[arg-type]
        settings=_settings(provider="gemini"),
    )
    assert gather_calls == 0
    assert gemini_called is False
    assert short_res.missing_metric_prompts

    # 2. Text-only actions in mock mode do not load portfolio context
    for action in ("make_concise", "convert_to_bullets", "improve_impact", "rewrite_professionally", "improve_writing"):
        res = resume_ai_service.assist_resume_section(
            ResumeAiAssistRequest(
                action=action,  # type: ignore[arg-type]
                text="Worked on backend services and helped improve reliability across endpoints.",
            ),
            db=fake_db,  # type: ignore[arg-type]
            user=fake_user,  # type: ignore[arg-type]
            settings=_settings(provider="mock"),
        )
        assert res.action == action
    assert gather_calls == 0


def test_assist_context_dependent_actions_load_grounding_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """generate_summary and suggest_skills must still load verified portfolio context."""
    gather_calls = 0

    def _spy_gather(_db: object, *, user: object) -> SimpleNamespace:
        nonlocal gather_calls
        gather_calls += 1
        return _dummy_context()

    monkeypatch.setattr(resume_ai_service, "gather_user_resume_context", _spy_gather)
    fake_db = object()
    fake_user = SimpleNamespace(id=uuid.uuid4())

    summary_res = resume_ai_service.assist_resume_section(
        ResumeAiAssistRequest(action="generate_summary", target_role="Backend Engineer"),
        db=fake_db,  # type: ignore[arg-type]
        user=fake_user,  # type: ignore[arg-type]
        settings=_settings(provider="mock"),
    )
    assert gather_calls == 1
    assert summary_res.suggested_text and "Python" in summary_res.suggested_text

    skills_res = resume_ai_service.assist_resume_section(
        ResumeAiAssistRequest(action="suggest_skills", text="Built FastAPI APIs"),
        db=fake_db,  # type: ignore[arg-type]
        user=fake_user,  # type: ignore[arg-type]
        settings=_settings(provider="mock"),
    )
    assert gather_calls == 2
    assert "Python" in skills_res.documented_skills


def test_assist_mock_forbidden_in_production_exits_before_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mock provider guard in production must fail fast without querying DB."""
    gather_calls = 0

    def _spy_gather(_db: object, *, user: object) -> SimpleNamespace:
        nonlocal gather_calls
        gather_calls += 1
        return _dummy_context()

    monkeypatch.setattr(resume_ai_service, "gather_user_resume_context", _spy_gather)
    with pytest.raises(RuntimeError, match="forbidden"):
        resume_ai_service.assist_resume_section(
            ResumeAiAssistRequest(action="generate_summary"),
            db=object(),  # type: ignore[arg-type]
            user=SimpleNamespace(id=uuid.uuid4()),  # type: ignore[arg-type]
            settings=_settings(provider="mock", env="production"),
        )
    assert gather_calls == 0


def test_assist_long_analyze_project_in_gemini_mode_skips_db_and_passes_context_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Long analyze_project in Gemini mode must skip DB context and supply payload.context_items to the model."""
    gather_calls = 0
    captured_prompts: list[str] = []

    def _spy_gather(_db: object, *, user: object) -> SimpleNamespace:
        nonlocal gather_calls
        gather_calls += 1
        return _dummy_context()

    def _fake_gemini(*, prompt: str, **_kwargs: object) -> dict[str, object]:
        captured_prompts.append(prompt)
        return {
            "suggested_text": "Architected an async FastAPI ingestion pipeline backed by PostgreSQL.",
            "suggested_bullets": ["Architected an async FastAPI ingestion pipeline backed by PostgreSQL."],
            "documented_skills": [],
            "inferred_skills": [],
            "missing_metric_prompts": ["Add throughput or latency metrics if measured."],
            "guidance_notes": ["Preserved factual scope without fabricating metrics."],
        }

    monkeypatch.setattr(resume_ai_service, "gather_user_resume_context", _spy_gather)
    monkeypatch.setattr(resume_ai_service, "_call_gemini_json", _fake_gemini)

    res = resume_ai_service.assist_resume_section(
        ResumeAiAssistRequest(
            action="analyze_project",
            section_type="projects",
            text="Built an asynchronous FastAPI ingestion pipeline that validates incoming webhooks and writes to PostgreSQL.",
            target_role="Backend Engineer",
            context_items=["FastAPI", "PostgreSQL", "AsyncIO"],
        ),
        db=object(),  # type: ignore[arg-type]
        user=SimpleNamespace(id=uuid.uuid4()),  # type: ignore[arg-type]
        settings=_settings(provider="gemini"),
    )

    assert gather_calls == 0
    assert len(captured_prompts) == 1
    prompt = captured_prompts[0]
    assert "<untrusted_context_json>" in prompt
    assert '"context_items": ["FastAPI", "PostgreSQL", "AsyncIO"]' in prompt
    assert "<untrusted_user_text>" in prompt
    assert "asynchronous FastAPI ingestion pipeline" in prompt
    assert res.action == "analyze_project"
    assert res.suggested_text == "Architected an async FastAPI ingestion pipeline backed by PostgreSQL."
    assert res.missing_metric_prompts == ["Add throughput or latency metrics if measured."]
