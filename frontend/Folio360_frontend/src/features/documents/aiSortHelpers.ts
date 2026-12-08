import { ApiClientError } from '@/services/http';
import type {
  AiSortJobStatus,
  AiSortPageEvidence,
  AiSortResultResponse,
  Document,
  DocumentMimeType,
} from '@/types/api';

/** Matches backend SUPPORTED_DOCUMENT_MIME_TYPES used in app.services.ai_sort_service. */
export const AI_SORT_SUPPORTED_MIME_TYPES: ReadonlySet<DocumentMimeType> = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

/** Backend default AI_SORT_BATCH_MAX_DOCS=20 (Pydantic schema permits up to 100 depending on config). */
export const AI_SORT_DEFAULT_BATCH_LIMIT = 20;
export const AI_SORT_SCHEMA_MAX_BATCH = 100;

/** Matches backend AI_SORT_CONFIDENCE_THRESHOLD (uncalibrated heuristic below which review is flagged). */
export const AI_SORT_CONFIDENCE_THRESHOLD = 0.7;

export interface AiSortEligibility {
  eligible: boolean;
  reason: string | null;
}

/**
 * Derive client eligibility strictly from verified backend rules
 * (`processing_status === 'ready'` and supported MIME types), leaving configurable
 * server byte limits (`AI_ANALYZER_MAX_INPUT_BYTES`) to the backend response.
 */
export function getAiSortEligibility(doc: Pick<Document, 'processing_status' | 'mime_type'>): AiSortEligibility {
  if (doc.processing_status !== 'ready') {
    switch (doc.processing_status) {
      case 'pending_scan':
      case 'scanning':
        return {
          eligible: false,
          reason: 'Security scan must complete before AI Sort can inspect this file.',
        };
      case 'scan_failed':
        return {
          eligible: false,
          reason: 'Security scan failed. Rescan this document in Document Vault first.',
        };
      case 'rejected':
        return {
          eligible: false,
          reason: 'Rejected files cannot be processed by AI Sort.',
        };
    }
  }
  if (!AI_SORT_SUPPORTED_MIME_TYPES.has(doc.mime_type)) {
    return {
      eligible: false,
      reason: 'Only PDF, JPEG, and PNG documents are supported for AI Sort.',
    };
  }
  return { eligible: true, reason: null };
}

const BROAD_TYPE_LABELS: Record<string, string> = {
  academic: 'Academic',
  certificate: 'Certificate',
  professional: 'Professional',
  identity: 'Identity',
  project: 'Project',
  other: 'Other',
};

export function formatAiSortBroadType(documentType: string | null): string {
  if (!documentType) return 'Unclassified';
  return BROAD_TYPE_LABELS[documentType] ?? documentType.replace(/_/g, ' ');
}

export function formatAiSortSubcategory(subcategory: string | null): string | null {
  if (!subcategory) return null;
  return subcategory
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatAiSortConfidence(confidence: number | null): string {
  if (confidence === null || !Number.isFinite(confidence)) {
    return 'Not provided';
  }
  const pct = Math.round(Math.min(1, Math.max(0, confidence)) * 100);
  return `${pct}% (AI estimate)`;
}

export function getAiSortJobStatusMeta(status: AiSortJobStatus): {
  label: string;
  badgeClass: string;
  isActive: boolean;
} {
  switch (status) {
    case 'pending':
      return {
        label: 'Queued',
        badgeClass: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
        isActive: true,
      };
    case 'processing':
      return {
        label: 'Processing',
        badgeClass: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
        isActive: true,
      };
    case 'completed':
      return {
        label: 'Completed',
        badgeClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
        isActive: false,
      };
    case 'partial_failure':
      return {
        label: 'Completed with issues',
        badgeClass: 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200',
        isActive: false,
      };
    case 'failed':
      return {
        label: 'Failed',
        badgeClass: 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-text)]',
        isActive: false,
      };
  }
}

export function formatAiSortItemError(errorCode: string | null): string | null {
  if (!errorCode) return null;
  switch (errorCode) {
    case 'AIProviderTimeoutError':
      return 'Timed out while waiting for the AI Sort provider. Retrying or re-queue later.';
    case 'AIProviderRateLimitError':
      return 'AI provider rate limit was reached. Try again shortly.';
    case 'AIProviderUnavailableError':
      return 'AI Sort provider was temporarily unavailable.';
    case 'AIProviderOutputError':
      return 'AI response failed safety schema validation and was discarded.';
    case 'AI_SORT_NOT_CONFIGURED':
      return 'AI Sort is not configured on the server.';
    case 'DOCUMENT_NOT_READY':
      return 'Document is no longer in ready trusted storage.';
    case 'UNSUPPORTED_DOCUMENT_TYPE':
      return 'Document format or pages are not supported for AI Sort.';
    case 'DOCUMENT_TOO_LARGE_FOR_AI':
      return 'Document exceeds the server size limit supported for AI Sort.';
    case 'DOCUMENT_INTEGRITY_ERROR':
      return 'Document checksum verification failed before processing.';
    case 'ALREADY_CONFIRMED':
      return 'Classification is already confirmed. Enable explicit reclassification to re-run.';
    case 'worker_abandoned_recovered':
      return 'Previous worker attempt stalled; queued for automatic retry.';
    case 'worker_abandoned_max_attempts':
      return 'Background worker stalled after reaching maximum retry attempts.';
    default:
      return 'Document classification did not complete. Your original file in Document Vault is unchanged.';
  }
}

export interface FormattedAiSortError {
  message: string;
  code: string;
  status: number;
  requiresReclassify: boolean;
  requiresRecategorize: boolean;
  overlappingJob: boolean;
  rateLimited: boolean;
  unavailable503: boolean;
  authFailure: boolean;
}

export function formatAiSortApiError(err: unknown): FormattedAiSortError {
  if (err instanceof ApiClientError) {
    const authFailure =
      err.status === 401 ||
      err.status === 403 ||
      err.code === 'UNAUTHENTICATED' ||
      err.code === 'TOKEN_EXPIRED' ||
      err.code === 'INVALID_ACCESS_TOKEN';

    if (err.code === 'ALREADY_CONFIRMED') {
      return {
        message:
          err.message ||
          'One or more selected documents already have a confirmed classification. Enable reclassification if you want a new suggestion.',
        code: err.code,
        status: err.status,
        requiresReclassify: true,
        requiresRecategorize: false,
        overlappingJob: false,
        rateLimited: false,
        unavailable503: false,
        authFailure: false,
      };
    }

    if (err.code === 'CONFIRMATION_CONFLICT') {
      return {
        message:
          err.message ||
          'One or more documents were already confirmed with a different category. Enable explicit recategorization to replace them.',
        code: err.code,
        status: err.status,
        requiresReclassify: false,
        requiresRecategorize: true,
        overlappingJob: false,
        rateLimited: false,
        unavailable503: false,
        authFailure: false,
      };
    }

    if (err.code === 'OVERLAPPING_AI_SORT_JOB') {
      return {
        message:
          err.message ||
          'One or more selected documents are already queued or processing in an active AI Sort job.',
        code: err.code,
        status: err.status,
        requiresReclassify: false,
        requiresRecategorize: false,
        overlappingJob: true,
        rateLimited: false,
        unavailable503: false,
        authFailure: false,
      };
    }

    if (err.status === 429 || err.code === 'RATE_LIMITED') {
      return {
        message:
          'Too many AI Sort requests right now. Please wait briefly before starting or confirming another batch.',
        code: 'RATE_LIMITED',
        status: 429,
        requiresReclassify: false,
        requiresRecategorize: false,
        overlappingJob: false,
        rateLimited: true,
        unavailable503: false,
        authFailure: false,
      };
    }

    if (err.status === 503 || err.code === 'AI_SORT_NOT_CONFIGURED') {
      return {
        message: 'AI Sort service is currently unavailable or not configured on the server.',
        code: err.code,
        status: err.status,
        requiresReclassify: false,
        requiresRecategorize: false,
        overlappingJob: false,
        rateLimited: false,
        unavailable503: true,
        authFailure: false,
      };
    }

    if (err.status === 401) {
      return {
        message: 'Your session has expired. Please sign in again to continue.',
        code: err.code,
        status: 401,
        requiresReclassify: false,
        requiresRecategorize: false,
        overlappingJob: false,
        rateLimited: false,
        unavailable503: false,
        authFailure: true,
      };
    }

    if (err.status === 403) {
      return {
        message:
          err.code === 'EMAIL_NOT_VERIFIED'
            ? 'Please verify your email address before using AI Sort.'
            : err.message || 'You are not authorized to perform this action.',
        code: err.code,
        status: 403,
        requiresReclassify: false,
        requiresRecategorize: false,
        overlappingJob: false,
        rateLimited: false,
        unavailable503: false,
        authFailure: true,
      };
    }

    return {
      message: err.message || 'Unable to complete AI Sort request right now.',
      code: err.code,
      status: err.status,
      requiresReclassify: false,
      requiresRecategorize: false,
      overlappingJob: false,
      rateLimited: false,
      unavailable503: false,
      authFailure,
    };
  }

  return {
    message: 'Unable to reach AI Sort service right now. Check your connection and try again.',
    code: 'NETWORK_ERROR',
    status: 0,
    requiresReclassify: false,
    requiresRecategorize: false,
    overlappingJob: false,
    rateLimited: false,
    unavailable503: false,
    authFailure: false,
  };
}

export interface SafeMetadataEntry {
  key: string;
  label: string;
  value: string;
}

const MAX_METADATA_ENTRIES = 16;
const MAX_METADATA_VALUE_LEN = 240;

function truncateText(text: string, maxLen = MAX_METADATA_VALUE_LEN): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function formatSafeValue(raw: unknown, depth = 0): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? truncateText(trimmed) : null;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? String(raw) : null;
  }
  if (typeof raw === 'boolean') {
    return raw ? 'Yes' : 'No';
  }
  if (depth >= 2) {
    return null;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .slice(0, 8)
      .map((item) => formatSafeValue(item, depth + 1))
      .filter((item): item is string => Boolean(item));
    if (parts.length === 0) return null;
    const suffix = raw.length > 8 ? ` (+${raw.length - 8} more)` : '';
    return truncateText(`${parts.join(', ')}${suffix}`);
  }
  if (typeof raw === 'object') {
    const entries = Object.entries(raw as Record<string, unknown>)
      .slice(0, 6)
      .map(([k, v]) => {
        const formatted = formatSafeValue(v, depth + 1);
        return formatted ? `${k.replace(/_/g, ' ')}: ${formatted}` : null;
      })
      .filter((item): item is string => Boolean(item));
    return entries.length > 0 ? truncateText(entries.join(' · ')) : null;
  }
  return null;
}

function formatMetadataKeyLabel(key: string): string {
  return key
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Safely extract and bound `extracted_data.extracted_metadata` (or top-level
 * unknown fields fallback if structured differently) for plain-text rendering.
 */
export function extractSafeAiSortMetadata(
  result: Pick<AiSortResultResponse, 'extracted_data'>,
): SafeMetadataEntry[] {
  const data = result.extracted_data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return [];
  }
  const obj = data as Record<string, unknown>;
  const rawMeta =
    obj.extracted_metadata &&
    typeof obj.extracted_metadata === 'object' &&
    !Array.isArray(obj.extracted_metadata)
      ? (obj.extracted_metadata as Record<string, unknown>)
      : null;

  if (!rawMeta) return [];

  const entries: SafeMetadataEntry[] = [];
  for (const [key, value] of Object.entries(rawMeta)) {
    if (entries.length >= MAX_METADATA_ENTRIES) break;
    const safeVal = formatSafeValue(value);
    if (safeVal) {
      entries.push({
        key,
        label: formatMetadataKeyLabel(key),
        value: safeVal,
      });
    }
  }
  return entries;
}

export function extractSafePageEvidence(
  result: Pick<AiSortResultResponse, 'extracted_data'>,
): AiSortPageEvidence[] {
  const data = result.extracted_data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return [];
  }
  const rawEvidence = (data as Record<string, unknown>).page_evidence;
  if (!Array.isArray(rawEvidence)) return [];

  const valid: AiSortPageEvidence[] = [];
  for (const item of rawEvidence.slice(0, 20)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const pageNum = typeof rec.page_number === 'number' ? rec.page_number : null;
    const source =
      rec.source === 'embedded_text' || rec.source === 'vision' || rec.source === 'ocr'
        ? rec.source
        : null;
    if (!pageNum || pageNum < 1 || !source) continue;
    const fields = Array.isArray(rec.fields)
      ? rec.fields
          .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          .slice(0, 12)
      : [];
    valid.push({ page_number: pageNum, source, fields });
  }
  return valid;
}
