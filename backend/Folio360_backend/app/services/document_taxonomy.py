"""Central deterministic document taxonomy and destination routing rules for Quick Sort."""

from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from app.schemas.document import DocumentCategory, DocumentUploadDestination
else:
    DocumentCategory = str
    DocumentUploadDestination = str

_VALID_CATEGORIES: frozenset[str] = frozenset(
    {"marksheet", "certificate", "resume", "identity", "project_report", "other"}
)
_VALID_DESTINATIONS: frozenset[str] = frozenset(
    {"education", "document_vault", "certificates", "experience"}
)

CanonicalDocumentType = Literal[
    # Education
    "semester_marksheet",
    "grade_card",
    "academic_transcript",
    "diploma_certificate",
    "degree_certificate",
    "academic_record",
    "other_academic_document",
    # Certificates
    "course_completion_certificate",
    "professional_certification",
    "workshop_certificate",
    "participation_certificate",
    "achievement_certificate",
    "other_certificate",
    # Experience
    "internship_offer_letter",
    "internship_completion_letter",
    "internship_experience_letter",
    "experience_letter",
    "employment_confirmation_letter",
    "appointment_letter",
    "relieving_letter",
    "other_experience_document",
    # Document Vault
    "identity_document",
    "resume",
    "project_report",
    "personal_document",
    "other_document",
]

CANONICAL_DOCUMENT_TYPES: tuple[str, ...] = (
    # Education
    "semester_marksheet",
    "grade_card",
    "academic_transcript",
    "diploma_certificate",
    "degree_certificate",
    "academic_record",
    "other_academic_document",
    # Certificates
    "course_completion_certificate",
    "professional_certification",
    "workshop_certificate",
    "participation_certificate",
    "achievement_certificate",
    "other_certificate",
    # Experience
    "internship_offer_letter",
    "internship_completion_letter",
    "internship_experience_letter",
    "experience_letter",
    "employment_confirmation_letter",
    "appointment_letter",
    "relieving_letter",
    "other_experience_document",
    # Document Vault
    "identity_document",
    "resume",
    "project_report",
    "personal_document",
    "other_document",
)

LEGACY_BROAD_DOCUMENT_TYPES: tuple[str, ...] = (
    "academic",
    "certificate",
    "professional",
    "identity",
    "project",
    "other",
)

ALL_PERSISTABLE_AI_SORT_DOCUMENT_TYPES: tuple[str, ...] = (
    *CANONICAL_DOCUMENT_TYPES,
    *LEGACY_BROAD_DOCUMENT_TYPES,
)


@dataclass(frozen=True, slots=True)
class DocumentRoutingDecision:
    """Deterministic routing output separating identity, Vault category, and destination."""

    document_type: str
    suggested_category: DocumentCategory
    suggested_destination: DocumentUploadDestination


_CANONICAL_ROUTING_TABLE: dict[str, tuple[DocumentCategory, DocumentUploadDestination]] = {
    # Education
    "semester_marksheet": ("marksheet", "education"),
    "grade_card": ("marksheet", "education"),
    "academic_transcript": ("marksheet", "education"),
    "diploma_certificate": ("certificate", "education"),
    "degree_certificate": ("certificate", "education"),
    "academic_record": ("marksheet", "education"),
    "other_academic_document": ("marksheet", "education"),
    # Certificates
    "course_completion_certificate": ("certificate", "certificates"),
    "professional_certification": ("certificate", "certificates"),
    "workshop_certificate": ("certificate", "certificates"),
    "participation_certificate": ("certificate", "certificates"),
    "achievement_certificate": ("certificate", "certificates"),
    "other_certificate": ("certificate", "certificates"),
    # Experience
    "internship_offer_letter": ("other", "experience"),
    "internship_completion_letter": ("other", "experience"),
    "internship_experience_letter": ("other", "experience"),
    "experience_letter": ("other", "experience"),
    "employment_confirmation_letter": ("other", "experience"),
    "appointment_letter": ("other", "experience"),
    "relieving_letter": ("other", "experience"),
    "other_experience_document": ("other", "experience"),
    # Document Vault
    "identity_document": ("identity", "document_vault"),
    "resume": ("resume", "document_vault"),
    "project_report": ("project_report", "document_vault"),
    "personal_document": ("other", "document_vault"),
    "other_document": ("other", "document_vault"),
}

# Aliases covering legacy subcategories, broad subtypes, and common normalized tokens.
_SUBTYPE_ALIASES: dict[str, str] = {
    "marksheet": "semester_marksheet",
    "transcript": "academic_transcript",
    "diploma": "diploma_certificate",
    "degree": "degree_certificate",
    "completion_certificate": "course_completion_certificate",
    "course_completion": "course_completion_certificate",
    "course_certificate": "course_completion_certificate",
    "workshop": "workshop_certificate",
    "participation": "participation_certificate",
    "achievement": "achievement_certificate",
    "hackathon_certificate": "achievement_certificate",
    "professional_certificate": "professional_certification",
    "offer_letter": "appointment_letter",
    "internship_letter": "internship_completion_letter",
    "student_id": "identity_document",
    "cv": "resume",
    "curriculum_vitae": "resume",
    "project": "project_report",
    "publication": "project_report",
    "research_document": "project_report",
    "unknown": "other_document",
    "miscellaneous": "other_document",
    "other": "other_document",
}

_BROAD_DEFAULTS: dict[str, str] = {
    "academic": "other_academic_document",
    "certificate": "other_certificate",
    "professional": "other_experience_document",
    "identity": "identity_document",
    "project": "project_report",
    "other": "other_document",
}

_NON_SPECIFIC_SUBCATEGORIES: frozenset[str] = frozenset(
    {"unknown", "miscellaneous", "other", "none", "null", "na", "n_a"}
)


def _normalize_token(raw: str | None) -> str:
    if not raw or not isinstance(raw, str):
        return ""
    return raw.strip().lower().replace("-", "_").replace(" ", "_")


def resolve_classification_routing(
    document_type: str | None,
    subcategory: str | None = None,
) -> DocumentRoutingDecision:
    """
    Deterministically map (document_type, subcategory) to:
    - normalized canonical document_type
    - existing Document Vault category
    - Folio360 upload_destination

    Never infers Education solely from the substring 'certificate'; inspects full
    normalized type/subcategory rules and falls back safely to ('other_document', 'other', 'document_vault').
    """
    raw_type = _normalize_token(document_type)
    raw_sub = _normalize_token(subcategory)
    specific_sub = "" if raw_sub in _NON_SPECIFIC_SUBCATEGORIES else raw_sub

    canonical: str | None = None

    # 1. Exact canonical match on document_type takes highest priority
    if raw_type in _CANONICAL_ROUTING_TABLE:
        canonical = raw_type
    # 2. Specific subcategory when broad or secondary type is supplied
    elif specific_sub in _CANONICAL_ROUTING_TABLE:
        canonical = specific_sub
    elif specific_sub in _SUBTYPE_ALIASES:
        canonical = _SUBTYPE_ALIASES[specific_sub]
    # 3. Direct alias on document_type
    elif raw_type in _SUBTYPE_ALIASES:
        canonical = _SUBTYPE_ALIASES[raw_type]
    # 4. Legacy broad AI Sort types
    elif raw_type in _BROAD_DEFAULTS:
        canonical = _BROAD_DEFAULTS[raw_type]
    # 5. Safe unknown fallback
    else:
        canonical = "other_document"

    # Disambiguate legacy broad types with specific subcategory tokens
    if raw_type == "academic" and raw_sub == "marksheet":
        canonical = "semester_marksheet"
    elif raw_type == "professional":
        if raw_sub == "internship":
            canonical = "internship_experience_letter"
        elif raw_sub == "experience":
            canonical = "experience_letter"
        elif raw_sub == "offer_letter":
            canonical = "appointment_letter"

    cat, dest = _CANONICAL_ROUTING_TABLE[canonical]
    assert cat in _VALID_CATEGORIES
    assert dest in _VALID_DESTINATIONS
    return DocumentRoutingDecision(
        document_type=canonical,
        suggested_category=cat,  # type: ignore[arg-type]
        suggested_destination=dest,  # type: ignore[arg-type]
    )
