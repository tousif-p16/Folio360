import { ApiClientError } from '@/services/http';

export const MAX_SECTION_HEADING_LENGTH = 80;

interface BackendValidationItem {
  loc?: unknown;
  msg?: unknown;
  type?: unknown;
}

/**
 * Translate backend FastAPI / Pydantic / Zod / network errors into clean,
 * non-technical user-facing messages suitable for Resume Studio alerts.
 */
export function formatResumeSaveError(err: unknown): string {
  if (err instanceof ApiClientError) {
    const details = err.details as { errors?: BackendValidationItem[] } | null | undefined;
    const rawErrors = Array.isArray(details?.errors) ? details!.errors : [];

    for (const item of rawErrors) {
      const loc = Array.isArray(item.loc) ? item.loc.map(String).join('.') : '';
      if (loc.includes('title_override')) {
        return `Section headings must be ${MAX_SECTION_HEADING_LENGTH} characters or fewer. Please shorten the highlighted section heading.`;
      }
      if (loc.endsWith('.title') || loc === 'body.title') {
        return 'Resume or entry titles cannot be blank and must fit within character limits.';
      }
      if (loc.includes('personal.email')) {
        return 'Please enter a valid email address in your contact details.';
      }
      if (loc.includes('summary')) {
        return 'Professional summary exceeded the 2,000-character limit. Please shorten it slightly.';
      }
      if (loc.includes('bullets')) {
        return 'One or more bullet points exceed the allowed length or maximum count.';
      }
    }

    // Fallback string check without exposing raw field paths like "sections.0.title_override"
    if (/title_override/i.test(err.message)) {
      return `Section headings must be ${MAX_SECTION_HEADING_LENGTH} characters or fewer.`;
    }
    if (err.status === 422) {
      return 'Some resume fields exceed allowed length or formatting limits. Please review recent edits.';
    }
    if (err.status === 401) {
      return 'Your session expired. Sign in again to save changes.';
    }
    if (err.status >= 500) {
      return 'Server could not save right now. Your edits remain in the editor—please try again.';
    }
    return err.message;
  }

  if (err instanceof Error) {
    if (/title_override/i.test(err.message)) {
      return `Section headings must be ${MAX_SECTION_HEADING_LENGTH} characters or fewer.`;
    }
    return err.message;
  }

  return 'Unable to save resume changes right now. Please try again.';
}

export function clampSectionHeading(raw: string): {
  value: string;
  truncated: boolean;
} {
  if (raw.length <= MAX_SECTION_HEADING_LENGTH) {
    return { value: raw, truncated: false };
  }
  return {
    value: raw.slice(0, MAX_SECTION_HEADING_LENGTH),
    truncated: true,
  };
}
