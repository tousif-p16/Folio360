import { ApiClientError } from '@/services/http';
import type {
  AiSortJobStatus,
  AiSortPageEvidence,
  AiSortResultResponse,
  Document,
  DocumentCategory,
  DocumentMimeType,
  DocumentUploadDestination,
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

export interface CanonicalDocumentTypeOption {
  value: string;
  label: string;
  defaultCategory: DocumentCategory;
  defaultDestination: DocumentUploadDestination;
  group: 'Education' | 'Certificates' | 'Experience' | 'Document Vault';
}

export const CANONICAL_DOCUMENT_TYPE_OPTIONS: readonly CanonicalDocumentTypeOption[] = [
  // Education -> education
  { value: 'semester_marksheet', label: 'Semester Marksheet', defaultCategory: 'marksheet', defaultDestination: 'education', group: 'Education' },
  { value: 'grade_card', label: 'Grade Card', defaultCategory: 'marksheet', defaultDestination: 'education', group: 'Education' },
  { value: 'academic_transcript', label: 'Academic Transcript', defaultCategory: 'marksheet', defaultDestination: 'education', group: 'Education' },
  { value: 'diploma_certificate', label: 'Diploma Certificate', defaultCategory: 'certificate', defaultDestination: 'education', group: 'Education' },
  { value: 'degree_certificate', label: 'Degree Certificate', defaultCategory: 'certificate', defaultDestination: 'education', group: 'Education' },
  { value: 'academic_record', label: 'Academic Record', defaultCategory: 'marksheet', defaultDestination: 'education', group: 'Education' },
  { value: 'other_academic_document', label: 'Academic Document', defaultCategory: 'marksheet', defaultDestination: 'education', group: 'Education' },
  // Certificates -> certificates
  { value: 'course_completion_certificate', label: 'Course Completion Certificate', defaultCategory: 'certificate', defaultDestination: 'certificates', group: 'Certificates' },
  { value: 'professional_certification', label: 'Professional Certification', defaultCategory: 'certificate', defaultDestination: 'certificates', group: 'Certificates' },
  { value: 'workshop_certificate', label: 'Workshop Certificate', defaultCategory: 'certificate', defaultDestination: 'certificates', group: 'Certificates' },
  { value: 'participation_certificate', label: 'Participation Certificate', defaultCategory: 'certificate', defaultDestination: 'certificates', group: 'Certificates' },
  { value: 'achievement_certificate', label: 'Achievement Certificate', defaultCategory: 'certificate', defaultDestination: 'certificates', group: 'Certificates' },
  { value: 'other_certificate', label: 'Other Certificate', defaultCategory: 'certificate', defaultDestination: 'certificates', group: 'Certificates' },
  // Experience -> experience
  { value: 'internship_offer_letter', label: 'Internship Offer Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'internship_completion_letter', label: 'Internship Completion Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'internship_experience_letter', label: 'Internship Experience Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'experience_letter', label: 'Experience Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'employment_confirmation_letter', label: 'Employment Confirmation Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'appointment_letter', label: 'Appointment Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'relieving_letter', label: 'Relieving Letter', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  { value: 'other_experience_document', label: 'Other Experience Document', defaultCategory: 'other', defaultDestination: 'experience', group: 'Experience' },
  // Document Vault -> document_vault
  { value: 'identity_document', label: 'Identity Document', defaultCategory: 'identity', defaultDestination: 'document_vault', group: 'Document Vault' },
  { value: 'resume', label: 'Resume / CV', defaultCategory: 'resume', defaultDestination: 'document_vault', group: 'Document Vault' },
  { value: 'project_report', label: 'Project Report', defaultCategory: 'project_report', defaultDestination: 'document_vault', group: 'Document Vault' },
  { value: 'personal_document', label: 'Personal Document', defaultCategory: 'other', defaultDestination: 'document_vault', group: 'Document Vault' },
  { value: 'other_document', label: 'Other Document', defaultCategory: 'other', defaultDestination: 'document_vault', group: 'Document Vault' },
];

const CANONICAL_TYPE_BY_VALUE: ReadonlyMap<string, CanonicalDocumentTypeOption> = new Map(
  CANONICAL_DOCUMENT_TYPE_OPTIONS.map((opt) => [opt.value, opt]),
);

export function getCanonicalDocumentTypeOption(
  documentType: string | null | undefined,
): CanonicalDocumentTypeOption | undefined {
  if (!documentType) return undefined;
  return CANONICAL_TYPE_BY_VALUE.get(documentType.trim().toLowerCase());
}

export function resolveInitialDocumentType(
  result: Pick<AiSortResultResponse, 'confirmed_document_type' | 'document_type'> | undefined,
): string {
  return result?.confirmed_document_type || result?.document_type || 'other_document';
}

export function isManualReviewFallback(
  result: Pick<AiSortResultResponse, 'provider_name'> | null | undefined,
): boolean {
  return result?.provider_name === 'manual_review';
}

const BROAD_TYPE_LABELS: Record<string, string> = {
  // Canonical specific taxonomy types
  semester_marksheet: 'Semester Marksheet',
  grade_card: 'Grade Card',
  academic_transcript: 'Academic Transcript',
  diploma_certificate: 'Diploma Certificate',
  degree_certificate: 'Degree Certificate',
  academic_record: 'Academic Record',
  other_academic_document: 'Academic Document',
  course_completion_certificate: 'Course Completion Certificate',
  professional_certification: 'Professional Certification',
  workshop_certificate: 'Workshop Certificate',
  participation_certificate: 'Participation Certificate',
  achievement_certificate: 'Achievement Certificate',
  other_certificate: 'Certificate',
  internship_offer_letter: 'Internship Offer Letter',
  internship_completion_letter: 'Internship Completion Letter',
  internship_experience_letter: 'Internship Experience Letter',
  experience_letter: 'Experience Letter',
  employment_confirmation_letter: 'Employment Confirmation Letter',
  appointment_letter: 'Appointment Letter',
  relieving_letter: 'Relieving Letter',
  other_experience_document: 'Experience Document',
  identity_document: 'Identity Document',
  resume: 'Resume',
  project_report: 'Project Report',
  personal_document: 'Personal Document',
  other_document: 'Other Document',
  // Legacy broad types
  academic: 'Academic',
  certificate: 'Certificate',
  professional: 'Professional',
  identity: 'Identity',
  project: 'Project',
  other: 'Other',
};

export function formatAiSortBroadType(documentType: string | null): string {
  if (!documentType) return 'Unclassified';
  return (
    BROAD_TYPE_LABELS[documentType] ??
    documentType
      .split('_')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  );
}

const VALID_DESTINATIONS: ReadonlySet<DocumentUploadDestination> = new Set([
  'education',
  'document_vault',
  'certificates',
  'experience',
]);

/**
 * Resolve upload destination for UI display & fallback confirmation when a legacy
 * pre-Phase-2 AiSortResultResponse lacks suggested_destination.
 */
export function resolveAiSortDestination(
  result: Pick<
    AiSortResultResponse,
    'document_type' | 'subcategory' | 'suggested_category' | 'suggested_destination' | 'confirmed_destination'
  >,
  fallback?: DocumentUploadDestination,
): DocumentUploadDestination {
  if (result.suggested_destination && VALID_DESTINATIONS.has(result.suggested_destination)) {
    return result.suggested_destination;
  }
  if (result.confirmed_destination && VALID_DESTINATIONS.has(result.confirmed_destination)) {
    return result.confirmed_destination;
  }

  const rawType = (result.document_type ?? '').trim().toLowerCase();
  const rawSub = (result.subcategory ?? '').trim().toLowerCase();

  if (
    rawType === 'semester_marksheet' ||
    rawType === 'grade_card' ||
    rawType === 'academic_transcript' ||
    rawType === 'diploma_certificate' ||
    rawType === 'degree_certificate' ||
    rawType === 'academic_record' ||
    rawType === 'other_academic_document' ||
    rawType === 'academic' ||
    rawSub === 'degree' ||
    rawSub === 'diploma' ||
    rawSub === 'degree_certificate' ||
    rawSub === 'diploma_certificate' ||
    rawSub === 'transcript' ||
    rawSub === 'marksheet'
  ) {
    return 'education';
  }

  if (
    rawType === 'course_completion_certificate' ||
    rawType === 'professional_certification' ||
    rawType === 'workshop_certificate' ||
    rawType === 'participation_certificate' ||
    rawType === 'achievement_certificate' ||
    rawType === 'other_certificate' ||
    rawType === 'certificate'
  ) {
    return 'certificates';
  }

  if (
    rawType === 'internship_offer_letter' ||
    rawType === 'internship_completion_letter' ||
    rawType === 'internship_experience_letter' ||
    rawType === 'experience_letter' ||
    rawType === 'employment_confirmation_letter' ||
    rawType === 'appointment_letter' ||
    rawType === 'relieving_letter' ||
    rawType === 'other_experience_document' ||
    rawType === 'professional'
  ) {
    return 'experience';
  }

  if (result.suggested_category === 'marksheet') return 'education';
  if (result.suggested_category === 'certificate') return 'certificates';

  return fallback && VALID_DESTINATIONS.has(fallback) ? fallback : 'document_vault';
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
const INTERNAL_DIAGNOSTIC_METADATA_KEYS: ReadonlySet<string> = new Set([
  'classification_source',
  'confidence_band',
  'local_margin',
  'local_second_best',
  'fallback_reason',
]);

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
    if (INTERNAL_DIAGNOSTIC_METADATA_KEYS.has(key)) continue;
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
