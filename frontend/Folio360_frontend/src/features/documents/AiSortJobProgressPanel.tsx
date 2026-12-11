import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import {
  formatAiSortItemError,
  getAiSortJobStatusMeta,
  isManualReviewFallback,
} from '@/features/documents/aiSortHelpers';
import type {
  AiSortItemStatus,
  AiSortJobResponse,
  AiSortResultResponse,
  Document,
  UUID,
} from '@/types/api';

interface AiSortJobProgressPanelProps {
  jobs: AiSortJobResponse[];
  activeJob: AiSortJobResponse | null;
  documentsById: Record<UUID, Document | undefined>;
  resultsByDocId?: Record<UUID, AiSortResultResponse | undefined>;
  pollingPaused: boolean;
  queuedOverThreshold: boolean;
  refreshing: boolean;
  cancelling?: boolean;
  onSelectJob: (jobId: UUID) => void;
  onRefreshJob: () => void;
  onCancelJob?: () => void;
  onResumePolling: () => void;
  onRequeueDocumentIds: (docIds: UUID[]) => void;
}

function getItemBadgeMeta(status: AiSortItemStatus): { label: string; className: string } {
  switch (status) {
    case 'completed':
      return {
        label: 'Completed',
        className:
          'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'processing':
      return {
        label: 'Processing',
        className: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'retrying':
      return {
        label: 'Retrying',
        className: 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200',
      };
    case 'pending':
      return {
        label: 'Queued',
        className: 'border-[var(--border-medium)] bg-[var(--surface-muted)] text-[var(--text-secondary)]',
      };
    case 'failed':
      return {
        label: 'Failed',
        className: 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-text)]',
      };
  }
}

export const AiSortJobProgressPanel: React.FC<AiSortJobProgressPanelProps> = ({
  jobs,
  activeJob,
  documentsById,
  resultsByDocId = {},
  pollingPaused,
  queuedOverThreshold,
  refreshing,
  cancelling = false,
  onSelectJob,
  onRefreshJob,
  onCancelJob,
  onResumePolling,
  onRequeueDocumentIds,
}) => {
  if (!activeJob && jobs.length === 0) {
    return null;
  }

  const job = activeJob ?? jobs[0];
  const jobMeta = getAiSortJobStatusMeta(job.status);
  const settledCount = job.completed_documents + job.failed_documents;
  const pct =
    job.total_documents > 0
      ? Math.round((settledCount / job.total_documents) * 100)
      : 0;
  const failedItems = job.items.filter((item) => item.status === 'failed');
  const manualFallbackCount = job.items.filter(
    (item) =>
      item.status === 'completed' && isManualReviewFallback(resultsByDocId[item.document_id]),
  ).length;
  const headerBadgeClass =
    !jobMeta.isActive && job.status === 'completed' && manualFallbackCount > 0
      ? 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200'
      : jobMeta.badgeClass;
  const headerBadgeLabel =
    !jobMeta.isActive && job.status === 'completed' && manualFallbackCount > 0
      ? 'Manual review needed'
      : jobMeta.label;

  return (
    <section
      aria-labelledby="ai-sort-job-heading"
      className="space-y-3 rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] ${headerBadgeClass}`}
            >
              {jobMeta.isActive && <Loader2 className="h-3 w-3 animate-spin" />}
              {headerBadgeLabel}
            </span>
          </div>
          <h2
            id="ai-sort-job-heading"
            className="mt-1 font-serif text-xl text-[var(--text-primary)]"
          >
            {job.completed_documents} of {job.total_documents} classified
            {job.failed_documents > 0 ? ` · ${job.failed_documents} failed` : ''}
          </h2>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {jobs.length > 1 && (
            <select
              aria-label="Select recent AI Sort job"
              value={job.id}
              onChange={(e) => onSelectJob(e.target.value)}
              className="min-w-0 max-w-full rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--text-primary)] focus:outline-none cursor-pointer"
            >
              {jobs.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {new Date(entry.created_at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  — {entry.total_documents} doc{entry.total_documents === 1 ? '' : 's'} (
                  {getAiSortJobStatusMeta(entry.status).label})
                </option>
              ))}
            </select>
          )}
          <PillButton
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={onRefreshJob}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </PillButton>
          {jobMeta.isActive && onCancelJob && (
            <PillButton
              variant="secondary"
              size="sm"
              disabled={cancelling}
              onClick={onCancelJob}
            >
              <XCircle className="h-3.5 w-3.5 text-[var(--danger-text)]" />
              {cancelling ? 'Cancelling…' : 'Cancel AI Sort'}
            </PillButton>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="space-y-1.5">
        <div
          role="progressbar"
          aria-label="AI Sort batch progress"
          aria-valuenow={settledCount}
          aria-valuemin={0}
          aria-valuemax={job.total_documents}
          className="h-2 w-full overflow-hidden rounded-full bg-[var(--progress-track)]"
        >
          <div
            className="h-full rounded-full bg-[var(--progress-fill)] transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="text-xs text-[var(--text-secondary)]" role="status" aria-live="polite">
          {jobMeta.isActive
            ? 'Sorting in the background — you can stay here or continue working elsewhere.'
            : job.status === 'completed' && manualFallbackCount > 0
              ? `AI processing is temporarily unavailable for ${manualFallbackCount} document${
                  manualFallbackCount === 1 ? '' : 's'
                }. Review and classify manually below.`
              : job.status === 'completed'
                ? 'Classification finished. Review and confirm categories below.'
                : job.status === 'partial_failure'
                  ? `${job.completed_documents} succeeded and can be reviewed below; ${job.failed_documents} failed.`
                  : 'No documents in this batch could be classified.'}
        </p>
      </div>

      {/* Prolonged pending notice */}
      {job.status === 'pending' && queuedOverThreshold && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200"
        >
          <Clock className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">Still waiting in background queue</p>
            <p className="mt-0.5 opacity-90">
              Processing has not started yet while the job waits for an available background worker.
              You can leave this page and check back later.
            </p>
          </div>
        </div>
      )}

      {/* Paused polling after transient network errors */}
      {jobMeta.isActive && pollingPaused && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-xs text-[var(--danger-text)]"
        >
          <span>Automatic status updates paused after connection interruptions.</span>
          <PillButton variant="secondary" size="sm" onClick={onResumePolling}>
            Resume polling
          </PillButton>
        </div>
      )}

      {/* Per-item stacked list (bounded scroll in right column) */}
      <div className="max-h-[240px] space-y-2 overflow-y-auto pr-1">
        {job.items.map((item) => {
          const doc = documentsById[item.document_id];
          const itemManualFallback =
            item.status === 'completed' &&
            isManualReviewFallback(resultsByDocId[item.document_id]);
          const itemMeta = itemManualFallback
            ? {
                label: 'Manual review',
                className:
                  'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200',
              }
            : getItemBadgeMeta(item.status);
          const errorSummary = formatAiSortItemError(item.last_error);

          return (
            <div
              key={item.id}
              className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-[var(--text-primary)]">
                  {doc ? doc.title : `Document ${item.document_id.slice(0, 8)}…`}
                </p>
                {errorSummary && (
                  <p className="mt-1 text-[11px] text-[var(--danger-text)]">{errorSummary}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {item.attempt_count > 1 && (
                  <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                    Attempt {item.attempt_count}
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.06em] ${itemMeta.className}`}
                >
                  {(item.status === 'processing' || item.status === 'retrying') && (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  )}
                  {item.status === 'completed' && !itemManualFallback && (
                    <CheckCircle2 className="h-2.5 w-2.5" />
                  )}
                  {(item.status === 'failed' || itemManualFallback) && (
                    <AlertTriangle className="h-2.5 w-2.5" />
                  )}
                  {itemMeta.label}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {failedItems.length > 0 && !jobMeta.isActive && (
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-subtle)] pt-3">
          <PillButton
            variant="secondary"
            size="sm"
            onClick={() => onRequeueDocumentIds(failedItems.map((i) => i.document_id))}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Prepare {failedItems.length} failed for retry
          </PillButton>
        </div>
      )}
    </section>
  );
};
