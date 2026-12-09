"""Business-logic service for private sharing links and privacy-conscious portfolio analytics."""

import base64
from datetime import datetime, timedelta, timezone
import hashlib
import ipaddress
import math
import os
import secrets
from typing import Any, Literal
from urllib.parse import urlparse
import uuid

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError, ValidationAppError
from app.models.certificate import Achievement, Certificate
from app.models.document import Document
from app.models.education import Education
from app.models.experience import Experience
from app.models.profile import UserProfile
from app.models.project import Project
from app.models.resume import Resume
from app.models.sharing import PortfolioViewDailyStat, PortfolioViewEvent, ShareLink
from app.models.skill import Skill
from app.models.user import User
from app.schemas.sharing import (
    PortfolioAnalyticsResponse,
    PortfolioRecentView,
    PortfolioViewSource,
    PortfolioViewTrendPoint,
    ShareItemInput,
    ShareItemSummary,
    ShareLinkCreateRequest,
    ShareLinkListResponse,
    ShareLinkResponse,
    ShareLinkStatus,
    ShareLinkUpdateRequest,
    SharedBundleItem,
    SharedBundleOwner,
    SharedBundleResponse,
)
from app.services import document_service, profile_service


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _normalize_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _hash_share_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _derive_share_token_key(settings: Settings) -> bytes:
    """Derive a deterministic 32-byte AES-256-GCM key for share-link token recovery."""
    return hashlib.sha256(
        f"folio360:share-token:v1:{settings.JWT_SECRET_KEY}".encode("utf-8")
    ).digest()


def _encrypt_share_token(
    raw_token: str,
    *,
    user_id: uuid.UUID,
    token_prefix: str,
    settings: Settings,
) -> str:
    """Encrypt an active share token with AES-256-GCM bound to owner and prefix AAD."""
    key = _derive_share_token_key(settings)
    nonce = os.urandom(12)
    aad = f"share_link:{user_id}:{token_prefix}".encode("utf-8")
    ct_with_tag = AESGCM(key).encrypt(nonce, raw_token.encode("utf-8"), aad)
    return base64.urlsafe_b64encode(nonce + ct_with_tag).decode("ascii")


def _decrypt_share_token(
    ciphertext: str,
    *,
    user_id: uuid.UUID,
    token_prefix: str,
    settings: Settings,
) -> str | None:
    """Recover an encrypted share token if valid, returning None on tamper or mismatch."""
    try:
        padded = ciphertext + "=" * (-len(ciphertext) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        if len(raw) < 12 + 16 + 1:
            return None
        nonce = raw[:12]
        ct_with_tag = raw[12:]
        key = _derive_share_token_key(settings)
        aad = f"share_link:{user_id}:{token_prefix}".encode("utf-8")
        plaintext = AESGCM(key).decrypt(nonce, ct_with_tag, aad)
        return plaintext.decode("utf-8")
    except (ValueError, UnicodeDecodeError, InvalidTag):
        return None


def _compute_status(link: ShareLink, now: datetime | None = None) -> ShareLinkStatus:
    ref = now or _now_utc()
    if link.revoked_at is not None:
        return "revoked"
    if _normalize_utc(link.expires_at) <= ref:
        return "expired"
    return "active"


def _batch_fetch_owned_share_entities(
    db: Session,
    *,
    user_id: uuid.UUID,
    ids_by_type: dict[str, set[uuid.UUID]],
) -> dict[str, dict[uuid.UUID, Any]]:
    """Batch-fetch owned shareable entities grouped by item type (max 1 query per type)."""
    fetched: dict[str, dict[uuid.UUID, Any]] = {}
    model_map: dict[str, Any] = {
        "education": Education,
        "project": Project,
        "certificate": Certificate,
        "experience": Experience,
        "achievement": Achievement,
        "skill": Skill,
        "document": Document,
        "resume": Resume,
    }
    for item_type, item_ids in ids_by_type.items():
        model = model_map.get(item_type)
        if model is None or not item_ids:
            continue
        stmt = select(model).where(model.id.in_(item_ids), model.user_id == user_id)
        if item_type == "document":
            stmt = stmt.where(
                Document.storage_state == "trusted",
                Document.processing_status == "ready",
            )
        rows = db.execute(stmt).scalars().all()
        fetched[item_type] = {row.id: row for row in rows}
    return fetched


def _resolve_owned_items(
    db: Session,
    *,
    user_id: uuid.UUID,
    items: list[ShareItemInput],
) -> list[dict[str, Any]]:
    ids_by_type: dict[str, set[uuid.UUID]] = {}
    for item in items:
        ids_by_type.setdefault(item.type, set()).add(item.id)

    fetched = _batch_fetch_owned_share_entities(
        db, user_id=user_id, ids_by_type=ids_by_type
    )

    resolved: list[dict[str, Any]] = []
    for item in items:
        row = fetched.get(item.type, {}).get(item.id)
        label: str | None = None
        if row is not None:
            if item.type == "education":
                label = f"{row.degree} — {row.institution}"
            elif item.type == "project":
                label = row.title
            elif item.type == "certificate":
                label = f"{row.name} ({row.issuer})"
            elif item.type == "experience":
                label = f"{row.role} at {row.organization}"
            elif item.type == "achievement":
                label = row.title
            elif item.type == "skill":
                label = f"{row.name} ({row.proficiency})" if row.proficiency else row.name
            elif item.type == "document":
                label = row.title
            elif item.type == "resume":
                label = f"{row.title} — {row.target_role}" if row.target_role else row.title

        if label is None:
            raise ValidationAppError(
                message=f"Invalid or unowned share item: {item.type}:{item.id}",
                public_message="One or more selected items could not be found.",
                error_code="INVALID_SHARE_ITEM",
            )
        resolved.append({"type": item.type, "id": str(item.id), "label": label})
    return resolved


def _to_share_link_response(
    link: ShareLink,
    *,
    raw_token: str | None = None,
    settings: Settings | None = None,
) -> ShareLinkResponse:
    base_url = (
        settings.FRONTEND_BASE_URL.rstrip("/")
        if settings and settings.FRONTEND_BASE_URL
        else ""
    )
    status_val = _compute_status(link)
    effective_token = raw_token
    if (
        effective_token is None
        and status_val == "active"
        and link.token_ciphertext
        and settings is not None
    ):
        effective_token = _decrypt_share_token(
            link.token_ciphertext,
            user_id=link.user_id,
            token_prefix=link.token_prefix,
            settings=settings,
        )
    token_part = effective_token if effective_token is not None else f"{link.token_prefix}..."
    url = f"{base_url}/shared/{token_part}" if base_url else f"/shared/{token_part}"
    return ShareLinkResponse(
        id=link.id,
        label=link.label,
        url=url,
        items=[ShareItemSummary.model_validate(i) for i in (link.items or [])],
        expires_at=link.expires_at,
        allow_download=link.allow_download,
        status=status_val,
        access_count=link.access_count,
        last_accessed_at=link.last_accessed_at,
        created_at=link.created_at,
        revoked_at=link.revoked_at,
    )


def _get_owned_link(
    db: Session,
    *,
    user_id: uuid.UUID,
    link_id: uuid.UUID,
) -> ShareLink:
    link = db.execute(
        select(ShareLink).where(ShareLink.id == link_id, ShareLink.user_id == user_id)
    ).scalar_one_or_none()
    if link is None:
        raise ResourceNotFoundError(
            message="Share link not found",
            public_message="Share link not found.",
            error_code="SHARE_LINK_NOT_FOUND",
        )
    return link


def create_share_link(
    db: Session,
    *,
    user_id: uuid.UUID,
    payload: ShareLinkCreateRequest,
    settings: Settings | None = None,
) -> ShareLinkResponse:
    """Create a new expiring private share link owned by user_id."""
    expires_at = _normalize_utc(payload.expires_at)
    if expires_at <= _now_utc():
        raise ValidationAppError(
            message="Share link expires_at must be in the future",
            public_message="Expiration time must be in the future.",
            error_code="INVALID_EXPIRATION",
        )
    resolved_items = _resolve_owned_items(db, user_id=user_id, items=payload.items)
    raw_token = secrets.token_urlsafe(32)
    token_prefix = raw_token[:12]
    token_ciphertext = (
        _encrypt_share_token(
            raw_token,
            user_id=user_id,
            token_prefix=token_prefix,
            settings=settings,
        )
        if settings is not None
        else None
    )
    link = ShareLink(
        user_id=user_id,
        label=payload.label,
        token_hash=_hash_share_token(raw_token),
        token_prefix=token_prefix,
        token_ciphertext=token_ciphertext,
        items=resolved_items,
        expires_at=expires_at,
        allow_download=payload.allow_download,
    )
    db.add(link)
    db.commit()
    db.refresh(link)
    return _to_share_link_response(link, raw_token=raw_token, settings=settings)


def list_share_links(
    db: Session,
    *,
    user_id: uuid.UUID,
    status_filter: ShareLinkStatus | None = None,
    page: int = 1,
    page_size: int = 20,
    settings: Settings | None = None,
) -> ShareLinkListResponse:
    """List share links owned by user_id with SQL status filtering and pagination."""
    now = _now_utc()
    filters: list[Any] = [ShareLink.user_id == user_id]
    if status_filter == "revoked":
        filters.append(ShareLink.revoked_at.is_not(None))
    elif status_filter == "expired":
        filters.append(ShareLink.revoked_at.is_(None))
        filters.append(ShareLink.expires_at <= now)
    elif status_filter == "active":
        filters.append(ShareLink.revoked_at.is_(None))
        filters.append(ShareLink.expires_at > now)

    total = int(
        db.execute(select(func.count()).select_from(ShareLink).where(*filters)).scalar_one()
        or 0
    )
    offset = (page - 1) * page_size
    page_rows = (
        db.execute(
            select(ShareLink)
            .where(*filters)
            .order_by(ShareLink.created_at.desc(), ShareLink.id.desc())
            .offset(offset)
            .limit(page_size)
        )
        .scalars()
        .all()
    )
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    return ShareLinkListResponse(
        items=[_to_share_link_response(r, settings=settings) for r in page_rows],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )


def get_share_link(
    db: Session,
    *,
    user_id: uuid.UUID,
    link_id: uuid.UUID,
    settings: Settings | None = None,
) -> ShareLinkResponse:
    """Return a single share link owned by user_id."""
    link = _get_owned_link(db, user_id=user_id, link_id=link_id)
    return _to_share_link_response(link, settings=settings)


def update_share_link(
    db: Session,
    *,
    user_id: uuid.UUID,
    link_id: uuid.UUID,
    payload: ShareLinkUpdateRequest,
    settings: Settings | None = None,
) -> ShareLinkResponse:
    """Update an owned share link."""
    link = _get_owned_link(db, user_id=user_id, link_id=link_id)
    if payload.label is not None:
        link.label = payload.label
    if payload.expires_at is not None:
        expires_at = _normalize_utc(payload.expires_at)
        if expires_at <= _now_utc():
            raise ValidationAppError(
                message="Share link expires_at must be in the future",
                public_message="Expiration time must be in the future.",
                error_code="INVALID_EXPIRATION",
            )
        link.expires_at = expires_at
    if payload.allow_download is not None:
        link.allow_download = payload.allow_download
    if payload.items is not None:
        link.items = _resolve_owned_items(db, user_id=user_id, items=payload.items)

    db.commit()
    db.refresh(link)
    return _to_share_link_response(link, settings=settings)


def revoke_share_link(
    db: Session,
    *,
    user_id: uuid.UUID,
    link_id: uuid.UUID,
) -> None:
    """Revoke an owned share link idempotently."""
    link = _get_owned_link(db, user_id=user_id, link_id=link_id)
    if link.revoked_at is None:
        link.revoked_at = _now_utc()
        db.commit()


def access_shared_bundle(
    db: Session,
    *,
    raw_token: str,
    settings: Settings | None = None,
) -> SharedBundleResponse:
    """Validate a public share token and return strictly filtered owner-selected items."""
    cleaned_token = raw_token.strip()
    if len(cleaned_token) < 16 or len(cleaned_token) > 256:
        raise ResourceNotFoundError(
            message="Invalid share token",
            public_message="Shared link is invalid or has expired.",
            error_code="SHARE_LINK_NOT_FOUND",
        )

    token_hash = _hash_share_token(cleaned_token)
    link_row = db.execute(
        select(ShareLink, User.is_active)
        .join(User, User.id == ShareLink.user_id)
        .where(ShareLink.token_hash == token_hash)
    ).one_or_none()
    if link_row is None:
        raise ResourceNotFoundError(
            message="Share link inactive or missing",
            public_message="Shared link is invalid or has expired.",
            error_code="SHARE_LINK_NOT_FOUND",
        )
    link, owner_is_active = link_row
    if not owner_is_active or _compute_status(link) != "active":
        raise ResourceNotFoundError(
            message="Share link inactive or missing",
            public_message="Shared link is invalid or has expired.",
            error_code="SHARE_LINK_NOT_FOUND",
        )

    profile = db.execute(
        select(UserProfile).where(UserProfile.user_id == link.user_id)
    ).scalar_one_or_none()

    parsed_refs: list[tuple[str, uuid.UUID]] = []
    ids_by_type: dict[str, set[uuid.UUID]] = {}
    for ref in link.items or []:
        item_type = ref.get("type")
        if not isinstance(item_type, str):
            continue
        try:
            item_id = uuid.UUID(str(ref.get("id")))
        except (ValueError, TypeError):
            continue
        parsed_refs.append((item_type, item_id))
        ids_by_type.setdefault(item_type, set()).add(item_id)

    fetched = _batch_fetch_owned_share_entities(
        db, user_id=link.user_id, ids_by_type=ids_by_type
    )

    bundle_items: list[SharedBundleItem] = []
    for item_type, item_id in parsed_refs:
        row = fetched.get(item_type, {}).get(item_id)
        if row is None:
            continue

        if item_type == "education":
            bundle_items.append(
                SharedBundleItem(
                    type="education",
                    id=row.id,
                    data={
                        "institution": row.institution,
                        "university_or_board": row.university_or_board,
                        "education_level": row.education_level,
                        "degree": row.degree,
                        "branch": row.branch,
                        "specialization": row.specialization,
                        "start_year": row.start_year,
                        "end_year": row.end_year,
                        "is_current": row.is_current,
                        "description": row.description,
                    },
                )
            )
        elif item_type == "project":
            bundle_items.append(
                SharedBundleItem(
                    type="project",
                    id=row.id,
                    data={
                        "title": row.title,
                        "summary": row.summary,
                        "description": row.description,
                        "category": row.category,
                        "technologies": list(row.technologies or []),
                        "github_url": row.github_url,
                        "live_url": row.live_url,
                        "start_date": row.start_date.isoformat() if row.start_date else None,
                        "end_date": row.end_date.isoformat() if row.end_date else None,
                        "is_ongoing": row.is_ongoing,
                    },
                )
            )
        elif item_type == "certificate":
            bundle_items.append(
                SharedBundleItem(
                    type="certificate",
                    id=row.id,
                    data={
                        "name": row.name,
                        "issuer": row.issuer,
                        "category": row.category,
                        "issue_date": row.issue_date.isoformat() if row.issue_date else None,
                        "expiry_date": row.expiry_date.isoformat() if row.expiry_date else None,
                        "credential_id": row.credential_id,
                        "verification_url": row.verification_url,
                    },
                )
            )
        elif item_type == "experience":
            bundle_items.append(
                SharedBundleItem(
                    type="experience",
                    id=row.id,
                    data={
                        "type": row.type,
                        "organization": row.organization,
                        "role": row.role,
                        "location": row.location,
                        "is_remote": row.is_remote,
                        "start_date": row.start_date.isoformat(),
                        "end_date": row.end_date.isoformat() if row.end_date else None,
                        "is_current": row.is_current,
                        "description": row.description,
                        "highlights": list(row.highlights or []),
                    },
                )
            )
        elif item_type == "achievement":
            bundle_items.append(
                SharedBundleItem(
                    type="achievement",
                    id=row.id,
                    data={
                        "title": row.title,
                        "category": row.category,
                        "organization": row.organization,
                        "date": row.date.isoformat() if row.date else None,
                        "description": row.description,
                    },
                )
            )
        elif item_type == "skill":
            bundle_items.append(
                SharedBundleItem(
                    type="skill",
                    id=row.id,
                    data={
                        "name": row.name,
                        "category": row.category,
                        "proficiency": row.proficiency,
                    },
                )
            )
        elif item_type == "document":
            bundle_items.append(
                SharedBundleItem(
                    type="document",
                    id=row.id,
                    data={
                        "id": str(row.id),
                        "title": row.title,
                        "original_filename": row.original_filename,
                        "category": row.category,
                        "mime_type": row.mime_type,
                        "size_bytes": row.size_bytes,
                        "notes": row.notes,
                    },
                )
            )
        elif item_type == "resume":
            raw_personal = row.personal if isinstance(row.personal, dict) else {}
            safe_personal = {
                key: raw_personal.get(key)
                for key in ("full_name", "headline", "location", "website", "links")
                if raw_personal.get(key) is not None
            }
            bundle_items.append(
                SharedBundleItem(
                    type="resume",
                    id=row.id,
                    data={
                        "title": row.title,
                        "target_role": row.target_role,
                        "status": row.status,
                        "summary": row.summary,
                        "personal": safe_personal,
                        "sections": list(row.sections or []),
                        "custom_sections": list(row.custom_sections or []),
                        "content": dict(row.content or {}),
                    },
                )
            )

    link.access_count += 1
    link.last_accessed_at = _now_utc()
    db.commit()

    vis = (
        profile_service.resolve_visibility_settings(profile.visibility_settings)
        if profile is not None
        else None
    )
    allow_summary = bool(vis and vis["public_sections"].get("show_summary", True))
    allow_photo = bool(
        profile is not None
        and profile.profile_completed
        and vis
        and vis["public_enabled"]
        and vis["public_sections"].get("show_photo", True)
    )

    return SharedBundleResponse(
        owner=SharedBundleOwner(
            full_name=(profile.full_name if profile and profile.full_name else "Folio360 Member"),
            headline=(profile.headline if profile and allow_summary else None),
            avatar_url=(
                profile_service.resolve_public_avatar_url(profile, settings=settings)
                if profile and allow_photo
                else None
            ),
        ),
        label=link.label,
        expires_at=link.expires_at,
        allow_download=link.allow_download,
        items=bundle_items,
    )


def get_shared_document_url(
    db: Session,
    *,
    raw_token: str,
    document_id: uuid.UUID,
    disposition: Literal["inline", "attachment"],
    settings: Settings,
) -> tuple[str, datetime]:
    """Generate a short-lived signed URL for a document explicitly included in an active share link."""
    cleaned_token = raw_token.strip()
    if len(cleaned_token) < 16 or len(cleaned_token) > 256:
        raise ResourceNotFoundError(
            message="Invalid share token",
            public_message="Shared link is invalid or has expired.",
            error_code="SHARE_LINK_NOT_FOUND",
        )

    token_hash = _hash_share_token(cleaned_token)
    link_row = db.execute(
        select(ShareLink, User.is_active)
        .join(User, User.id == ShareLink.user_id)
        .where(ShareLink.token_hash == token_hash)
    ).one_or_none()
    if link_row is None:
        raise ResourceNotFoundError(
            message="Share link inactive or missing",
            public_message="Shared link is invalid or has expired.",
            error_code="SHARE_LINK_NOT_FOUND",
        )
    link, owner_is_active = link_row
    if not owner_is_active or _compute_status(link) != "active":
        raise ResourceNotFoundError(
            message="Share link inactive or missing",
            public_message="Shared link is invalid or has expired.",
            error_code="SHARE_LINK_NOT_FOUND",
        )

    is_included = any(
        isinstance(ref, dict)
        and ref.get("type") == "document"
        and str(ref.get("id")) == str(document_id)
        for ref in (link.items or [])
    )
    if not is_included:
        raise ResourceNotFoundError(
            message="Document not included in share link",
            public_message="Document not found in this shared bundle.",
            error_code="DOCUMENT_NOT_FOUND",
        )

    if disposition == "attachment" and not link.allow_download:
        raise AppException(
            status_code=403,
            message="Downloads disabled for share link",
            public_message="Downloads are disabled for this share link.",
            error_code="DOWNLOAD_NOT_ALLOWED",
        )

    _doc, url, expires_at = document_service.get_document_signed_url(
        db,
        user_id=link.user_id,
        document_id=document_id,
        disposition=disposition,
        settings=settings,
    )
    return url, expires_at


LOOPBACK_HOSTNAMES: frozenset[str] = frozenset(
    {"localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"}
)


def _strip_host_port(raw_host: str | None) -> str | None:
    if not raw_host:
        return None
    cleaned = raw_host.strip().lower()
    if not cleaned:
        return None
    if cleaned.startswith("["):
        end_bracket = cleaned.find("]")
        if end_bracket != -1:
            return cleaned[1:end_bracket]
    if cleaned.count(":") == 1:
        host_part, _port = cleaned.split(":", 1)
        return host_part.strip() or None
    return cleaned


def is_loopback_host(raw_host: str | None) -> bool:
    """Return True if a hostname or IP represents localhost / loopback development traffic."""
    host = _strip_host_port(raw_host)
    if not host:
        return False
    if host in LOOPBACK_HOSTNAMES or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_loopback or ip.is_unspecified
    except ValueError:
        return False


def extract_referrer_domain(referer_header: str | None) -> str | None:
    """Extract only the sanitized hostname from a Referer header (privacy-conscious)."""
    if not referer_header:
        return None
    try:
        parsed = urlparse(referer_header.strip())
        host = (parsed.hostname or "").strip().lower()
        return host[:120] if host else None
    except ValueError:
        return None


def should_record_portfolio_view(
    *,
    owner_user_id: uuid.UUID,
    viewer_user_id: uuid.UUID | None = None,
    request_host: str | None = None,
    referer_header: str | None = None,
    origin_header: str | None = None,
    client_ip: str | None = None,
    purpose_header: str | None = None,
) -> bool:
    """
    Determine whether a public profile request represents a countable external visit.

    Excludes:
    - Authenticated visits by the profile owner (viewer_user_id == owner_user_id)
    - Localhost / loopback development traffic (Host, Referer, Origin, or loopback client IP)
    - Browser speculative prefetch requests
    """
    if viewer_user_id is not None and viewer_user_id == owner_user_id:
        return False

    if purpose_header and "prefetch" in purpose_header.lower():
        return False

    if is_loopback_host(request_host):
        return False

    if is_loopback_host(client_ip):
        return False

    referer_host = extract_referrer_domain(referer_header)
    if is_loopback_host(referer_host):
        return False

    origin_host = extract_referrer_domain(origin_header)
    if is_loopback_host(origin_host):
        return False

    return True


MAX_RECENT_VIEW_EVENTS = 10


def prune_recent_portfolio_views(
    db: Session,
    *,
    owner_user_id: uuid.UUID,
    max_records: int = MAX_RECENT_VIEW_EVENTS,
) -> int:
    """Prune older raw recent-view records so each owner stores at most ``max_records`` entries."""
    stale_ids = db.execute(
        select(PortfolioViewEvent.id)
        .where(PortfolioViewEvent.owner_user_id == owner_user_id)
        .order_by(PortfolioViewEvent.viewed_at.desc(), PortfolioViewEvent.id.desc())
        .offset(max_records)
    ).scalars().all()
    if not stale_ids:
        return 0
    db.execute(
        delete(PortfolioViewEvent).where(PortfolioViewEvent.id.in_(stale_ids))
    )
    return len(stale_ids)


def record_portfolio_view(
    db: Session,
    *,
    owner_user_id: uuid.UUID,
    source: PortfolioViewSource = "public",
    referer_header: str | None = None,
) -> None:
    """Increment independent daily totals, log recent view, and prune history to latest 10."""
    viewed_at = _now_utc()
    view_day = viewed_at.date()

    # Keep aggregate totals & 14-day/7d/30d trends independent of raw history pruning.
    stmt = (
        pg_insert(PortfolioViewDailyStat)
        .values(
            owner_user_id=owner_user_id,
            view_date=view_day,
            view_count=1,
        )
        .on_conflict_do_update(
            constraint="uq_portfolio_view_daily_owner_date",
            set_={"view_count": PortfolioViewDailyStat.view_count + 1},
        )
    )
    db.execute(stmt)

    event = PortfolioViewEvent(
        owner_user_id=owner_user_id,
        source=source,
        referrer_domain=extract_referrer_domain(referer_header),
        viewed_at=viewed_at,
    )
    db.add(event)
    db.flush()
    prune_recent_portfolio_views(db, owner_user_id=owner_user_id)
    db.commit()


def get_portfolio_analytics(
    db: Session,
    *,
    user_id: uuid.UUID,
) -> PortfolioAnalyticsResponse:
    """Return owner-only portfolio view totals, 14-day trend, and latest 10 recent views."""
    now = _now_utc()
    today = now.date()
    since_7_date = today - timedelta(days=6)
    since_30_date = today - timedelta(days=29)
    since_14_date = today - timedelta(days=13)

    totals_row = db.execute(
        select(
            func.coalesce(func.sum(PortfolioViewDailyStat.view_count), 0),
            func.coalesce(
                func.sum(PortfolioViewDailyStat.view_count).filter(
                    PortfolioViewDailyStat.view_date >= since_7_date
                ),
                0,
            ),
            func.coalesce(
                func.sum(PortfolioViewDailyStat.view_count).filter(
                    PortfolioViewDailyStat.view_date >= since_30_date
                ),
                0,
            ),
        ).where(PortfolioViewDailyStat.owner_user_id == user_id)
    ).one()
    total_views = int(totals_row[0] or 0)
    views_7 = int(totals_row[1] or 0)
    views_30 = int(totals_row[2] or 0)

    daily_rows = db.execute(
        select(PortfolioViewDailyStat).where(
            PortfolioViewDailyStat.owner_user_id == user_id,
            PortfolioViewDailyStat.view_date >= since_14_date,
        )
    ).scalars().all()

    day_counts: dict[str, int] = {}
    for offset in range(14):
        day = (since_14_date + timedelta(days=offset)).isoformat()
        day_counts[day] = 0
    for row in daily_rows:
        day_key = row.view_date.isoformat()
        if day_key in day_counts:
            day_counts[day_key] = int(row.view_count or 0)

    latest_events = db.execute(
        select(PortfolioViewEvent)
        .where(
            PortfolioViewEvent.owner_user_id == user_id,
            (
                PortfolioViewEvent.referrer_domain.is_(None)
                | ~PortfolioViewEvent.referrer_domain.in_(LOOPBACK_HOSTNAMES)
            ),
        )
        .order_by(PortfolioViewEvent.viewed_at.desc(), PortfolioViewEvent.id.desc())
        .limit(MAX_RECENT_VIEW_EVENTS)
    ).scalars().all()
    latest_events = [
        ev for ev in latest_events if not is_loopback_host(ev.referrer_domain)
    ]

    return PortfolioAnalyticsResponse(
        total_views=total_views,
        views_last_7_days=views_7,
        views_last_30_days=views_30,
        trend=[
            PortfolioViewTrendPoint(date=day, views=count)
            for day, count in day_counts.items()
        ],
        recent_views=[
            PortfolioRecentView(
                viewed_at=ev.viewed_at,
                source=ev.source,  # type: ignore[arg-type]
                referrer_domain=ev.referrer_domain,
            )
            for ev in latest_events
        ],
    )
