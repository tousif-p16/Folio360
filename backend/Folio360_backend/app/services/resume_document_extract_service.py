"""Extract structured resume-ready entries from trusted Document Vault files."""

from __future__ import annotations

import base64
import json
import logging
import re
from typing import Any, Literal
from urllib.parse import quote
import uuid

import httpx
import pymupdf
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.exceptions import ValidationAppError
from app.models.document import Document
from app.services.ai_analyzer_provider import _strip_json_fences, get_shared_http_client
from app.services.document_preprocessor import get_pdf_page_count, prepare_image_document
from app.services.document_service import _assert_document_accessible
from app.services.storage_service import build_primary_document_storage

logger = logging.getLogger("folio360.resumes.doc_extract")

ResumeExtractTargetSection = Literal[
    "certificates",
    "education",
    "experience",
    "projects",
    "achievements",
]

_EXTRACT_PROMPT = """You are a precise resume writer extracting structured information from an uploaded user document (certificate, marksheet, internship/experience letter, project report, or award).
Return ONLY valid JSON matching this schema:
{
  "target_section": "certificates" | "education" | "experience" | "projects" | "achievements",
  "title": "concise resume entry title (e.g. course/certificate name, degree, role, or project title)",
  "subtitle": "issuing organization, institution, or company name (or null)",
  "date": "YYYY-MM or YYYY (or null if unknown)",
  "description": "1 concise, natural resume-ready sentence summarizing what the document proves or covers (or null)",
  "bullets": ["up to 3 short resume bullet points grounded strictly in the document"],
  "tags": ["up to 5 concise topic/skill keywords"]
}
Rules:
- Never invent facts, grades, dates, or organizations not supported by the document.
- Prefer the actual course/credential/degree/project title from the document rather than raw UUID filenames.
- Keep description and bullets crisp and professional for a resume."""


def _default_target_section(doc: Document) -> ResumeExtractTargetSection:
    if doc.upload_destination == "certificates" or doc.category == "certificate":
        return "certificates"
    if doc.upload_destination == "education" or doc.category == "marksheet":
        return "education"
    if doc.upload_destination == "experience":
        return "experience"
    if doc.category == "project_report":
        return "projects"
    return "certificates"


def _extract_raw_text(doc: Document, data: bytes, *, settings: Settings) -> str:
    if doc.mime_type == "application/pdf":
        chunks: list[str] = []
        try:
            page_count = min(get_pdf_page_count(data), 3)
            with pymupdf.open(stream=data, filetype="pdf") as pdf:
                for idx in range(page_count):
                    txt = (pdf.load_page(idx).get_text("text") or "").strip()
                    if txt:
                        chunks.append(txt)
        except Exception as exc:
            logger.warning("PDF text extraction fallback failed: %s", type(exc).__name__)
        return "\n".join(chunks).strip()

    try:
        prepared = prepare_image_document(data, settings=settings)
        return (prepared.extracted_text or "").strip()
    except Exception as exc:
        logger.warning("Image OCR extraction fallback failed: %s", type(exc).__name__)
        return ""


def _clean_human_title(raw: str) -> str:
    cleaned = re.sub(r"[_\-]+", " ", raw).strip()
    return re.sub(r"\s+", " ", cleaned)[:160]


def _heuristic_extract(doc: Document, raw_text: str) -> dict[str, Any]:
    target = _default_target_section(doc)
    lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]

    title = _clean_human_title(doc.title)
    if re.fullmatch(r"[0-9a-f]{8}(?:\s+[0-9a-f]{4}){3}\s+[0-9a-f]{12}", title, re.IGNORECASE):
        for ln in lines:
            if 4 <= len(ln) <= 90 and not re.search(r"certificate\s+id|verify|http", ln, re.I):
                title = ln
                break

    subtitle: str | None = None
    for ln in lines[:8]:
        if re.search(r"infosys|coursera|udemy|google|aws|microsoft|nptel|university|institute|college", ln, re.I):
            subtitle = ln[:120]
            break

    date_match = re.search(r"\b(20\d{2}|19\d{2})\b", raw_text)
    date_val = date_match.group(1) if date_match else None

    description = doc.notes.strip() if doc.notes and doc.notes.strip() else None
    if not description and lines:
        snippet = " ".join(lines[:4])[:220]
        if snippet:
            description = snippet

    return {
        "document_id": str(doc.id),
        "document_title": doc.title,
        "category": doc.category,
        "target_section": target,
        "title": title or doc.title,
        "subtitle": subtitle,
        "date": date_val,
        "description": description,
        "bullets": [],
        "tags": [],
    }


def _extract_with_gemini(
    doc: Document,
    *,
    data: bytes,
    raw_text: str,
    settings: Settings,
) -> dict[str, Any] | None:
    if settings.AI_ANALYZER_PROVIDER != "gemini" or settings.AI_ANALYZER_API_KEY is None:
        return None

    api_key = settings.AI_ANALYZER_API_KEY.get_secret_value().strip()
    if not api_key:
        return None

    endpoint = (
        f"{settings.AI_ANALYZER_BASE_URL.rstrip('/')}/v1beta/models/"
        f"{quote(settings.AI_ANALYZER_MODEL.strip(), safe='.-_:')}:generateContent"
    )
    hint = (
        f"Filename: {doc.original_filename}\n"
        f"Title: {doc.title}\n"
        f"Category: {doc.category}\n"
        f"Destination: {doc.upload_destination}\n"
        f"Extracted text:\n{raw_text[:4000] if raw_text else '[See attached file]'}"
    )
    parts: list[dict[str, Any]] = [{"text": f"{_EXTRACT_PROMPT}\n\n{hint}"}]
    if len(data) <= 4 * 1024 * 1024:
        parts.append(
            {
                "inline_data": {
                    "mime_type": doc.mime_type,
                    "data": base64.b64encode(data).decode("ascii"),
                }
            }
        )

    body = {
        "contents": [{"parts": parts}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }
    try:
        client: httpx.Client = get_shared_http_client(settings)
        resp = client.post(
            endpoint,
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": api_key,
            },
            json=body,
            timeout=min(settings.AI_ANALYZER_TIMEOUT_SECONDS, 25.0),
        )
        if resp.status_code != 200:
            return None
        payload = resp.json()
        candidates = payload.get("candidates") or []
        if not candidates:
            return None
        text_parts = candidates[0].get("content", {}).get("parts") or []
        raw_json = "".join(p.get("text", "") for p in text_parts if isinstance(p, dict))
        parsed = json.loads(_strip_json_fences(raw_json))
        if not isinstance(parsed, dict):
            return None

        allowed_sections = {"certificates", "education", "experience", "projects", "achievements"}
        target = parsed.get("target_section")
        if target not in allowed_sections:
            target = _default_target_section(doc)

        bullets = [
            str(b).strip()[:240]
            for b in (parsed.get("bullets") or [])
            if isinstance(b, str) and b.strip()
        ][:3]
        tags = [
            str(t).strip()[:60]
            for t in (parsed.get("tags") or [])
            if isinstance(t, str) and t.strip()
        ][:5]

        return {
            "document_id": str(doc.id),
            "document_title": doc.title,
            "category": doc.category,
            "target_section": target,
            "title": str(parsed.get("title") or doc.title).strip()[:160],
            "subtitle": (str(parsed["subtitle"]).strip()[:140] if parsed.get("subtitle") else None),
            "date": (str(parsed["date"]).strip()[:32] if parsed.get("date") else None),
            "description": (
                str(parsed["description"]).strip()[:500] if parsed.get("description") else None
            ),
            "bullets": bullets,
            "tags": tags,
        }
    except Exception as exc:
        logger.warning("Gemini resume doc extraction skipped: %s", type(exc).__name__)
        return None


def extract_documents_for_resume(
    db: Session,
    *,
    user_id: uuid.UUID,
    document_ids: list[uuid.UUID],
    settings: Settings,
) -> list[dict[str, Any]]:
    """Extract resume-ready entries from user-owned ready Document Vault records."""
    unique_ids = list(dict.fromkeys(document_ids))
    if not unique_ids:
        return []
    if len(unique_ids) > 25:
        raise ValidationAppError(
            message="Too many documents requested",
            public_message="Select at most 25 documents per import.",
            error_code="VALIDATION_ERROR",
        )

    docs = db.execute(
        select(Document).where(
            Document.user_id == user_id,
            Document.id.in_(unique_ids),
            Document.is_deleted.is_(False),
        )
    ).scalars().all()
    docs_by_id = {doc.id: doc for doc in docs}

    backend, _, _ = build_primary_document_storage(settings)
    results: list[dict[str, Any]] = []

    for doc_id in unique_ids:
        doc = docs_by_id.get(doc_id)
        if doc is None:
            continue
        _assert_document_accessible(
            doc,
            trusted_namespace=settings.DOCUMENT_TRUSTED_NAMESPACE,
            for_content_stream=True,
        )
        raw_bytes = backend.read_bytes(storage_key=doc.storage_key)
        raw_text = _extract_raw_text(doc, raw_bytes, settings=settings)
        extracted = _extract_with_gemini(
            doc, data=raw_bytes, raw_text=raw_text, settings=settings
        )
        if extracted is None:
            extracted = _heuristic_extract(doc, raw_text)
        results.append(extracted)

    return results
