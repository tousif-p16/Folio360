import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  Globe,
  Lock,
  X,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import { isDocumentReady } from '@/features/documents/DocumentStatusBadge';
import {
  formatDocumentCategory,
  formatFileSize,
} from '@/features/documents/DocumentUploadWidget';
import { educationService } from '@/services/api/education.service';
import type { Document, Education, EducationCreate, EducationLevel, Visibility } from '@/types/api';
import {
  EDUCATION_LEVEL_OPTIONS,
  MONTH_OPTIONS,
  toInitialFormValues,
  validateEducationForm,
  type EducationFormErrors,
  type EducationFormValues,
} from './educationHelpers';

interface EducationFormModalProps {
  open: boolean;
  editingRecord: Education | null;
  availableDocuments?: Document[];
  onClose: () => void;
  onSaved: (record: Education, mode: 'create' | 'edit') => void | Promise<void>;
}

const INPUT_BASE_CLASS =
  'h-10 w-full rounded-md border bg-[var(--bg-main)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 disabled:cursor-not-allowed disabled:opacity-50';

const TEXTAREA_BASE_CLASS =
  'w-full rounded-md border bg-[var(--bg-main)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 disabled:cursor-not-allowed disabled:opacity-50';

const LABEL_CLASS =
  'block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)] mb-1.5';

const SECTION_HEADING_CLASS =
  'font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]';

function fieldBorder(hasError?: string): string {
  return hasError
    ? 'border-[var(--danger-border)]'
    : 'border-[var(--border-medium)] focus:border-[var(--text-primary)]';
}

function hasOptionalEducationDetails(record?: Education | null): boolean {
  if (!record) return false;
  return Boolean(
    record.university_or_board?.trim() ||
      record.specialization?.trim() ||
      record.country?.trim() ||
      record.state?.trim() ||
      record.start_month ||
      record.end_month ||
      record.description?.trim() ||
      (record.document_ids?.length ?? 0) > 0 ||
      (record.documents?.length ?? 0) > 0,
  );
}

function buildUpdatePayload(
  editingRecord: Education,
  values: EducationFormValues,
): Partial<EducationCreate> {
  const nextInstitution = values.institution.trim();
  const nextUniversity = values.university_or_board.trim() || null;
  const nextLevel = values.education_level;
  const nextDegree = values.degree.trim();
  const nextBranch = values.branch.trim() || null;
  const nextSpecialization = values.specialization.trim() || null;
  const nextCountry = values.country.trim() || null;
  const nextState = values.state.trim() || null;
  const nextStartMonth = values.start_month.trim() ? Number(values.start_month) : null;
  const nextStartYear = values.start_year.trim() ? Number(values.start_year) : null;
  const nextEndMonth =
    values.is_current || !values.end_month.trim() ? null : Number(values.end_month);
  const nextEndYear =
    values.is_current || !values.end_year.trim() ? null : Number(values.end_year);
  const nextIsCurrent = values.is_current;
  const nextDescription = values.description.trim() || null;
  const nextVisibility = values.visibility;

  const patchPayload: Partial<EducationCreate> = {};
  if (nextInstitution !== editingRecord.institution) patchPayload.institution = nextInstitution;
  if (nextUniversity !== (editingRecord.university_or_board ?? null)) {
    patchPayload.university_or_board = nextUniversity;
  }
  if (nextLevel !== (editingRecord.education_level ?? 'undergraduate')) {
    patchPayload.education_level = nextLevel;
  }
  if (nextDegree !== editingRecord.degree) patchPayload.degree = nextDegree;
  if (nextBranch !== (editingRecord.branch ?? null)) patchPayload.branch = nextBranch;
  if (nextSpecialization !== (editingRecord.specialization ?? null)) {
    patchPayload.specialization = nextSpecialization;
  }
  if (nextCountry !== (editingRecord.country ?? null)) patchPayload.country = nextCountry;
  if (nextState !== (editingRecord.state ?? null)) patchPayload.state = nextState;
  if (nextStartMonth !== (editingRecord.start_month ?? null)) {
    patchPayload.start_month = nextStartMonth;
  }
  if (nextStartYear !== (editingRecord.start_year ?? null)) {
    patchPayload.start_year = nextStartYear;
  }
  if (nextIsCurrent !== editingRecord.is_current) patchPayload.is_current = nextIsCurrent;
  if (nextEndMonth !== (editingRecord.end_month ?? null)) patchPayload.end_month = nextEndMonth;
  if (nextEndYear !== (editingRecord.end_year ?? null)) patchPayload.end_year = nextEndYear;
  if (nextDescription !== (editingRecord.description ?? null)) {
    patchPayload.description = nextDescription;
  }
  const previousDocIds =
    editingRecord.document_ids ?? (editingRecord.documents ?? []).map((doc) => doc.id);
  const docsChanged =
    values.document_ids.length !== previousDocIds.length ||
    values.document_ids.some((id, index) => id !== previousDocIds[index]);
  if (docsChanged) {
    patchPayload.document_ids = values.document_ids;
  }
  if (nextVisibility !== editingRecord.visibility) patchPayload.visibility = nextVisibility;

  return patchPayload;
}

function buildCreatePayload(values: EducationFormValues): EducationCreate {
  return {
    institution: values.institution.trim(),
    university_or_board: values.university_or_board.trim() || null,
    education_level: values.education_level,
    degree: values.degree.trim(),
    branch: values.branch.trim() || null,
    specialization: values.specialization.trim() || null,
    country: values.country.trim() || null,
    state: values.state.trim() || null,
    start_month: values.start_month.trim() ? Number(values.start_month) : null,
    start_year: values.start_year.trim() ? Number(values.start_year) : null,
    end_month: values.is_current || !values.end_month.trim() ? null : Number(values.end_month),
    end_year: values.is_current || !values.end_year.trim() ? null : Number(values.end_year),
    is_current: values.is_current,
    description: values.description.trim() || null,
    document_ids: values.document_ids,
    visibility: values.visibility,
    result_type: null,
    result_value: null,
    show_result_publicly: false,
    achievements: [],
  };
}

/** Modal form for creating or editing a single academic timeline entry. */
export const EducationFormModal: React.FC<EducationFormModalProps> = ({
  open,
  editingRecord,
  availableDocuments = [],
  onClose,
  onSaved,
}) => {
  const [values, setValues] = useState<EducationFormValues>(() =>
    toInitialFormValues(editingRecord),
  );
  const [showMoreDetails, setShowMoreDetails] = useState<boolean>(() =>
    hasOptionalEducationDetails(editingRecord),
  );
  const [errors, setErrors] = useState<EducationFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValues(toInitialFormValues(editingRecord));
    setShowMoreDetails(hasOptionalEducationDetails(editingRecord));
    setErrors({});
    setSubmitError(null);
    setSaving(false);
  }, [open, editingRecord]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const isEdit = Boolean(editingRecord);

  const updateField = <K extends keyof EducationFormValues>(
    field: K,
    value: EducationFormValues[K],
  ) => {
    setValues((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      if (!prev[field] && !prev.date_range) return prev;
      const next = { ...prev };
      delete next[field];
      if (
        field === 'start_month' ||
        field === 'start_year' ||
        field === 'end_month' ||
        field === 'end_year' ||
        field === 'is_current'
      ) {
        delete next.date_range;
      }
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const handleCurrentToggle = (checked: boolean) => {
    setValues((prev) => ({
      ...prev,
      is_current: checked,
      end_month: checked ? '' : prev.end_month,
      end_year: checked ? '' : prev.end_year,
    }));
    setErrors((prev) => {
      const next = { ...prev };
      delete next.is_current;
      delete next.end_month;
      delete next.end_year;
      delete next.date_range;
      return next;
    });
    if (submitError) setSubmitError(null);
  };

  const toggleDocumentAttachment = (documentId: string) => {
    setValues((prev) => {
      const exists = prev.document_ids.includes(documentId);
      const nextIds = exists
        ? prev.document_ids.filter((id) => id !== documentId)
        : [...prev.document_ids, documentId];
      return { ...prev, document_ids: nextIds };
    });
    if (submitError) setSubmitError(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;

    const validationErrors = validateEducationForm(values);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      if (
        validationErrors.university_or_board ||
        validationErrors.country ||
        validationErrors.state ||
        validationErrors.start_month ||
        validationErrors.end_month ||
        validationErrors.description
      ) {
        setShowMoreDetails(true);
      }
      return;
    }

    setSaving(true);
    setSubmitError(null);

    try {
      let saved: Education;
      if (isEdit && editingRecord) {
        const patchPayload = buildUpdatePayload(editingRecord, values);
        if (Object.keys(patchPayload).length === 0) {
          setSaving(false);
          onClose();
          return;
        }
        saved = await educationService.update(editingRecord.id, patchPayload);
      } else {
        saved = await educationService.create(buildCreatePayload(values));
      }
      await onSaved(saved, isEdit ? 'edit' : 'create');
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Unable to save this education record. Please try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/55 p-4 backdrop-blur-[2px]"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="education-modal-title"
        className="my-auto flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-6 py-4">
          <div>
            <p className={SECTION_HEADING_CLASS}>
              {isEdit ? 'Edit Academic Entry' : 'New Academic Entry'}
            </p>
            <h2
              id="education-modal-title"
              className="mt-1 font-serif text-2xl text-[var(--text-primary)]"
            >
              {isEdit ? 'Edit education' : 'Add education'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close education form"
            className="rounded-full p-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {submitError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-xs text-[var(--danger-text)]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            {/* Essential Academic Details */}
            <section aria-labelledby="edu-section-details">
              <h3 id="edu-section-details" className={`${SECTION_HEADING_CLASS} mb-3`}>
                Core Details
              </h3>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="edu-level" className={LABEL_CLASS}>
                    Education Level <span className="text-[var(--danger-text)]">*</span>
                  </label>
                  <select
                    id="edu-level"
                    value={values.education_level}
                    onChange={(e) =>
                      updateField('education_level', e.target.value as EducationLevel)
                    }
                    aria-invalid={Boolean(errors.education_level)}
                    className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.education_level)}`}
                  >
                    {EDUCATION_LEVEL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {errors.education_level && (
                    <p className="mt-1 text-xs text-[var(--danger-text)]">
                      {errors.education_level}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="edu-degree" className={LABEL_CLASS}>
                    Degree / Qualification <span className="text-[var(--danger-text)]">*</span>
                  </label>
                  <input
                    id="edu-degree"
                    type="text"
                    value={values.degree}
                    onChange={(e) => updateField('degree', e.target.value)}
                    placeholder="e.g., B.E., Class XII, Diploma"
                    aria-invalid={Boolean(errors.degree)}
                    className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.degree)}`}
                  />
                  {errors.degree && (
                    <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.degree}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="edu-institution" className={LABEL_CLASS}>
                    Institution / College <span className="text-[var(--danger-text)]">*</span>
                  </label>
                  <input
                    id="edu-institution"
                    type="text"
                    value={values.institution}
                    onChange={(e) => updateField('institution', e.target.value)}
                    placeholder="e.g., R.V. College of Engineering"
                    aria-invalid={Boolean(errors.institution)}
                    className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.institution)}`}
                  />
                  {errors.institution && (
                    <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.institution}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="edu-branch" className={LABEL_CLASS}>
                    Field of Study <span className="opacity-70">(Optional)</span>
                  </label>
                  <input
                    id="edu-branch"
                    type="text"
                    value={values.branch}
                    onChange={(e) => updateField('branch', e.target.value)}
                    placeholder="e.g., Computer Science & Engineering"
                    aria-invalid={Boolean(errors.branch)}
                    className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.branch)}`}
                  />
                  {errors.branch && (
                    <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.branch}</p>
                  )}
                </div>
              </div>
            </section>

            {/* Timeline */}
            <section
              aria-labelledby="edu-section-timeline"
              className="border-t border-[var(--border-subtle)] pt-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="edu-section-timeline" className={SECTION_HEADING_CLASS}>
                  Years <span className="opacity-70">(Optional)</span>
                </h3>
                <label
                  htmlFor="edu-is-current"
                  className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]"
                >
                  <input
                    id="edu-is-current"
                    type="checkbox"
                    checked={values.is_current}
                    onChange={(e) => handleCurrentToggle(e.target.checked)}
                    className="h-4 w-4 rounded border-[var(--border-medium)] accent-[var(--accent)]"
                  />
                  <span>Currently studying here</span>
                </label>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="edu-start-year" className={LABEL_CLASS}>
                    Start Year <span className="opacity-70">(Optional)</span>
                  </label>
                  <input
                    id="edu-start-year"
                    type="number"
                    inputMode="numeric"
                    min={1950}
                    max={2040}
                    aria-label="Start year"
                    placeholder="e.g., 2022"
                    value={values.start_year}
                    onChange={(e) => updateField('start_year', e.target.value)}
                    aria-invalid={Boolean(errors.start_year || errors.date_range)}
                    className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.start_year || errors.date_range)}`}
                  />
                  {errors.start_year && (
                    <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.start_year}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="edu-end-year" className={LABEL_CLASS}>
                    End Year{' '}
                    <span className="opacity-70">
                      {values.is_current ? '(Present)' : '(Optional)'}
                    </span>
                  </label>
                  <input
                    id="edu-end-year"
                    type="number"
                    inputMode="numeric"
                    min={1950}
                    max={2045}
                    disabled={values.is_current}
                    aria-label="End year"
                    placeholder={values.is_current ? 'Present' : 'e.g., 2026'}
                    value={values.end_year}
                    onChange={(e) => updateField('end_year', e.target.value)}
                    aria-invalid={Boolean(errors.end_year || errors.date_range)}
                    className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.end_year || errors.date_range)}`}
                  />
                  {errors.end_year && (
                    <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.end_year}</p>
                  )}
                </div>
              </div>

              {errors.date_range && (
                <p
                  role="alert"
                  className="mt-2.5 flex items-center gap-1.5 text-xs text-[var(--danger-text)]"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{errors.date_range}</span>
                </p>
              )}
            </section>

            {/* Collapsible Optional Details */}
            <div className="border-t border-[var(--border-subtle)] pt-4">
              <button
                type="button"
                aria-expanded={showMoreDetails}
                onClick={() => setShowMoreDetails((prev) => !prev)}
                className="inline-flex cursor-pointer items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
              >
                {showMoreDetails ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                <span>More details (optional)</span>
              </button>

              {showMoreDetails && (
                <div className="mt-4 space-y-5">
                  <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
                    <div>
                      <label htmlFor="edu-university" className={LABEL_CLASS}>
                        University / Education Board
                      </label>
                      <input
                        id="edu-university"
                        type="text"
                        value={values.university_or_board}
                        onChange={(e) => updateField('university_or_board', e.target.value)}
                        placeholder="e.g., VTU, CBSE (if different)"
                        aria-invalid={Boolean(errors.university_or_board)}
                        className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.university_or_board)}`}
                      />
                    </div>

                    <div>
                      <label htmlFor="edu-specialization" className={LABEL_CLASS}>
                        Specialization
                      </label>
                      <input
                        id="edu-specialization"
                        type="text"
                        value={values.specialization}
                        onChange={(e) => updateField('specialization', e.target.value)}
                        placeholder="e.g., Artificial Intelligence & Systems"
                        className={`${INPUT_BASE_CLASS} ${fieldBorder()}`}
                      />
                    </div>

                    <div>
                      <label htmlFor="edu-country" className={LABEL_CLASS}>
                        Country
                      </label>
                      <input
                        id="edu-country"
                        type="text"
                        value={values.country}
                        onChange={(e) => updateField('country', e.target.value)}
                        placeholder="e.g., India"
                        aria-invalid={Boolean(errors.country)}
                        className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.country)}`}
                      />
                      {errors.country && (
                        <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.country}</p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="edu-state" className={LABEL_CLASS}>
                        State / Region
                      </label>
                      <input
                        id="edu-state"
                        type="text"
                        value={values.state}
                        onChange={(e) => updateField('state', e.target.value)}
                        placeholder="e.g., Karnataka"
                        aria-invalid={Boolean(errors.state)}
                        className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.state)}`}
                      />
                      {errors.state && (
                        <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.state}</p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="edu-start-month" className={LABEL_CLASS}>
                        Start Month
                      </label>
                      <select
                        id="edu-start-month"
                        aria-label="Start month"
                        value={values.start_month}
                        onChange={(e) => updateField('start_month', e.target.value)}
                        aria-invalid={Boolean(errors.start_month || errors.date_range)}
                        className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.start_month || errors.date_range)}`}
                      >
                        <option value="">Month</option>
                        {MONTH_OPTIONS.map((m) => (
                          <option key={m.value} value={String(m.value)}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      {errors.start_month && (
                        <p className="mt-1 text-xs text-[var(--danger-text)]">
                          {errors.start_month}
                        </p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="edu-end-month" className={LABEL_CLASS}>
                        End Month
                      </label>
                      <select
                        id="edu-end-month"
                        aria-label="End month"
                        disabled={values.is_current}
                        value={values.end_month}
                        onChange={(e) => updateField('end_month', e.target.value)}
                        aria-invalid={Boolean(errors.end_month || errors.date_range)}
                        className={`${INPUT_BASE_CLASS} ${fieldBorder(errors.end_month || errors.date_range)}`}
                      >
                        <option value="">Month</option>
                        {MONTH_OPTIONS.map((m) => (
                          <option key={m.value} value={String(m.value)}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      {errors.end_month && (
                        <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.end_month}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="edu-description" className={LABEL_CLASS}>
                        Description
                      </label>
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {values.description.length}/1500
                      </span>
                    </div>
                    <textarea
                      id="edu-description"
                      rows={3}
                      value={values.description}
                      onChange={(e) => updateField('description', e.target.value)}
                      placeholder="Relevant coursework, honors, thesis focus, or academic societies."
                      aria-invalid={Boolean(errors.description)}
                      className={`${TEXTAREA_BASE_CLASS} resize-y ${fieldBorder(errors.description)}`}
                    />
                    {errors.description && (
                      <p className="mt-1 text-xs text-[var(--danger-text)]">{errors.description}</p>
                    )}
                  </div>

                  <div>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className={SECTION_HEADING_CLASS}>Attached Vault Documents</h3>
                        <p className="mt-1 text-xs text-[var(--text-secondary)]">
                          Link files from your Document Vault directly to this education entry.
                        </p>
                      </div>
                      {values.document_ids.length > 0 && (
                        <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                          {values.document_ids.length} selected
                        </span>
                      )}
                    </div>

                    {availableDocuments.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-[var(--border-medium)] bg-[var(--bg-main)]/50 px-4 py-3 text-xs text-[var(--text-secondary)]">
                        No documents in your vault yet. Upload files in Your Academic Documents or the
                        Document Vault to attach them here.
                      </p>
                    ) : (
                      <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                        {availableDocuments.map((doc) => {
                          const checked = values.document_ids.includes(doc.id);
                          const ready = isDocumentReady(doc);
                          const disabled = saving || (!ready && !checked);
                          return (
                            <label
                              key={doc.id}
                              className={`flex items-start gap-3 rounded-lg border px-3.5 py-2.5 text-xs transition-colors ${
                                checked
                                  ? 'border-[var(--border-accent)] bg-[var(--nav-active-bg)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-main)]'
                              } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-[var(--border-medium)]'}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={() => toggleDocumentAttachment(doc.id)}
                                className="mt-0.5 h-4 w-4 rounded border-[var(--border-medium)] accent-[var(--accent)]"
                              />
                              <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate font-medium text-[var(--text-primary)]">
                                    {doc.title}
                                  </span>
                                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    {formatDocumentCategory(doc.category)}
                                  </span>
                                  <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                                    {formatFileSize(doc.size_bytes)}
                                  </span>
                                </div>
                                <p className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-secondary)]">
                                  {doc.original_filename}
                                  {!ready ? ` · ${doc.processing_status.replace('_', ' ')}` : ''}
                                </p>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Visibility */}
            <section
              aria-labelledby="edu-section-visibility"
              className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <h3 id="edu-section-visibility" className={SECTION_HEADING_CLASS}>
                  Visibility
                </h3>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  {values.visibility === 'public'
                    ? 'Shown on your public folio when public education is enabled.'
                    : 'Private by default and hidden from public views.'}
                </p>
              </div>
              <div className="inline-flex self-start rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] p-1 sm:self-auto">
                {(['private', 'public'] as Visibility[]).map((option) => {
                  const active = values.visibility === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateField('visibility', option)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] transition-colors ${
                        active
                          ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {option === 'public' ? (
                        <Globe className="h-3 w-3" />
                      ) : (
                        <Lock className="h-3 w-3" />
                      )}
                      {option}
                    </button>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 px-6 py-3.5">
            <PillButton variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </PillButton>
            <PillButton type="submit" disabled={saving}>
              <Check className="h-4 w-4" />
              {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Save education'}
            </PillButton>
          </div>
        </form>
      </div>
    </div>
  );
};
