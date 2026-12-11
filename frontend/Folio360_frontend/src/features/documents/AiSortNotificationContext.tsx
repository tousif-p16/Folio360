import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { formatAiSortApiError } from '@/features/documents/aiSortHelpers';
import { aiSortService, documentsService } from '@/services/api';
import type { AiSortJobResponse, Document, UUID } from '@/types/api';

export type AiSortNotificationPhase =
  | 'uploading'
  | 'scanning'
  | 'sorting'
  | 'completed'
  | 'partial_failure'
  | 'cancelled'
  | 'failed';

export interface AiSortNotificationState {
  id: string;
  phase: AiSortNotificationPhase;
  dismissed: boolean;
  totalFiles: number;
  uploadedFiles: number;
  uploadFailures: number;
  currentFilename: string | null;
  job: AiSortJobResponse | null;
  jobId: UUID | null;
  errorMessage: string | null;
}

export interface MassUploadBatchResult {
  uploadedDocs: Document[];
  job: AiSortJobResponse | null;
  errorMessage: string | null;
}

interface AiSortNotificationContextValue {
  notification: AiSortNotificationState | null;
  isBatchBusy: boolean;
  cancelling: boolean;
  batchVersion: number;
  dismissNotification: () => void;
  startMassUploadAndSort: (files: File[]) => Promise<MassUploadBatchResult>;
  cancelBatch: (explicitJobId?: UUID | null) => Promise<AiSortJobResponse | null>;
  trackJob: (job: AiSortJobResponse) => void;
  notifyDocumentsUpdated: () => void;
}

const AiSortNotificationContext = createContext<AiSortNotificationContextValue | null>(null);

const SCAN_POLL_INTERVAL_MS = 600;
const MAX_SCAN_WAIT_ATTEMPTS = 25;
const JOB_POLL_INTERVAL_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function phaseIsActive(phase: AiSortNotificationPhase): boolean {
  return phase === 'uploading' || phase === 'scanning' || phase === 'sorting';
}

function mapJobStatusToPhase(
  status: AiSortJobResponse['status'],
): { phase: AiSortNotificationPhase; settled: boolean } {
  if (status === 'completed' || status === 'partial_failure' || status === 'failed') {
    return { phase: status, settled: true };
  }
  return { phase: 'sorting', settled: false };
}

function getTitleForDoc(filename: string): string {
  const stripped = filename.replace(/\.[^.]+$/, '').trim();
  return stripped || filename;
}

interface AiSortNotificationProviderProps {
  onDashboardRefresh?: () => void;
  children: React.ReactNode;
}

export const AiSortNotificationProvider: React.FC<AiSortNotificationProviderProps> = ({
  onDashboardRefresh,
  children,
}) => {
  const [notification, setNotification] = useState<AiSortNotificationState | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [batchVersion, setBatchVersion] = useState(0);

  const mountedRef = useRef(true);
  const activeRunIdRef = useRef<string | null>(null);
  const cancelledRunIdRef = useRef<string | null>(null);
  const notificationRef = useRef<AiSortNotificationState | null>(null);
  const uploadLockRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    notificationRef.current = notification;
  }, [notification]);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPollTimer();
    };
  }, [clearPollTimer]);

  const bumpVersion = useCallback(() => {
    if (!mountedRef.current) return;
    setBatchVersion((v) => v + 1);
    onDashboardRefresh?.();
  }, [onDashboardRefresh]);

  const scheduleJobWatch = useCallback(
    (runId: string, jobId: UUID) => {
      clearPollTimer();

      const pollOnce = async () => {
        if (!mountedRef.current || activeRunIdRef.current !== runId) return;
        try {
          const fresh = await aiSortService.getJob(jobId);
          if (!mountedRef.current || activeRunIdRef.current !== runId) return;

          const { phase, settled } = mapJobStatusToPhase(fresh.status);

          setNotification((prev) => {
            if (!prev || prev.id !== runId) return prev;
            return {
              ...prev,
              phase,
              job: fresh,
              jobId: fresh.id,
              currentFilename: null,
            };
          });

          if (settled) {
            bumpVersion();
            return;
          }
          pollTimerRef.current = window.setTimeout(() => {
            void pollOnce();
          }, JOB_POLL_INTERVAL_MS);
        } catch {
          if (!mountedRef.current || activeRunIdRef.current !== runId) return;
          pollTimerRef.current = window.setTimeout(() => {
            void pollOnce();
          }, JOB_POLL_INTERVAL_MS);
        }
      };

      pollTimerRef.current = window.setTimeout(() => {
        void pollOnce();
      }, JOB_POLL_INTERVAL_MS);
    },
    [bumpVersion, clearPollTimer],
  );

  const dismissNotification = useCallback(() => {
    setNotification((prev) => (prev ? { ...prev, dismissed: true } : prev));
  }, []);

  const cancelBatch = useCallback(
    async (explicitJobId?: UUID | null): Promise<AiSortJobResponse | null> => {
      const current = notificationRef.current;
      const runId = activeRunIdRef.current;
      const targetJobId = explicitJobId ?? current?.jobId ?? null;

      if (runId) {
        cancelledRunIdRef.current = runId;
      }
      clearPollTimer();
      uploadLockRef.current = false;
      setCancelling(true);

      let cancelledJob: AiSortJobResponse | null = null;
      try {
        if (targetJobId) {
          cancelledJob = await aiSortService.cancelJob(targetJobId);
        }
      } catch {
        // Still mark client batch cancelled so UI unblocks cleanly
      } finally {
        if (mountedRef.current) {
          setCancelling(false);
          setNotification((prev) => {
            if (!prev) return prev;
            if (explicitJobId && prev.jobId && prev.jobId !== explicitJobId) {
              return prev;
            }
            return {
              ...prev,
              phase: 'cancelled',
              currentFilename: null,
              job: cancelledJob ?? prev.job,
              errorMessage: 'Cancelled by user.',
            };
          });
          bumpVersion();
        }
      }
      return cancelledJob;
    },
    [bumpVersion, clearPollTimer],
  );

  const trackJob = useCallback(
    (job: AiSortJobResponse) => {
      if (uploadLockRef.current) return;
      const runId = `job-${job.id}-${Date.now()}`;
      activeRunIdRef.current = runId;
      const { phase, settled } = mapJobStatusToPhase(job.status);

      setNotification({
        id: runId,
        phase,
        dismissed: false,
        totalFiles: job.total_documents,
        uploadedFiles: job.total_documents,
        uploadFailures: 0,
        currentFilename: null,
        job,
        jobId: job.id,
        errorMessage: null,
      });

      if (!settled) {
        scheduleJobWatch(runId, job.id);
      }
    },
    [scheduleJobWatch],
  );

  const startMassUploadAndSort = useCallback(
    async (files: File[]): Promise<MassUploadBatchResult> => {
      if (files.length === 0 || uploadLockRef.current) {
        return { uploadedDocs: [], job: null, errorMessage: null };
      }

      uploadLockRef.current = true;
      clearPollTimer();
      const runId = `batch-${Date.now()}`;
      activeRunIdRef.current = runId;

      setNotification({
        id: runId,
        phase: 'uploading',
        dismissed: false,
        totalFiles: files.length,
        uploadedFiles: 0,
        uploadFailures: 0,
        currentFilename: files[0]?.name ?? null,
        job: null,
        jobId: null,
        errorMessage: null,
      });

      const uploadedDocs: Document[] = [];
      let uploadFailures = 0;
      let firstUploadError: string | null = null;

      try {
        for (let idx = 0; idx < files.length; idx += 1) {
          const file = files[idx];
          if (!mountedRef.current || cancelledRunIdRef.current === runId) break;

          setNotification((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  phase: 'uploading',
                  currentFilename: file.name,
                }
              : prev,
          );

          try {
            const res = await documentsService.upload(file, {
              title: getTitleForDoc(file.name),
              category: 'other',
            });
            uploadedDocs.push(res.document);
          } catch (err) {
            uploadFailures += 1;
            if (!firstUploadError) {
              firstUploadError = formatAiSortApiError(err).message;
            }
          }

          if (!mountedRef.current || cancelledRunIdRef.current === runId) break;
          setNotification((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  uploadedFiles: uploadedDocs.length,
                  uploadFailures,
                }
              : prev,
          );
        }

        if (!mountedRef.current || cancelledRunIdRef.current === runId) {
          return { uploadedDocs, job: null, errorMessage: 'Cancelled by user.' };
        }

        if (uploadedDocs.length === 0) {
          const message =
            firstUploadError ?? 'No files could be uploaded to your Document Vault.';
          setNotification((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  phase: 'failed',
                  currentFilename: null,
                  errorMessage: message,
                }
              : prev,
          );
          return { uploadedDocs, job: null, errorMessage: message };
        }

        // Wait briefly for any uploaded files still scanning before queueing AI Sort
        const readyIds = new Set<UUID>();
        const pendingIds: UUID[] = [];
        for (const doc of uploadedDocs) {
          if (doc.processing_status === 'ready') {
            readyIds.add(doc.id);
          } else if (
            doc.processing_status === 'pending_scan' ||
            doc.processing_status === 'scanning'
          ) {
            pendingIds.push(doc.id);
          }
        }

        if (pendingIds.length > 0) {
          setNotification((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  phase: 'scanning',
                  currentFilename: null,
                }
              : prev,
          );

          let remaining = [...pendingIds];
          for (let attempt = 0; attempt < MAX_SCAN_WAIT_ATTEMPTS && remaining.length > 0; attempt += 1) {
            await sleep(SCAN_POLL_INTERVAL_MS);
            if (!mountedRef.current || cancelledRunIdRef.current === runId) break;
            const settled = await Promise.allSettled(
              remaining.map((docId) => documentsService.get(docId)),
            );
            const stillPending: UUID[] = [];
            settled.forEach((result, i) => {
              const docId = remaining[i];
              if (result.status === 'fulfilled') {
                const refreshed = result.value;
                const docIdx = uploadedDocs.findIndex((d) => d.id === refreshed.id);
                if (docIdx !== -1) {
                  uploadedDocs[docIdx] = refreshed;
                }
                if (refreshed.processing_status === 'ready') {
                  readyIds.add(refreshed.id);
                } else if (
                  refreshed.processing_status === 'pending_scan' ||
                  refreshed.processing_status === 'scanning'
                ) {
                  stillPending.push(refreshed.id);
                }
              } else {
                stillPending.push(docId);
              }
            });
            remaining = stillPending;
          }
        }

        if (!mountedRef.current || cancelledRunIdRef.current === runId) {
          return { uploadedDocs, job: null, errorMessage: 'Cancelled by user.' };
        }

        const eligibleReadyIds = Array.from(readyIds);
        if (eligibleReadyIds.length === 0) {
          const message =
            'Files were uploaded, but security scanning has not marked any file ready yet.';
          setNotification((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  phase: 'partial_failure',
                  currentFilename: null,
                  errorMessage: message,
                }
              : prev,
          );
          bumpVersion();
          return { uploadedDocs, job: null, errorMessage: message };
        }

        try {
          const job = await aiSortService.createJob({
            document_ids: eligibleReadyIds,
            allow_reclassify: false,
          });
          if (!mountedRef.current) {
            return { uploadedDocs, job, errorMessage: null };
          }
          const { phase, settled } = mapJobStatusToPhase(job.status);

          setNotification((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  phase,
                  currentFilename: null,
                  job,
                  jobId: job.id,
                  errorMessage: firstUploadError,
                }
              : prev,
          );
          bumpVersion();
          if (!settled) {
            scheduleJobWatch(runId, job.id);
          }
          return { uploadedDocs, job, errorMessage: firstUploadError };
        } catch (err) {
          const message = formatAiSortApiError(err).message;
          if (mountedRef.current) {
            setNotification((prev) =>
              prev && prev.id === runId
                ? {
                    ...prev,
                    phase: 'failed',
                    currentFilename: null,
                    errorMessage: message,
                  }
                : prev,
            );
            bumpVersion();
          }
          return { uploadedDocs, job: null, errorMessage: message };
        }
      } finally {
        uploadLockRef.current = false;
      }
    },
    [bumpVersion, clearPollTimer, scheduleJobWatch],
  );

  const isBatchBusy = notification ? phaseIsActive(notification.phase) : false;

  const value = useMemo<AiSortNotificationContextValue>(
    () => ({
      notification,
      isBatchBusy,
      cancelling,
      batchVersion,
      dismissNotification,
      startMassUploadAndSort,
      cancelBatch,
      trackJob,
      notifyDocumentsUpdated: bumpVersion,
    }),
    [
      notification,
      isBatchBusy,
      cancelling,
      batchVersion,
      dismissNotification,
      startMassUploadAndSort,
      cancelBatch,
      trackJob,
      bumpVersion,
    ],
  );

  return (
    <AiSortNotificationContext.Provider value={value}>
      {children}
    </AiSortNotificationContext.Provider>
  );
};

export function useAiSortNotification(): AiSortNotificationContextValue | null {
  return useContext(AiSortNotificationContext);
}

export const AiSortPopdownNotification: React.FC = () => {
  const ctx = useAiSortNotification();
  const navigate = useNavigate();

  if (!ctx || !ctx.notification || ctx.notification.dismissed) {
    return null;
  }

  const { notification, cancelling, dismissNotification, cancelBatch } = ctx;
  const active = phaseIsActive(notification.phase);

  const targetUrl = notification.jobId
    ? `/workspace/documents/ai-sort?job=${encodeURIComponent(notification.jobId)}`
    : '/workspace/documents/ai-sort';

  const handleOpenAiSort = () => {
    navigate(targetUrl);
  };

  let eyebrow = 'AI SORT';
  let headline = '';
  let subtitle = '';
  let pct = 0;

  if (notification.phase === 'uploading') {
    eyebrow = 'UPLOADING DOCUMENTS';
    const done = notification.uploadedFiles + notification.uploadFailures;
    headline = `Uploading ${Math.min(done + 1, notification.totalFiles)} of ${notification.totalFiles} files…`;
    subtitle = notification.currentFilename
      ? `File: ${notification.currentFilename}`
      : 'Sending files to your Document Vault';
    pct = notification.totalFiles > 0 ? Math.round((done / notification.totalFiles) * 45) : 10;
  } else if (notification.phase === 'scanning') {
    eyebrow = 'SECURITY VALIDATION';
    headline = `Scanning ${notification.uploadedFiles} uploaded file${
      notification.uploadedFiles === 1 ? '' : 's'
    }…`;
    subtitle = 'Preparing verified documents for AI Sort';
    pct = 55;
  } else if (notification.phase === 'sorting') {
    eyebrow = 'AI SORT IN PROGRESS';
    const settled = notification.job
      ? notification.job.completed_documents + notification.job.failed_documents
      : 0;
    const total = notification.job?.total_documents ?? notification.uploadedFiles;
    headline = `Classifying ${total} document${total === 1 ? '' : 's'} with Gemini…`;
    subtitle = notification.job
      ? `${settled} of ${total} processed · Stay anywhere, click to view`
      : 'Queued in AI Sort';
    pct = total > 0 ? 60 + Math.round((settled / total) * 35) : 70;
  } else if (notification.phase === 'completed') {
    eyebrow = 'AI SORT COMPLETE';
    const total = notification.job?.total_documents ?? notification.uploadedFiles;
    headline = `${total} document${total === 1 ? '' : 's'} ready to review`;
    subtitle =
      notification.uploadFailures > 0
        ? `${notification.uploadFailures} upload skipped · Click to open AI Sort`
        : 'Click to inspect suggestions on the AI Sort page';
    pct = 100;
  } else if (notification.phase === 'partial_failure') {
    eyebrow = 'AI SORT PARTIAL';
    const ok = notification.job?.completed_documents ?? 0;
    const fail = notification.job?.failed_documents ?? 0;
    headline = `${ok} classified · ${fail} need attention`;
    subtitle = notification.errorMessage ?? 'Click to inspect details on the AI Sort page';
    pct = 100;
  } else if (notification.phase === 'cancelled') {
    eyebrow = 'AI SORT CANCELLED';
    const doneCount = notification.job?.completed_documents ?? 0;
    headline = 'AI Sort stopped';
    subtitle =
      doneCount > 0
        ? `${doneCount} classified before cancellation · Click to open AI Sort`
        : 'Cancelled by user · Click to open AI Sort';
    pct = 100;
  } else {
    eyebrow = 'AI SORT ATTENTION';
    headline = 'Batch upload or AI Sort stopped';
    subtitle = notification.errorMessage ?? 'Click to view details on the AI Sort page';
    pct = 100;
  }

  return (
    <aside
      aria-label="AI Sort upload notification"
      data-testid="ai-sort-popdown-notification"
      className="f360-popdown-reveal fixed inset-x-3 top-[64px] z-40 sm:inset-x-auto sm:right-6 sm:top-[78px] sm:w-[24rem]"
    >
      <div className="group relative overflow-hidden rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)]/95 shadow-2xl backdrop-blur-md transition-colors hover:border-[var(--border-accent)]">
        <button
          type="button"
          onClick={handleOpenAiSort}
          className="block w-full cursor-pointer p-4 pb-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
        >
          <div className="flex items-start gap-3 pr-7">
            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
                notification.phase === 'failed'
                  ? 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-text)]'
                  : notification.phase === 'partial_failure' || notification.phase === 'cancelled'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-[var(--border-accent)] bg-[var(--bg-secondary)] text-[var(--accent)]'
              }`}
            >
              {active ? (
                notification.phase === 'uploading' ? (
                  <Upload className="h-3.5 w-3.5 animate-pulse" />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )
              ) : notification.phase === 'completed' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              ) : notification.phase === 'failed' ||
                notification.phase === 'partial_failure' ||
                notification.phase === 'cancelled' ? (
                <AlertTriangle className="h-3.5 w-3.5" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
            </div>

            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                {eyebrow}
              </p>
              <p className="mt-0.5 text-sm font-medium leading-snug text-[var(--text-primary)]">
                {headline}
              </p>
              <p className="mt-1 truncate text-xs text-[var(--text-secondary)]">{subtitle}</p>
            </div>
          </div>

          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
            <div
              role="progressbar"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              className={`h-full rounded-full transition-all duration-300 ${
                notification.phase === 'failed'
                  ? 'bg-[var(--danger-text)]'
                  : 'bg-[var(--progress-fill)]'
              }`}
              style={{ width: `${Math.max(8, pct)}%` }}
            />
          </div>

          <div className="mt-2.5 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
            <span>{active ? 'Pinned until complete' : 'Finished'}</span>
            <span className="inline-flex items-center gap-1 text-[var(--text-primary)] group-hover:text-[var(--accent)]">
              Open AI Sort
              <ArrowUpRight className="h-3 w-3" />
            </span>
          </div>
        </button>

        {active && (
          <div className="flex items-center justify-end border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)]/45 px-4 py-2">
            <button
              type="button"
              disabled={cancelling}
              onClick={() => void cancelBatch()}
              className="cursor-pointer rounded-full border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--danger-text)] transition-opacity hover:opacity-85 disabled:opacity-50"
            >
              {cancelling ? 'Cancelling…' : 'Cancel AI Sort'}
            </button>
          </div>
        )}

        <button
          type="button"
          aria-label="Dismiss AI Sort notification"
          onClick={dismissNotification}
          className="absolute right-2 top-2 flex h-8 w-8 sm:h-6 sm:w-6 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </aside>
  );
};
