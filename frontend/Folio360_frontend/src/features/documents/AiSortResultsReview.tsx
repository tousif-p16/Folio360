import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { PillButton } from '@/design/components/PillButton';
import { DocumentThumbnail } from '@/features/certificates/DocumentThumbnail';
import { isDocumentReady } from '@/features/documents/DocumentStatusBadge';
import {
  DOCUMENT_CATEGORY_OPTIONS,
  formatDocumentCategory,
} from '@/features/documents/DocumentUploadWidget';
import {
  AI_SORT_CONFIDENCE_THRESHOLD,
  extractSafeAiSortMetadata,
  extractSafePageEvidence,
  formatAiSortBroadType,
  formatAiSortConfidence,
  formatAiSortSubcategory,
} from '@/features/documents/aiSortHelpers';
import type {
  AiSortResultResponse,
  Document,
  DocumentCategory,
  DocumentCategoryInfo,
  UUID,
} from '@/types/api';

interface AiSortResultsReviewProps {
  results: AiSortResultResponse[];
  documentsById: Record<UUID, Document | undefined>;
  categories: DocumentCategoryInfo[];
  categoryDrafts: Record<UUID, DocumentCategory>;
  onCategoryDraftChange: (docId: UUID, category: DocumentCategory) => void;
  selectedConfirmIds: Set<UUID>;
  onToggleConfirmSelect: (docId: UUID) => void;
  allowRecategorize: boolean;
  onAllowRecategorizeChange: (checked: boolean) => void;
  recategorizePrompted: boolean;
  confirming: boolean;
  confirmSuccessMsg: string | null;
  loadingResults: boolean;
  onConfirmSelected: () => void;
  onConfirmSingle: (docId: UUID) => void;
}

export const AiSortResultsReview: React.FC<AiSortResultsReviewProps> = ({
  results,
  documentsById,
  categories,
  categoryDrafts,
  onCategoryDraftChange,
  selectedConfirmIds,
  onToggleConfirmSelect,
  allowRecategorize,
  onAllowRecategorizeChange,
  recategorizePrompted,
  confirming,
  confirmSuccessMsg,
  loadingResults,
  onConfirmSelected,
  onConfirmSingle,
}) => {
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<Record<UUID, boolean>>({});

  if (!loadingResults && results.length === 0 && !confirmSuccessMsg) {
    return null;
  }

  const categoryOptions =
    categories.length > 0
      ? categories.map((item) => ({ value: item.key, label: item.label }))
      : DOCUMENT_CATEGORY_OPTIONS;

  const confirmableSelectedCount = results.filter((res) => {
    if (!selectedConfirmIds.has(res.document_id)) return false;
    return res.status === 'completed';
  }).length;

  return (
    <section
      aria-labelledby="ai-sort-review-heading"
      className="space-y-4 rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] p-5"
    >
      <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            id="ai-sort-review-heading"
            className="font-serif text-2xl text-[var(--text-primary)]"
          >
            Classification suggestions
          </h2>
          <p
            role="note"
            className="mt-1 inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]"
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span>
              AI-suggested &amp; unverified — review and confirm before updating your Document Vault.
            </span>
          </p>
        </div>

        {results.length > 0 && (
          <PillButton
            variant="primary"
            size="sm"
            disabled={confirmableSelectedCount === 0 || confirming}
            onClick={onConfirmSelected}
          >
            {confirming ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Applying categories…
              </>
            ) : (
              <>
                <Check className="h-3.5 w-3.5" />
                Confirm selected ({confirmableSelectedCount})
              </>
            )}
          </PillButton>
        )}
      </div>

      {confirmSuccessMsg && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-accent)] bg-[var(--bg-secondary)]/70 px-4 py-3 text-xs text-[var(--text-primary)]"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span>{confirmSuccessMsg}</span>
          </div>
          <Link
            to="/workspace/documents"
            className="font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--text-primary)] underline-offset-4 hover:underline"
          >
            View in Document Vault
          </Link>
        </div>
      )}

      {/* Explicit Recategorization Toggle */}
      {results.some((r) => r.confirmed_at !== null) && (
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs transition-colors ${
            recategorizePrompted
              ? 'border-amber-500/50 bg-amber-500/10 text-[var(--text-primary)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)]/45 text-[var(--text-secondary)]'
          }`}
        >
          <input
            type="checkbox"
            checked={allowRecategorize}
            onChange={(e) => onAllowRecategorizeChange(e.target.checked)}
            disabled={confirming}
            className="mt-0.5"
          />
          <div>
            <p className="font-medium text-[var(--text-primary)]">
              Allow overwriting previously confirmed categories
            </p>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              Required if you change a document&rsquo;s category after it was already confirmed.
            </p>
          </div>
        </label>
      )}

      {loadingResults && results.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--text-secondary)]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading classification details…</span>
        </div>
      ) : (
        <div className="space-y-3">
          {results.map((result) => {
            const doc = documentsById[result.document_id];
            const currentVaultCategory = doc?.category ?? 'other';
            const chosenCategory =
              categoryDrafts[result.document_id] ??
              result.suggested_category ??
              result.confirmed_category ??
              currentVaultCategory;
            const subcategoryLabel = formatAiSortSubcategory(result.subcategory);
            const lowConfidence =
              result.confidence !== null && result.confidence < AI_SORT_CONFIDENCE_THRESHOLD;
            const showReviewWarning =
              result.needs_review || lowConfidence || result.uncertain_fields.length > 0;
            const metadataEntries = extractSafeAiSortMetadata(result);
            const pageEvidence = extractSafePageEvidence(result);
            const detailsExpanded = Boolean(expandedEvidenceIds[result.document_id]);
            const isChecked = selectedConfirmIds.has(result.document_id);
            const alreadyConfirmedSame =
              result.confirmed_at !== null && result.confirmed_category === chosenCategory;
            const wouldChangeConfirmed =
              result.confirmed_at !== null &&
              result.confirmed_category !== null &&
              result.confirmed_category !== chosenCategory;

            return (
              <article
                key={result.document_id}
                className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${doc?.title ?? result.document_id} for confirmation`}
                      checked={isChecked}
                      disabled={confirming || result.status !== 'completed'}
                      onChange={() => onToggleConfirmSelect(result.document_id)}
                      className="mt-1"
                    />
                    {doc && isDocumentReady(doc) ? (
                      <DocumentThumbnail doc={doc} size="sm" />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)]"
                      >
                        <FileText className="h-4 w-4 text-[var(--text-secondary)]" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {doc ? doc.title : `Document ${result.document_id.slice(0, 8)}…`}
                        </h3>
                        <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-amber-800 dark:text-amber-200">
                          {result.is_verified ? 'Verified' : 'AI-Suggested · Unverified'}
                        </span>
                        {result.confirmed_at && result.confirmed_category && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            Confirmed: {formatDocumentCategory(result.confirmed_category)}
                          </span>
                        )}
                      </div>

                      <div className="mt-2 grid grid-cols-1 gap-2 text-xs sm:grid-cols-4">
                        <div>
                          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                            AI Document Type
                          </p>
                          <p className="mt-0.5 font-medium text-[var(--text-primary)]">
                            {formatAiSortBroadType(result.document_type)}
                            {subcategoryLabel ? ` · ${subcategoryLabel}` : ''}
                          </p>
                        </div>
                        <div>
                          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                            Suggested Vault Category
                          </p>
                          <p className="mt-0.5 font-medium text-[var(--text-primary)]">
                            {result.suggested_category
                              ? formatDocumentCategory(result.suggested_category)
                              : 'None'}
                          </p>
                        </div>
                        <div>
                          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                            Confidence
                          </p>
                          <p className="mt-0.5 text-[var(--text-primary)]">
                            {formatAiSortConfidence(result.confidence)}
                          </p>
                        </div>
                        <div>
                          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                            Pages Inspected
                          </p>
                          <p className="mt-0.5 text-[var(--text-primary)]">
                            {result.pages_inspected !== null ? result.pages_inspected : '—'}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {showReviewWarning && (
                  <div
                    role="status"
                    className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <div>
                      <span className="font-medium">Manual check recommended:</span>{' '}
                      {lowConfidence
                        ? 'Confidence is below 70%. '
                        : 'AI flagged this file for review. '}
                      Verify the category before confirming.
                      {result.uncertain_fields.length > 0 && (
                        <span className="block mt-1 font-mono text-[11px]">
                          Uncertain fields: {result.uncertain_fields.join(', ')}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {result.summary && (
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-medium text-[var(--text-primary)]">Summary: </span>
                    {result.summary}
                  </p>
                )}

                {/* Safe Metadata & Page Evidence Collapsible */}
                {(metadataEntries.length > 0 || pageEvidence.length > 0) && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/45">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvidenceIds((prev) => ({
                          ...prev,
                          [result.document_id]: !prev[result.document_id],
                        }))
                      }
                      aria-expanded={detailsExpanded}
                      className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2 text-left font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <span>
                        Extracted Details &amp; Evidence ({metadataEntries.length} fields,{' '}
                        {pageEvidence.length} page refs)
                      </span>
                      {detailsExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>

                    {detailsExpanded && (
                      <div className="space-y-3 border-t border-[var(--border-subtle)] px-3.5 py-3 text-xs">
                        {metadataEntries.length > 0 && (
                          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {metadataEntries.map((entry) => (
                              <div key={entry.key} className="min-w-0">
                                <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                                  {entry.label}
                                </dt>
                                <dd className="mt-0.5 break-words text-[var(--text-primary)]">
                                  {entry.value}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        )}

                        {pageEvidence.length > 0 && (
                          <div>
                            <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                              Page Evidence
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {pageEvidence.map((ev) => (
                                <span
                                  key={`${ev.page_number}-${ev.source}`}
                                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                                >
                                  Page {ev.page_number} ({ev.source.replace('_', ' ')})
                                  {ev.fields.length > 0 ? `: ${ev.fields.join(', ')}` : ''}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Category Correction & Confirm Row */}
                <div className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label
                      htmlFor={`ai-sort-cat-${result.document_id}`}
                      className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]"
                    >
                      Vault Category:
                    </label>
                    <select
                      id={`ai-sort-cat-${result.document_id}`}
                      aria-label={`Vault category for ${doc?.title ?? result.document_id}`}
                      value={chosenCategory}
                      disabled={confirming}
                      onChange={(e) =>
                        onCategoryDraftChange(
                          result.document_id,
                          e.target.value as DocumentCategory,
                        )
                      }
                      className="rounded-full border border-[var(--border-medium)] bg-[var(--surface-elevated)] px-3.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--text-primary)] focus:outline-none cursor-pointer"
                    >
                      {categoryOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {doc && (
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        Current: {formatDocumentCategory(doc.category)}
                      </span>
                    )}
                    {wouldChangeConfirmed && !allowRecategorize && (
                      <span className="text-[11px] text-amber-700 dark:text-amber-300">
                        Enable recategorization above to replace confirmed category
                      </span>
                    )}
                  </div>

                  <PillButton
                    variant={alreadyConfirmedSame ? 'secondary' : 'primary'}
                    size="sm"
                    disabled={confirming || result.status !== 'completed'}
                    onClick={() => onConfirmSingle(result.document_id)}
                  >
                    <Check className="h-3.5 w-3.5" />
                    {alreadyConfirmedSame ? 'Re-confirm category' : 'Confirm category'}
                  </PillButton>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
