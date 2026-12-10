"""Pydantic v2 request and response schemas for Resume Studio."""

from datetime import datetime
from typing import Literal
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ResumeMode = Literal["standard", "tailored"]
ResumeStatus = Literal["draft", "ready"]
ResumeLinkKey = Literal["linkedin", "github", "website"]
ResumeSectionType = Literal[
    "summary",
    "education",
    "academics",
    "skills",
    "projects",
    "experience",
    "certificates",
    "achievements",
    "leadership",
    "publications",
]

ResumeAiAction = Literal[
    "improve_writing",
    "rewrite_professionally",
    "make_concise",
    "convert_to_bullets",
    "improve_impact",
    "generate_summary",
    "suggest_skills",
    "analyze_project",
]


class ResumeTemplateResponse(BaseModel):
    """Built-in Resume Studio template metadata."""

    id: uuid.UUID
    key: str
    name: str
    description: str
    preview_image_url: str


class ResumeTemplateListResponse(BaseModel):
    """Response payload for GET /api/v1/resumes/templates."""

    items: list[ResumeTemplateResponse]


class ResumePersonalConfig(BaseModel):
    """Personal header configuration and editable contact fields for a resume."""

    model_config = ConfigDict(extra="forbid")

    show_email: bool = True
    show_phone: bool = False
    show_location: bool = True
    show_links: list[ResumeLinkKey] = Field(
        default_factory=lambda: ["linkedin", "github", "website"]
    )
    full_name: str | None = Field(default=None, max_length=150)
    headline: str | None = Field(default=None, max_length=160)
    email: str | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, max_length=40)
    location: str | None = Field(default=None, max_length=120)
    linkedin: str | None = Field(default=None, max_length=300)
    github: str | None = Field(default=None, max_length=300)
    website: str | None = Field(default=None, max_length=300)
    text_align: Literal["left", "center", "right"] | None = None


class ResumeSectionSchema(BaseModel):
    """Ordered and toggleable built-in resume section configuration."""

    model_config = ConfigDict(extra="forbid")

    type: ResumeSectionType
    enabled: bool = True
    order: int = Field(ge=0, le=50)
    title_override: str | None = Field(default=None, max_length=80)
    text_align: Literal["left", "center", "right"] | None = None
    list_style: Literal["disc", "decimal"] | None = None
    item_ids: list[uuid.UUID] = Field(default_factory=list)

    @field_validator("title_override")
    @classmethod
    def normalize_title_override(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ResumeEntryItem(BaseModel):
    """Editable structured entry inside a resume section (standalone or imported)."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    source_id: uuid.UUID | None = None
    title: str = Field(min_length=1, max_length=180)
    subtitle: str | None = Field(default=None, max_length=180)
    location: str | None = Field(default=None, max_length=120)
    start_date: str | None = Field(default=None, max_length=40)
    end_date: str | None = Field(default=None, max_length=40)
    is_current: bool = False
    grade_or_score: str | None = Field(default=None, max_length=60)
    url: str | None = Field(default=None, max_length=300)
    secondary_url: str | None = Field(default=None, max_length=300)
    tags: list[str] = Field(default_factory=list, max_length=20)
    description: str | None = Field(default=None, max_length=2000)
    bullets: list[str] = Field(default_factory=list, max_length=15)

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Entry title cannot be blank")
        return cleaned

    @field_validator("bullets")
    @classmethod
    def clean_bullets(cls, v: list[str]) -> list[str]:
        return [b.strip()[:350] for b in v if b and b.strip()]

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, v: list[str]) -> list[str]:
        return [t.strip()[:60] for t in v if t and t.strip()]


class ResumeSkillEntry(BaseModel):
    """Editable skill entry stored inside resume content."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    source_id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=80)
    category: str = Field(default="technical", max_length=40)

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Skill name cannot be blank")
        return cleaned


class ResumeContentPayload(BaseModel):
    """Rich editable section entries owned by a specific resume."""

    model_config = ConfigDict(extra="forbid")

    education: list[ResumeEntryItem] = Field(default_factory=list, max_length=30)
    skills: list[ResumeSkillEntry] = Field(default_factory=list, max_length=100)
    projects: list[ResumeEntryItem] = Field(default_factory=list, max_length=30)
    experience: list[ResumeEntryItem] = Field(default_factory=list, max_length=30)
    certificates: list[ResumeEntryItem] = Field(default_factory=list, max_length=40)
    achievements: list[ResumeEntryItem] = Field(default_factory=list, max_length=40)
    leadership: list[ResumeEntryItem] = Field(default_factory=list, max_length=30)
    publications: list[ResumeEntryItem] = Field(default_factory=list, max_length=30)


class ResumeCustomSectionItem(BaseModel):
    """Single entry inside a user-authored custom resume section."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    title: str = Field(min_length=1, max_length=140)
    subtitle: str | None = Field(default=None, max_length=140)
    date: str | None = Field(default=None, max_length=60)
    url: str | None = Field(default=None, max_length=300)
    description: str | None = Field(default=None, max_length=1500)
    bullets: list[str] = Field(default_factory=list, max_length=15)

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Custom section item title cannot be blank")
        return cleaned

    @field_validator("bullets")
    @classmethod
    def clean_bullets(cls, v: list[str]) -> list[str]:
        return [b.strip()[:300] for b in v if b and b.strip()]


class ResumeCustomSection(BaseModel):
    """User-authored custom resume section."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID = Field(default_factory=uuid.uuid4)
    title: str = Field(min_length=1, max_length=100)
    enabled: bool = True
    order: int = Field(ge=0, le=50, default=8)
    items: list[ResumeCustomSectionItem] = Field(default_factory=list, max_length=30)

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Custom section title cannot be blank")
        return cleaned


class ResumeItemOverride(BaseModel):
    """Per-entity resume-only description or bullet overrides."""

    model_config = ConfigDict(extra="forbid")

    bullets: list[str] | None = Field(default=None, max_length=15)
    description: str | None = Field(default=None, max_length=2000)

    @field_validator("bullets")
    @classmethod
    def clean_bullets(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        return [b.strip()[:300] for b in v if b and b.strip()]


class ResumeCreateRequest(BaseModel):
    """Create payload for POST /api/v1/resumes."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=160)
    target_role: str | None = Field(default=None, max_length=160)
    status: ResumeStatus = "draft"
    template_id: uuid.UUID
    mode: ResumeMode = "standard"
    personal: ResumePersonalConfig = Field(default_factory=ResumePersonalConfig)
    summary: str | None = Field(default=None, max_length=2000)
    sections: list[ResumeSectionSchema] = Field(default_factory=list, max_length=25)
    custom_sections: list[ResumeCustomSection] = Field(default_factory=list, max_length=20)
    overrides: dict[uuid.UUID, ResumeItemOverride] = Field(default_factory=dict)
    content: ResumeContentPayload = Field(default_factory=ResumeContentPayload)
    analysis_id: uuid.UUID | None = None

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Resume title cannot be blank")
        return cleaned

    @field_validator("target_role", "summary")
    @classmethod
    def clean_optional_text(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ResumeUpdateRequest(BaseModel):
    """Partial update payload for PATCH /api/v1/resumes/{resume_id}."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=160)
    target_role: str | None = Field(default=None, max_length=160)
    status: ResumeStatus | None = None
    template_id: uuid.UUID | None = None
    mode: ResumeMode | None = None
    personal: ResumePersonalConfig | None = None
    summary: str | None = Field(default=None, max_length=2000)
    sections: list[ResumeSectionSchema] | None = Field(default=None, max_length=25)
    custom_sections: list[ResumeCustomSection] | None = Field(default=None, max_length=20)
    overrides: dict[uuid.UUID, ResumeItemOverride] | None = None
    content: ResumeContentPayload | None = None
    analysis_id: uuid.UUID | None = None

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Resume title cannot be blank")
        return cleaned

    @field_validator("target_role", "summary")
    @classmethod
    def clean_optional_text(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None

    @model_validator(mode="after")
    def ensure_non_empty(self) -> "ResumeUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one field must be provided")
        return self


class ResumeConfigUpdateRequest(BaseModel):
    """Configuration-only update payload for PATCH /api/v1/resumes/{resume_id}/config."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=160)
    target_role: str | None = Field(default=None, max_length=160)
    status: ResumeStatus | None = None
    template_id: uuid.UUID | None = None
    personal: ResumePersonalConfig | None = None
    sections: list[ResumeSectionSchema] | None = Field(default=None, max_length=25)
    custom_sections: list[ResumeCustomSection] | None = Field(default=None, max_length=20)

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Resume title cannot be blank")
        return cleaned

    @model_validator(mode="after")
    def ensure_non_empty(self) -> "ResumeConfigUpdateRequest":
        if not self.model_fields_set:
            raise ValueError("At least one configuration field must be provided")
        return self


class ResumeDuplicateRequest(BaseModel):
    """Optional title override for duplicating a resume."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=160)

    @field_validator("title")
    @classmethod
    def validate_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Resume title cannot be blank")
        return cleaned


class ResumeResponse(BaseModel):
    """Full resume payload returned by CRUD endpoints."""

    id: uuid.UUID
    title: str
    target_role: str | None = None
    status: ResumeStatus = "draft"
    template_id: uuid.UUID
    mode: ResumeMode
    personal: ResumePersonalConfig
    summary: str | None = None
    sections: list[ResumeSectionSchema]
    custom_sections: list[ResumeCustomSection] = Field(default_factory=list)
    overrides: dict[uuid.UUID, ResumeItemOverride] = Field(default_factory=dict)
    content: ResumeContentPayload = Field(default_factory=ResumeContentPayload)
    analysis_id: uuid.UUID | None = None
    last_pdf_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class ResumeSummaryResponse(BaseModel):
    """Compact resume summary for list responses."""

    id: uuid.UUID
    title: str
    target_role: str | None = None
    status: ResumeStatus = "draft"
    mode: ResumeMode
    template_id: uuid.UUID
    updated_at: datetime
    last_pdf_at: datetime | None = None


class ResumeListResponse(BaseModel):
    """Paginated response payload for GET /api/v1/resumes."""

    items: list[ResumeSummaryResponse]
    total: int
    page: int
    page_size: int
    total_pages: int


class ResumePreviewResponse(BaseModel):
    """HTML preview payload for POST /api/v1/resumes/{resume_id}/preview."""

    html: str


class ResumeGeneratePdfRequest(BaseModel):
    """Request payload for POST /api/v1/resumes/{resume_id}/generate-pdf."""

    model_config = ConfigDict(extra="forbid")

    save_to_vault: bool = False


class ResumePdfResponse(BaseModel):
    """Response payload for POST /api/v1/resumes/{resume_id}/generate-pdf."""

    generated_at: datetime
    document_id: uuid.UUID | None = None


class ResumeAiAssistRequest(BaseModel):
    """Request payload for grounded AI Resume Assistant."""

    model_config = ConfigDict(extra="forbid")

    action: ResumeAiAction
    section_type: str = Field(default="summary", max_length=40)
    text: str = Field(default="", max_length=4000)
    target_role: str | None = Field(default=None, max_length=160)
    context_items: list[str] = Field(default_factory=list, max_length=30)


class ResumeAiAssistResponse(BaseModel):
    """Grounded AI Resume Assistant preview response."""

    action: ResumeAiAction
    suggested_text: str | None = None
    suggested_bullets: list[str] = Field(default_factory=list)
    suggested_skills: list[str] = Field(default_factory=list)
    documented_skills: list[str] = Field(default_factory=list)
    inferred_skills: list[str] = Field(default_factory=list)
    missing_metric_prompts: list[str] = Field(default_factory=list)
    guidance_notes: list[str] = Field(default_factory=list)
    disclaimer: str


class ResumeJobAnalyzeRequest(BaseModel):
    """Request payload for grounded Job Description Analyzer."""

    model_config = ConfigDict(extra="forbid")

    job_description: str = Field(min_length=20, max_length=12000)
    target_role: str | None = Field(default=None, max_length=160)
    skills: list[str] = Field(default_factory=list, max_length=120)
    projects: list[dict[str, str]] = Field(default_factory=list, max_length=30)
    experience_bullets: list[str] = Field(default_factory=list, max_length=60)
    summary: str | None = Field(default=None, max_length=2000)
    use_profile_fallback: bool = True


class JobRelevantProject(BaseModel):
    title: str
    reason: str


class JobRelevantExperience(BaseModel):
    title: str
    reason: str


class JobKeywordChecklistItem(BaseModel):
    keyword: str
    status: Literal["matched", "weak", "missing"]
    where_found: str | None = None


class JobBulletSuggestion(BaseModel):
    original: str
    suggestion: str
    reason: str


class ResumeJobAnalyzeResponse(BaseModel):
    """Grounded Job Description analysis against the user's current resume or Folio360 profile."""

    matching_skills: list[str]
    relevant_projects: list[JobRelevantProject]
    relevant_experience: list[JobRelevantExperience] = Field(default_factory=list)
    missing_or_weak_keywords: list[str]
    sections_to_prioritize: list[str]
    reordering_suggestions: list[str] = Field(default_factory=list)
    section_improvements: list[str] = Field(default_factory=list)
    bullet_suggestions: list[JobBulletSuggestion]
    keyword_checklist: list[JobKeywordChecklistItem]
    disclaimer: str


class ContextOptionItem(BaseModel):
    """Selectable Folio360 record surfaced in the AI generation context preview."""

    id: uuid.UUID
    title: str
    subtitle: str | None = None
    meta: str | None = None
    selected_by_default: bool = True


class ResumeContextResponse(BaseModel):
    """Authorized Folio360 profile summary and selectable entries for AI resume generation."""

    full_name: str
    headline: str | None = None
    email: str | None = None
    phone: str | None = None
    location: str | None = None
    linkedin: str | None = None
    github: str | None = None
    website: str | None = None
    bio: str | None = None
    education: list[ContextOptionItem] = Field(default_factory=list)
    projects: list[ContextOptionItem] = Field(default_factory=list)
    skills: list[ContextOptionItem] = Field(default_factory=list)
    experience: list[ContextOptionItem] = Field(default_factory=list)
    certificates: list[ContextOptionItem] = Field(default_factory=list)
    achievements: list[ContextOptionItem] = Field(default_factory=list)
    leadership: list[ContextOptionItem] = Field(default_factory=list)
    publications: list[ContextOptionItem] = Field(default_factory=list)
    missing_info_notices: list[str] = Field(default_factory=list)


class ResumeAiGenerateRequest(BaseModel):
    """Request payload for full grounded AI resume generation from Folio360 data."""

    model_config = ConfigDict(extra="forbid")

    purpose: str = Field(min_length=2, max_length=120)
    custom_target_role: str | None = Field(default=None, max_length=160)
    job_description: str | None = Field(default=None, max_length=12000)
    template_id: uuid.UUID = uuid.UUID("11111111-1111-4111-8111-111111111101")
    include_cgpa: bool = True
    selected_education_ids: list[uuid.UUID] | None = None
    selected_project_ids: list[uuid.UUID] | None = None
    selected_skill_ids: list[uuid.UUID] | None = None
    selected_experience_ids: list[uuid.UUID] | None = None
    selected_certificate_ids: list[uuid.UUID] | None = None
    selected_achievement_ids: list[uuid.UUID] | None = None
    selected_leadership_ids: list[uuid.UUID] | None = None
    selected_publication_ids: list[uuid.UUID] | None = None
    save_draft: bool = False


class ResumeAiGenerateResponse(BaseModel):
    """Generated resume draft payload ready for review, editing, and saving."""

    resume_draft: ResumeCreateRequest
    generation_notes: list[str] = Field(default_factory=list)
    missing_info_notices: list[str] = Field(default_factory=list)
    disclaimer: str
    saved_resume: ResumeResponse | None = None


class ResumeDocumentExtractRequest(BaseModel):
    """Request to extract resume-ready entries from selected uploaded documents."""

    model_config = ConfigDict(extra="forbid")

    document_ids: list[uuid.UUID] = Field(min_length=1, max_length=25)


class ResumeExtractedDocumentEntry(BaseModel):
    """Structured resume entry extracted from an uploaded document."""

    document_id: str
    document_title: str
    category: str
    target_section: Literal[
        "certificates",
        "education",
        "experience",
        "projects",
        "achievements",
    ]
    title: str
    subtitle: str | None = None
    date: str | None = None
    description: str | None = None
    bullets: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)


class ResumeDocumentExtractResponse(BaseModel):
    """List of extracted document entries ready to insert into a resume."""

    items: list[ResumeExtractedDocumentEntry] = Field(default_factory=list)
