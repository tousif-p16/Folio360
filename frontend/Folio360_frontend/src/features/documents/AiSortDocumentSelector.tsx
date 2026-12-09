import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  Lock,
  Search,
  Sparkles,
} from 'lucide-react';
import { EmptyState } from '@/design/components/EditorialStates';
import { PillButton } from '@/design/components/PillButton';
import { DocumentThumbnail } from '@/features/certificates/DocumentThumbnail';
import {
  DocumentStatusBadge,
  isDocumentReady,
} from '@/features/documents/DocumentStatusBadge';
import {
  formatDocumentCategory,
  formatFileSize,
} from '@/features/documents/DocumentUploadWidget';
import {
  AI_SORT_DEFAULT_BATCH_LIMIT,
  AI_SORT_SCHEMA_MAX_BATCH,
  getAiSortEligibility,
} from '@/features/documents/aiSortHelpers';
import type { AiSortResultResponse, Document, UUID } from '@/types/api';

interface AiSortDocumentSelectorProps {
  documents: Document[];
  totalDocuments: number;
  hasMoreDocuments: boolean;
  loadingMoreDocuments: boolean;
  loadingDocuments?: boolean;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onLoadMoreDocuments: () => void;
  selectedIds: UUID[];
  onToggleSelect: (docId: UUID) => void;
  onSelectAllEligible: () => void;
  onClearSelection: () => void;
  activeJobDocIds: ReadonlySet<UUID>;
  resultsByDocId: Record<UUID, AiSortResultResponse | undefined>;
  allowReclassify: boolean;
  onAllowReclassifyChange: (checked: boolean) => void;
  reclassifyPrompted: boolean;
  submittingJob: boolean;
  onRunAiSort: () => void;
}

export const AiSortDocumentSelector: React.FC<AiSortDocumentSelectorProps> = ({
  documents,
  totalDocuments,
  hasMoreDocuments,
  loadingMoreDocuments,
  loadingDocuments = false,
  searchQuery,
  onSearchQueryChange,
  onLoadMoreDocuments,
  selectedIds,
  onToggleSelect,
  onSelectAllEligible,
  onClearSelection,
  activeJobDocIds,
  resultsByDocId,
  allowReclassify,
  onAllowReclassifyChange,
  reclassifyPrompted,
  submittingJob,
  onRunAiSort,
}) => {
  const selectedSet = new Set(selectedIds);
  const eligibleDocs = documents.filter((doc) => {
    const elig = getAiSortEligibility(doc);
    if (!elig.eligible || activeJobDocIds.has(doc.id)) return false;
    const knownConfirmed = Boolean(resultsByDocId[doc.id]?.confirmed_at);
    return allowReclassify || !knownConfirmed;
  });

  const exceedsSchemaMax = selectedIds.length > AI_SORT_SCHEMA_MAX_BATCH;
  const exceedsDefaultLimit = selectedIds.length > AI_SORT_DEFAULT_BATCH_LIMIT;

  return (
    <section
      aria-labelledby="ai-sort-selector-heading"
      className="space-y-3 rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] p-4"
    >
      <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2
            id="ai-sort-selector-heading"
            className="font-serif text-xl text-[var(--text-primary)]"
          >
            Sort existing Vault files
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Pick up to {AI_SORT_DEFAULT_BATCH_LIMIT} ready files from your Document Vault.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            data-testid="ai-sort-selection-count"
            className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-1 font-mono text-[11px] text-[var(--text-primary)]"
          >
            {selectedIds.length} / {AI_SORT_DEFAULT_BATCH_LIMIT} selected
          </span>
          <PillButton
            variant="primary"
            size="sm"
            disabled={selectedIds.length === 0 || submittingJob || exceedsSchemaMax}
            onClick={onRunAiSort}
          >
            {submittingJob ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Queueing AI Sort…
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                Run AI Sort ({selectedIds.length})
              </>
            )}
          </PillButton>
        </div>
      </div>

      {/* Search & Batch Controls */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            type="search"
            aria-label="Search Vault documents for AI Sort"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="Search documents by title, filename, or notes…"
            className="w-full rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] py-2 pl-9 pr-4 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--text-primary)] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {loadingDocuments && (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--text-secondary)]"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Searching…
            </span>
          )}
          <PillButton
            variant="secondary"
            size="sm"
            disabled={eligibleDocs.length === 0 || submittingJob}
            onClick={onSelectAllEligible}
          >
            Select eligible (up to {AI_SORT_DEFAULT_BATCH_LIMIT})
          </PillButton>
          {selectedIds.length > 0 && (
            <PillButton
              variant="ghost"
              size="sm"
              disabled={submittingJob}
              onClick={onClearSelection}
            >
              Clear selection
            </PillButton>
          )}
        </div>
      </div>

      {/* Reclassification Opt-In Control */}
      <label
        className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
          reclassifyPrompted
            ? 'border-amber-500/50 bg-amber-500/10 text-[var(--text-primary)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)]/35 text-[var(--text-secondary)]'
        }`}
      >
        <input
          type="checkbox"
          checked={allowReclassify}
          onChange={(e) => onAllowReclassifyChange(e.target.checked)}
          disabled={submittingJob}
        />
        <span className="font-medium text-[var(--text-primary)]">
          Allow reclassification of already-confirmed documents
        </span>
      </label>

      {exceedsDefaultLimit && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {selectedIds.length} documents selected. If this server enforces the default batch cap of{' '}
            {AI_SORT_DEFAULT_BATCH_LIMIT}, reduce your selection or split into smaller batches.
          </span>
        </div>
      )}

      {/* Document Cards */}
      {documents.length === 0 ? (
        <EmptyState
          title={searchQuery.trim() ? 'No matching documents' : 'Your Document Vault is empty'}
          description={
            searchQuery.trim()
              ? 'No documents matched your search filter. Try another query or clear search.'
              : 'Upload academic marksheets, certificates, or supporting PDFs/images to your Document Vault first.'
          }
          action={
            searchQuery.trim() ? (
              <PillButton variant="secondary" size="sm" onClick={() => onSearchQueryChange('')}>
                Clear search
              </PillButton>
            ) : (
              <PillButton to="/workspace/documents" size="sm">
                Open Document Vault
              </PillButton>
            )
          }
        />
      ) : (
        <div className="space-y-3">
          <div className="grid max-h-[420px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            {documents.map((doc) => {
              const elig = getAiSortEligibility(doc);
              const inActiveJob = activeJobDocIds.has(doc.id);
              const result = resultsByDocId[doc.id];
              const isConfirmed = Boolean(result?.confirmed_at);
              const blockedByConfirmation = isConfirmed && !allowReclassify;
              const disabled = !elig.eligible || inActiveJob || blockedByConfirmation || submittingJob;
              const checked = selectedSet.has(doc.id);

              const baseFilename = doc.original_filename.replace(/\.[^.]+$/, '');
              const showFilename = baseFilename.toLowerCase() !== doc.title.trim().toLowerCase();

              return (
                <div
                  key={doc.id}
                  className={`flex items-start gap-2.5 rounded-lg border p-2.5 transition-colors ${
                    checked
                      ? 'border-[var(--border-accent)] bg-[var(--bg-secondary)]/70'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-main)]'
                  } ${!elig.eligible || inActiveJob ? 'opacity-75' : ''}`}
                >
                  <input
                    type="checkbox"
                    id={`ai-sort-doc-${doc.id}`}
                    aria-label={`Select ${doc.title} for AI Sort`}
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onToggleSelect(doc.id)}
                    className="mt-1 shrink-0"
                  />
                  {isDocumentReady(doc) ? (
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
                    <label
                      htmlFor={`ai-sort-doc-${doc.id}`}
                      className={`block truncate text-sm font-medium text-[var(--text-primary)] ${
                        disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      {doc.title}
                    </label>

                    <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-secondary)]">
                      {showFilename
                        ? `${doc.original_filename} · ${formatFileSize(doc.size_bytes)}`
                        : formatFileSize(doc.size_bytes)}
                    </p>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {doc.processing_status !== 'ready' && (
                        <DocumentStatusBadge status={doc.processing_status} />
                      )}
                      <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                        {formatDocumentCategory(doc.category)}
                      </span>
                      {inActiveJob && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] text-amber-800 dark:text-amber-200">
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          In active job
                        </span>
                      )}
                      {isConfirmed && result && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-accent)] bg-[var(--bg-secondary)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-primary)]">
                          {allowReclassify ? (
                            <CheckCircle2 className="h-3 w-3 text-[var(--accent)]" />
                          ) : (
                            <Lock className="h-3 w-3 text-[var(--text-secondary)]" />
                          )}
                          Confirmed: {formatDocumentCategory(result.confirmed_category ?? doc.category)}
                        </span>
                      )}
                    </div>

                    {!elig.eligible && elig.reason && (
                      <p className="mt-1 text-[11px] text-[var(--danger-text)]">
                        {elig.reason}
                      </p>
                    )}
                    {elig.eligible && blockedByConfirmation && (
                      <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                        Already confirmed — enable reclassification above to re-sort.
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {hasMoreDocuments && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
              <p className="font-mono text-[11px] text-[var(--text-secondary)]">
                Showing {documents.length} of {totalDocuments} documents
              </p>
              <PillButton
                variant="secondary"
                size="sm"
                disabled={loadingMoreDocuments}
                onClick={onLoadMoreDocuments}
              >
                {loadingMoreDocuments ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading more…
                  </>
                ) : (
                  'Load more documents'
                )}
              </PillButton>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
