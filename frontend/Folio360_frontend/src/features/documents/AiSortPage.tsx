import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, AlertCircle } from 'lucide-react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/app/AuthContext';
import { ErrorState, LoadingState } from '@/design/components/EditorialStates';
import { AiSortDocumentSelector } from '@/features/documents/AiSortDocumentSelector';
import { AiSortJobProgressPanel } from '@/features/documents/AiSortJobProgressPanel';
import { AiSortMassUploadPanel } from '@/features/documents/AiSortMassUploadPanel';
import { useAiSortNotification } from '@/features/documents/AiSortNotificationContext';
import { useNotifications } from '@/features/notifications/NotificationContext';
import { AiSortResultsReview } from '@/features/documents/AiSortResultsReview';
import { DOCUMENT_CATEGORY_OPTIONS } from '@/features/documents/DocumentUploadWidget';
import {
  AI_SORT_DEFAULT_BATCH_LIMIT,
  formatAiSortApiError,
  getAiSortEligibility,
  getCanonicalDocumentTypeOption,
  resolveAiSortDestination,
} from '@/features/documents/aiSortHelpers';
import type { WorkspaceOutletContext } from '@/layouts/WorkspaceLayout';
import { aiSortService, documentsService } from '@/services/api';
import { ApiClientError } from '@/services/http';
import type {
  AiSortConfirmItemRequest,
  AiSortJobResponse,
  AiSortResultResponse,
  Document,
  DocumentCategory,
  DocumentCategoryInfo,
  DocumentUploadDestination,
  UUID,
} from '@/types/api';

const POLL_FAST_MS = 1000;
const POLL_BACKOFF_MS = 4000;
const POLL_BACKOFF_AFTER_MS = 30_000;
const QUEUE_WARNING_AFTER_MS = 30_000;
const SEARCH_DEBOUNCE_MS = 250;
const DOC_PAGE_SIZE = 100;

function getJobItemStamp(jobId: UUID, item: { updated_at: string; attempt_count: number }): string {
  return `${jobId}:${item.updated_at}:${item.attempt_count}`;
}

export const AiSortPage: React.FC = () => {
  const { refreshUser } = useAuth();
  const workspaceCtx = useOutletContext<WorkspaceOutletContext | null>();
  const aiSortNotification = useAiSortNotification();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryDocId = searchParams.get('doc');
  const queryJobId = searchParams.get('job');

  const [documents, setDocuments] = useState<Document[]>([]);
  const [knownDocsById, setKnownDocsById] = useState<Record<UUID, Document>>({});
  const [totalDocuments, setTotalDocuments] = useState(0);
  const [currentDocPage, setCurrentDocPage] = useState(1);
  const [totalDocPages, setTotalDocPages] = useState(1);
  const [loadingMoreDocs, setLoadingMoreDocs] = useState(false);
  const [loadingDocuments, setLoadingDocuments] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [categories, setCategories] = useState<DocumentCategoryInfo[]>(
    DOCUMENT_CATEGORY_OPTIONS.map((opt) => ({ key: opt.value, label: opt.label })),
  );

  const [jobs, setJobs] = useState<AiSortJobResponse[]>([]);
  const [activeJobId, setActiveJobId] = useState<UUID | null>(queryJobId);
  const [selectedIds, setSelectedIds] = useState<UUID[]>([]);
  const [allowReclassify, setAllowReclassify] = useState(false);
  const [reclassifyPrompted, setReclassifyPrompted] = useState(false);

  const [resultsByDocId, setResultsByDocId] = useState<
    Record<UUID, AiSortResultResponse | undefined>
  >({});
  const [documentTypeDrafts, setDocumentTypeDrafts] = useState<Record<UUID, string>>({});
  const [categoryDrafts, setCategoryDrafts] = useState<Record<UUID, DocumentCategory>>({});
  const [destinationDrafts, setDestinationDrafts] = useState<
    Record<UUID, DocumentUploadDestination>
  >({});
  const [selectedConfirmIds, setSelectedConfirmIds] = useState<Set<UUID>>(new Set());
  const [allowRecategorize, setAllowRecategorize] = useState(false);
  const [recategorizePrompted, setRecategorizePrompted] = useState(false);

  const { hasHost, notifySuccess, notifyError } = useNotifications();
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadError, setLoadError] = useState<ApiClientError | Error | null>(null);
  const [actionError, setActionErrorState] = useState<string | null>(null);
  const [confirmSuccessMsg, setConfirmSuccessMsgState] = useState<string | null>(null);

  const setActionError = useCallback(
    (msg: string | null) => {
      if (hasHost) {
        if (msg) notifyError(msg, 'AI Sort');
      } else {
        setActionErrorState(msg);
      }
    },
    [hasHost, notifyError],
  );

  const setConfirmSuccessMsg = useCallback(
    (msg: string | null) => {
      if (hasHost) {
        if (msg) notifySuccess(msg, 'AI Sort');
      } else {
        setConfirmSuccessMsgState(msg);
      }
    },
    [hasHost, notifySuccess],
  );

  const [submittingJob, setSubmittingJob] = useState(false);
  const [refreshingJob, setRefreshingJob] = useState(false);
  const [cancellingJob, setCancellingJob] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [loadingResults, setLoadingResults] = useState(false);
  const [pollingPaused, setPollingPaused] = useState(false);
  const [queuedOverThreshold, setQueuedOverThreshold] = useState(false);

  const hasLoadedInitialRef = useRef(false);
  const initialQueryJobIdRef = useRef<UUID | null>(queryJobId);
  const preselectedAppliedRef = useRef<string | null>(null);
  const resultsInFlightRef = useRef<Set<UUID>>(new Set());
  const fetchedResultStampRef = useRef<Record<UUID, string>>({});
  const searchSeqRef = useRef(0);
  const submittingRef = useRef(false);

  const mergeKnownDocs = useCallback((docs: Document[]) => {
    if (docs.length === 0) return;
    setKnownDocsById((prev) => {
      const next = { ...prev };
      for (const doc of docs) {
        next[doc.id] = doc;
      }
      return next;
    });
  }, []);

  const updateUrlJobParam = useCallback(
    (jobId: UUID | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (jobId) {
            next.set('job', jobId);
          } else {
            next.delete('job');
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const handleAuthFailureIfNeeded = useCallback(
    (err: unknown) => {
      const formatted = formatAiSortApiError(err);
      if (formatted.status === 401) {
        void refreshUser();
      }
      return formatted;
    },
    [refreshUser],
  );

  const fetchResultsForDocIds = useCallback(
    async (
      docIds: UUID[],
      signal?: AbortSignal,
      options?: {
        stampsByDocId?: Record<UUID, string>;
        clearDrafts?: boolean;
      },
    ) => {
      const unique = Array.from(new Set(docIds)).filter(
        (id) => !resultsInFlightRef.current.has(id),
      );
      if (unique.length === 0) return;

      unique.forEach((id) => resultsInFlightRef.current.add(id));
      setLoadingResults(true);
      try {
        const settled = await Promise.allSettled(
          unique.map((id) => aiSortService.getResult(id, signal)),
        );
        if (signal?.aborted) return;

        const nextResults: Record<UUID, AiSortResultResponse> = {};
        const unconfirmedSelect: UUID[] = [];
        const confirmedIds: UUID[] = [];
        const replacedIds: UUID[] = [];
        let firstNon404Error: string | null = null;

        for (const outcome of settled) {
          if (outcome.status === 'fulfilled') {
            const res = outcome.value;
            nextResults[res.document_id] = res;
            replacedIds.push(res.document_id);
            const stamp = options?.stampsByDocId?.[res.document_id];
            if (stamp) {
              fetchedResultStampRef.current[res.document_id] = stamp;
            }
            if (res.status === 'completed') {
              if (res.confirmed_at === null) {
                unconfirmedSelect.push(res.document_id);
              } else {
                confirmedIds.push(res.document_id);
              }
            }
          } else {
            const reason = outcome.reason;
            if (reason instanceof DOMException && reason.name === 'AbortError') {
              continue;
            }
            if (reason instanceof ApiClientError && reason.status === 404) {
              continue;
            }
            const formatted = handleAuthFailureIfNeeded(reason);
            if (!firstNon404Error) {
              firstNon404Error = formatted.message;
            }
          }
        }

        if (firstNon404Error) {
          setActionError(firstNon404Error);
        }

        if (Object.keys(nextResults).length > 0) {
          setResultsByDocId((prev) => ({ ...prev, ...nextResults }));
          if (options?.clearDrafts && replacedIds.length > 0) {
            setDocumentTypeDrafts((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const id of replacedIds) {
                if (id in next) {
                  delete next[id];
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
            setCategoryDrafts((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const id of replacedIds) {
                if (id in next) {
                  delete next[id];
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
            setDestinationDrafts((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const id of replacedIds) {
                if (id in next) {
                  delete next[id];
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
          setSelectedConfirmIds((prev) => {
            const merged = new Set(prev);
            unconfirmedSelect.forEach((id) => merged.add(id));
            confirmedIds.forEach((id) => merged.delete(id));
            return merged;
          });
        }
      } finally {
        unique.forEach((id) => resultsInFlightRef.current.delete(id));
        if (!signal?.aborted) {
          setLoadingResults(false);
        }
      }
    },
    [handleAuthFailureIfNeeded],
  );

  const loadWorkspaceData = useCallback(
    async (queryText: string, signal?: AbortSignal) => {
      setLoadingInitial(true);
      setLoadError(null);
      try {
        const [docsRes, catsRes, jobsRes] = await Promise.allSettled([
          documentsService.list(
            {
              page: 1,
              page_size: DOC_PAGE_SIZE,
              q: queryText.trim() || undefined,
            },
            { signal },
          ),
          documentsService.listCategories(),
          aiSortService.listJobs(signal),
        ]);
        if (signal?.aborted) return;

        if (docsRes.status === 'rejected') {
          throw docsRes.reason;
        }

        const docList = docsRes.value.items;
        setDocuments(docList);
        mergeKnownDocs(docList);
        setTotalDocuments(docsRes.value.total);
        setCurrentDocPage(docsRes.value.page);
        setTotalDocPages(Math.max(1, docsRes.value.total_pages));

        if (catsRes.status === 'fulfilled' && catsRes.value.items.length > 0) {
          setCategories(catsRes.value.items);
        }

        if (jobsRes.status === 'fulfilled') {
          const fetchedJobs = jobsRes.value;
          setJobs(fetchedJobs);
          const inProgress = fetchedJobs.find(
            (j) => j.status === 'pending' || j.status === 'processing',
          );
          const requestedJob = initialQueryJobIdRef.current
            ? fetchedJobs.find((j) => j.id === initialQueryJobIdRef.current) ?? null
            : null;
          const resolved = requestedJob ?? inProgress ?? fetchedJobs[0] ?? null;
          if (resolved) {
            setActiveJobId(resolved.id);
          }
        } else if (jobsRes.status === 'rejected') {
          const reason = jobsRes.reason;
          if (!(reason instanceof DOMException && reason.name === 'AbortError')) {
            const formatted = handleAuthFailureIfNeeded(reason);
            setActionError(formatted.message);
          }
        }
        hasLoadedInitialRef.current = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        handleAuthFailureIfNeeded(err);
        setLoadError(err as ApiClientError | Error);
      } finally {
        if (!signal?.aborted) {
          setLoadingInitial(false);
        }
      }
    },
    [handleAuthFailureIfNeeded, mergeKnownDocs],
  );

  // Debounce search input without re-fetching jobs/categories or unmounting the selector
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, SEARCH_DEBOUNCE_MS);
  return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // Initial load on mount
  useEffect(() => {
    const controller = new AbortController();
    void loadWorkspaceData('', controller.signal);
  return () => controller.abort();
  }, [loadWorkspaceData]);

  // Server-backed debounced document search isolated from initial mount / job state
  useEffect(() => {
    if (!hasLoadedInitialRef.current) return;
    const seq = ++searchSeqRef.current;
    const controller = new AbortController();
    setLoadingDocuments(true);

    void documentsService
      .list(
        {
          page: 1,
          page_size: DOC_PAGE_SIZE,
          q: debouncedSearchQuery.trim() || undefined,
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted || seq !== searchSeqRef.current) return;
        setDocuments(res.items);
        mergeKnownDocs(res.items);
        setTotalDocuments(res.total);
        setCurrentDocPage(res.page);
        setTotalDocPages(Math.max(1, res.total_pages));
      })
      .catch((err) => {
        if (
          controller.signal.aborted ||
          seq !== searchSeqRef.current ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setActionError(handleAuthFailureIfNeeded(err).message);
      })
      .finally(() => {
        if (!controller.signal.aborted && seq === searchSeqRef.current) {
          setLoadingDocuments(false);
        }
      });

  return () => controller.abort();
  }, [debouncedSearchQuery, handleAuthFailureIfNeeded, mergeKnownDocs]);

  // Apply optional ?doc= preselection (without auto-starting processing) and load existing result if any
  useEffect(() => {
    if (!queryDocId || loadingInitial || preselectedAppliedRef.current === queryDocId) {
      return;
    }
    preselectedAppliedRef.current = queryDocId;

    const target = documents.find((d) => d.id === queryDocId);
    const activeIds = new Set<UUID>();
    for (const job of jobs) {
      if (job.status === 'pending' || job.status === 'processing') {
        for (const item of job.items) {
          if (item.status === 'pending' || item.status === 'processing' || item.status === 'retrying') {
            activeIds.add(item.document_id);
          }
        }
      }
    }

    if (target && getAiSortEligibility(target).eligible && !activeIds.has(target.id)) {
      setSelectedIds((prev) => (prev.includes(target.id) ? prev : [...prev, target.id]));
    }
    void fetchResultsForDocIds([queryDocId]);
  }, [queryDocId, loadingInitial, documents, jobs, fetchResultsForDocIds]);

  const activeJob = useMemo(
    () => jobs.find((j) => j.id === activeJobId) ?? jobs[0] ?? null,
    [jobs, activeJobId],
  );

  const activeJobDocIds = useMemo(() => {
    const set = new Set<UUID>();
    for (const j of jobs) {
      if (j.status === 'pending' || j.status === 'processing') {
        for (const item of j.items) {
          if (
            item.status === 'pending' ||
            item.status === 'processing' ||
            item.status === 'retrying'
          ) {
            set.add(item.document_id);
          }
        }
      }
    }
    return set;
  }, [jobs]);

  useEffect(() => {
    setSelectedIds((prev) => {
      const next = prev.filter((id) => {
        if (activeJobDocIds.has(id)) return false;
        if (!allowReclassify && resultsByDocId[id]?.confirmed_at) return false;
        const known = knownDocsById[id];
        if (known && !getAiSortEligibility(known).eligible) return false;
        return true;
      });
      return next.length === prev.length ? prev : next;
    });
  }, [allowReclassify, activeJobDocIds, knownDocsById, resultsByDocId]);

  const documentsById = knownDocsById;

  // Fetch AI Sort results whenever an item on the active job completes or has a newer completion stamp
  useEffect(() => {
    if (!activeJob) return;
    const completedDocIds: UUID[] = [];
    const stampsByDocId: Record<UUID, string> = {};
    for (const item of activeJob.items) {
      if (item.status !== 'completed') continue;
      const stamp = getJobItemStamp(activeJob.id, item);
      if (
        resultsByDocId[item.document_id] === undefined ||
        fetchedResultStampRef.current[item.document_id] !== stamp
      ) {
        completedDocIds.push(item.document_id);
        stampsByDocId[item.document_id] = stamp;
      }
    }
    if (completedDocIds.length === 0) return;

    const controller = new AbortController();
    void fetchResultsForDocIds(completedDocIds, controller.signal, {
      stampsByDocId,
      clearDrafts: true,
    });
  return () => controller.abort();
  }, [activeJob, resultsByDocId, fetchResultsForDocIds]);

  const mergeUpdatedJob = useCallback((updated: AiSortJobResponse) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === updated.id);
      if (idx === -1) {
        return [updated, ...prev];
      }
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  }, []);

  // Sync activeJobId when navigated here via right-hand notification (?job=<id>)
  useEffect(() => {
    if (queryJobId && queryJobId !== activeJobId && jobs.some((j) => j.id === queryJobId)) {
      setActiveJobId(queryJobId);
      setPollingPaused(false);
    }
  }, [queryJobId, activeJobId, jobs]);

  // Refresh documents & jobs when a mass-upload batch finishes uploading/creating a job
  const notifBatchVersion = aiSortNotification?.batchVersion ?? 0;
  const notifJob = aiSortNotification?.notification?.job ?? null;
  const prevBatchVersionRef = useRef(notifBatchVersion);
  useEffect(() => {
    if (notifBatchVersion === 0 || notifBatchVersion === prevBatchVersionRef.current) return;
    prevBatchVersionRef.current = notifBatchVersion;

    const activeQuery = debouncedSearchQuery.trim() || undefined;
    void Promise.allSettled([
      documentsService.list({ page: 1, page_size: DOC_PAGE_SIZE, q: activeQuery }),
      aiSortService.listJobs(),
    ]).then(([docsRes, jobsRes]) => {
      if (docsRes.status === 'fulfilled') {
        setDocuments(docsRes.value.items);
        mergeKnownDocs(docsRes.value.items);
        setTotalDocuments(docsRes.value.total);
        setCurrentDocPage(docsRes.value.page);
        setTotalDocPages(Math.max(1, docsRes.value.total_pages));
      }
      if (jobsRes.status === 'fulfilled') {
        const fetched = jobsRes.value;
        if (notifJob && !fetched.some((j) => j.id === notifJob.id)) {
          setJobs([notifJob, ...fetched]);
        } else {
          setJobs(fetched);
        }
      }
    });

    if (notifJob) {
      mergeUpdatedJob(notifJob);
      setActiveJobId(notifJob.id);
      updateUrlJobParam(notifJob.id);
      setPollingPaused(false);
    }
  }, [notifBatchVersion, notifJob, debouncedSearchQuery, mergeKnownDocs, mergeUpdatedJob, updateUrlJobParam]);

  // Chained timeout polling while active job is pending/processing (no overlapping intervals)
  const watchedJobId = activeJob?.id ?? null;
  const watchedJobStatus = activeJob?.status ?? null;
  const isJobActive = watchedJobStatus === 'pending' || watchedJobStatus === 'processing';
  const watchedCreatedAt = activeJob?.created_at ?? null;

  useEffect(() => {
    if (!watchedJobId || !isJobActive || pollingPaused) {
      setQueuedOverThreshold(false);
      return;
    }

    let disposed = false;
    let timerId: number | null = null;
    let inFlightController: AbortController | null = null;
    let consecutiveTransientErrors = 0;
    const startedPollingAt = Date.now();

    const updateQueueDurationFlag = (job: AiSortJobResponse) => {
      const createdMs = Date.parse(job.created_at);
      if (Number.isFinite(createdMs) && job.status === 'pending') {
        setQueuedOverThreshold(Date.now() - createdMs >= QUEUE_WARNING_AFTER_MS);
      } else {
        setQueuedOverThreshold(false);
      }
    };

    if (watchedCreatedAt && watchedJobStatus === 'pending') {
      const createdMs = Date.parse(watchedCreatedAt);
      if (Number.isFinite(createdMs)) {
        setQueuedOverThreshold(Date.now() - createdMs >= QUEUE_WARNING_AFTER_MS);
      }
    }

    const scheduleNext = () => {
      if (disposed) return;
      const delay =
        Date.now() - startedPollingAt >= POLL_BACKOFF_AFTER_MS ? POLL_BACKOFF_MS : POLL_FAST_MS;
      timerId = window.setTimeout(() => {
        void pollOnce();
      }, delay);
    };

    const pollOnce = async () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleNext();
        return;
      }

      inFlightController?.abort();
      const controller = new AbortController();
      inFlightController = controller;

      try {
        const updated = await aiSortService.getJob(watchedJobId, controller.signal);
        if (disposed || controller.signal.aborted) return;

        consecutiveTransientErrors = 0;
        mergeUpdatedJob(updated);
        updateQueueDurationFlag(updated);

        if (updated.status === 'pending' || updated.status === 'processing') {
          scheduleNext();
        }
      } catch (err) {
        if (disposed || (err instanceof DOMException && err.name === 'AbortError')) return;
        const formatted = handleAuthFailureIfNeeded(err);
        if (formatted.authFailure || formatted.code === 'AI_SORT_JOB_NOT_FOUND') {
          setPollingPaused(true);
          setActionError(formatted.message);
          return;
        }
        consecutiveTransientErrors += 1;
        if (consecutiveTransientErrors >= 3) {
          setPollingPaused(true);
          setActionError(formatted.message);
          return;
        }
        scheduleNext();
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !disposed) {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
        void pollOnce();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    scheduleNext();

  return () => {
      disposed = true;
      if (timerId !== null) window.clearTimeout(timerId);
      inFlightController?.abort();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [
    watchedJobId,
    watchedJobStatus,
    watchedCreatedAt,
    isJobActive,
    pollingPaused,
    mergeUpdatedJob,
    handleAuthFailureIfNeeded,
  ]);

  const handleLoadMoreDocuments = async () => {
    if (loadingMoreDocs || currentDocPage >= totalDocPages) return;
    setLoadingMoreDocs(true);
    setActionError(null);
    try {
      const nextPage = currentDocPage + 1;
      const res = await documentsService.list({
        page: nextPage,
        page_size: DOC_PAGE_SIZE,
        q: debouncedSearchQuery.trim() || undefined,
      });
      mergeKnownDocs(res.items);
      setDocuments((prev) => {
        const seen = new Set(prev.map((d) => d.id));
        return [...prev, ...res.items.filter((d) => !seen.has(d.id))];
      });
      setCurrentDocPage(res.page);
      setTotalDocuments(res.total);
      setTotalDocPages(Math.max(1, res.total_pages));
    } catch (err) {
      setActionError(handleAuthFailureIfNeeded(err).message);
    } finally {
      setLoadingMoreDocs(false);
    }
  };

  const handleToggleSelect = (docId: UUID) => {
    setActionError(null);
    setReclassifyPrompted(false);
    setSelectedIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
    );
  };

  const handleSelectAllEligible = () => {
    setActionError(null);
    setReclassifyPrompted(false);
    const eligible = documents
      .filter((doc) => {
        if (!getAiSortEligibility(doc).eligible || activeJobDocIds.has(doc.id)) return false;
        const confirmed = Boolean(resultsByDocId[doc.id]?.confirmed_at);
        return allowReclassify || !confirmed;
      })
      .map((doc) => doc.id);
    setSelectedIds((prev) => {
      const next = [...prev];
      for (const id of eligible) {
        if (next.length >= AI_SORT_DEFAULT_BATCH_LIMIT) break;
        if (!next.includes(id)) next.push(id);
      }
      return next;
    });
  };

  const handleRunAiSort = async () => {
    if (selectedIds.length === 0 || submittingJob || submittingRef.current) return;
    submittingRef.current = true;
    setSubmittingJob(true);
    setActionError(null);
    setConfirmSuccessMsg(null);
    setReclassifyPrompted(false);
    setPollingPaused(false);
    try {
      const created = await aiSortService.createJob({
        document_ids: selectedIds,
        allow_reclassify: allowReclassify,
      });
      const jobDocIds = new Set(created.items.map((item) => item.document_id));
      for (const docId of jobDocIds) {
        delete fetchedResultStampRef.current[docId];
      }
      setResultsByDocId((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const docId of jobDocIds) {
          if (docId in next) {
            delete next[docId];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setDocumentTypeDrafts((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const docId of jobDocIds) {
          if (docId in next) {
            delete next[docId];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setCategoryDrafts((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const docId of jobDocIds) {
          if (docId in next) {
            delete next[docId];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setDestinationDrafts((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const docId of jobDocIds) {
          if (docId in next) {
            delete next[docId];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setSelectedConfirmIds((prev) => {
        const next = new Set(prev);
        jobDocIds.forEach((docId) => next.delete(docId));
        return next;
      });
      mergeUpdatedJob(created);
      setActiveJobId(created.id);
      updateUrlJobParam(created.id);
      aiSortNotification?.trackJob(created);
      setSelectedIds([]);
      setReclassifyPrompted(false);
    } catch (err) {
      const formatted = handleAuthFailureIfNeeded(err);
      setActionError(formatted.message);
      if (formatted.requiresReclassify) {
        setReclassifyPrompted(true);
      } else if (formatted.overlappingJob) {
        try {
          const freshJobs = await aiSortService.listJobs();
          setJobs(freshJobs);
          const running = freshJobs.find(
            (j) => j.status === 'pending' || j.status === 'processing',
          );
          if (running) {
            setActiveJobId(running.id);
            updateUrlJobParam(running.id);
          }
        } catch {
          // Keep original overlap banner
        }
      }
    } finally {
      submittingRef.current = false;
      setSubmittingJob(false);
    }
  };

  const handleManualRefreshJob = async () => {
    if (!activeJob || refreshingJob) return;
    setRefreshingJob(true);
    setActionError(null);
    try {
      const updated = await aiSortService.getJob(activeJob.id);
      mergeUpdatedJob(updated);
      setPollingPaused(false);
      const completedIds: UUID[] = [];
      const stampsByDocId: Record<UUID, string> = {};
      for (const item of updated.items) {
        if (item.status === 'completed') {
          completedIds.push(item.document_id);
          stampsByDocId[item.document_id] = getJobItemStamp(updated.id, item);
        }
      }
      if (completedIds.length > 0) {
        void fetchResultsForDocIds(completedIds, undefined, {
          stampsByDocId,
          clearDrafts: true,
        });
      }
    } catch (err) {
      setActionError(handleAuthFailureIfNeeded(err).message);
    } finally {
      setRefreshingJob(false);
    }
  };

  const runConfirmations = async (items: AiSortConfirmItemRequest[]) => {
    if (items.length === 0 || confirming) return;
    setConfirming(true);
    setActionError(null);
    setConfirmSuccessMsg(null);
    setRecategorizePrompted(false);
    try {
      const updatedResults = await aiSortService.confirm({
        confirmations: items,
        allow_recategorize: allowRecategorize,
      });

      const updatedByDoc: Record<UUID, AiSortResultResponse> = {};
      for (const res of updatedResults) {
        updatedByDoc[res.document_id] = res;
      }
      setResultsByDocId((prev) => ({ ...prev, ...updatedByDoc }));
      setSelectedConfirmIds((prev) => {
        const next = new Set(prev);
        for (const res of updatedResults) {
          next.delete(res.document_id);
        }
        return next;
      });
      setDocuments((prev) =>
        prev.map((doc) => {
          const res = updatedByDoc[doc.id];
          if (!res) return doc;
          return {
            ...doc,
            category: res.confirmed_category ?? doc.category,
            upload_destination: res.confirmed_destination ?? doc.upload_destination,
          };
        }),
      );
      setKnownDocsById((prev) => {
        const next = { ...prev };
        for (const res of updatedResults) {
          const existing = next[res.document_id];
          if (existing) {
            next[res.document_id] = {
              ...existing,
              category: res.confirmed_category ?? existing.category,
              upload_destination: res.confirmed_destination ?? existing.upload_destination,
            };
          }
        }
        return next;
      });
      setConfirmSuccessMsg(
        `Confirmed category for ${updatedResults.length} document${
          updatedResults.length === 1 ? '' : 's'
        } in your Document Vault.`,
      );
      setRecategorizePrompted(false);
      aiSortNotification?.notifyDocumentsUpdated();

      // Re-sync loaded Vault document pages without dropping page 2+ items, plus dashboard metrics
      const loadedPageCount = Math.max(1, currentDocPage);
      const activeQuery = debouncedSearchQuery.trim() || undefined;
      void Promise.all(
        Array.from({ length: loadedPageCount }, (_, idx) =>
          documentsService.list({
            page: idx + 1,
            page_size: DOC_PAGE_SIZE,
            q: activeQuery,
          }),
        ),
      )
        .then((pageResponses) => {
          const merged: Document[] = [];
          const seen = new Set<UUID>();
          let latestTotal = 0;
          let latestTotalPages = 1;
          for (const pageRes of pageResponses) {
            latestTotal = pageRes.total;
            latestTotalPages = Math.max(1, pageRes.total_pages);
            for (const doc of pageRes.items) {
              if (!seen.has(doc.id)) {
                seen.add(doc.id);
                merged.push(doc);
              }
            }
          }
          setDocuments(merged);
          mergeKnownDocs(merged);
          setTotalDocuments(latestTotal);
          setTotalDocPages(latestTotalPages);
          setCurrentDocPage(Math.min(loadedPageCount, latestTotalPages));
        })
        .catch(() => {
          // Non-fatal; optimistic category update already applied
        });
      workspaceCtx?.refetchDashboard();
    } catch (err) {
      const formatted = handleAuthFailureIfNeeded(err);
      setActionError(formatted.message);
      if (formatted.requiresRecategorize) {
        setRecategorizePrompted(true);
      }
    } finally {
      setConfirming(false);
    }
  };

  const reviewResults = useMemo(() => {
    const orderedIds: UUID[] = [];
    if (activeJob) {
      for (const item of activeJob.items) {
        if (item.status === 'completed') orderedIds.push(item.document_id);
      }
    }
    if (queryDocId && resultsByDocId[queryDocId] && !orderedIds.includes(queryDocId)) {
      orderedIds.unshift(queryDocId);
    }
    return orderedIds
      .map((id) => resultsByDocId[id])
      .filter((r): r is AiSortResultResponse => Boolean(r));
  }, [activeJob, queryDocId, resultsByDocId]);

  const handleChangeDocumentTypeDraft = (docId: UUID, newDocumentType: string) => {
    setDocumentTypeDrafts((prev) => ({ ...prev, [docId]: newDocumentType }));
    const canonicalOpt = getCanonicalDocumentTypeOption(newDocumentType);
    if (canonicalOpt) {
      setCategoryDrafts((prev) => ({ ...prev, [docId]: canonicalOpt.defaultCategory }));
      setDestinationDrafts((prev) => ({ ...prev, [docId]: canonicalOpt.defaultDestination }));
    }
  };

  const handleConfirmSelected = () => {
    const confirmations: AiSortConfirmItemRequest[] = [];
    for (const res of reviewResults) {
      if (!selectedConfirmIds.has(res.document_id) || res.status !== 'completed') continue;
      const doc = documentsById[res.document_id];
      const category =
        categoryDrafts[res.document_id] ??
        res.suggested_category ??
        res.confirmed_category ??
        doc?.category ??
        'other';
      const upload_destination =
        destinationDrafts[res.document_id] ??
        res.suggested_destination ??
        res.confirmed_destination ??
        resolveAiSortDestination(res, doc?.upload_destination);
      const item: AiSortConfirmItemRequest = {
        document_id: res.document_id,
        category,
        upload_destination,
      };
      if (documentTypeDrafts[res.document_id]) {
        item.document_type = documentTypeDrafts[res.document_id];
      }
      confirmations.push(item);
    }
    void runConfirmations(confirmations);
  };

  const handleConfirmSingle = (docId: UUID) => {
    const res = resultsByDocId[docId];
    if (!res || res.status !== 'completed') return;
    const doc = documentsById[docId];
    const category =
      categoryDrafts[docId] ??
      res.suggested_category ??
      res.confirmed_category ??
      doc?.category ??
      'other';
    const upload_destination =
      destinationDrafts[docId] ??
      res.suggested_destination ??
      res.confirmed_destination ??
      resolveAiSortDestination(res, doc?.upload_destination);
    const item: AiSortConfirmItemRequest = {
      document_id: docId,
      category,
      upload_destination,
    };
    if (documentTypeDrafts[docId]) {
      item.document_type = documentTypeDrafts[docId];
    }
    void runConfirmations([item]);
  };

  if (loadingInitial && documents.length === 0) {
  return (
      <div className="mx-auto max-w-4xl px-4 py-8 pb-12 sm:px-6">
        <LoadingState label="Loading AI Sort workspace…" />
      </div>
    );
  }

  if (loadError) {
  return (
      <div className="mx-auto max-w-4xl px-4 py-8 pb-12 sm:px-6">
        <ErrorState error={loadError} onRetry={() => void loadWorkspaceData(searchQuery)} />
      </div>
    );
  }

  const handleStartMassUpload = (files: File[]) => {
    if (files.length === 0) return;
    setActionError(null);
    setConfirmSuccessMsg(null);
    if (aiSortNotification) {
      void aiSortNotification.startMassUploadAndSort(files).then((res) => {
        if (res.errorMessage && !res.job) {
          setActionError(res.errorMessage);
        }
      });
      return;
    }

    // Standalone fallback if rendered outside WorkspaceLayout
    void (async () => {
      setSubmittingJob(true);
      try {
        const uploadedIds: UUID[] = [];
        for (const file of files) {
          const uploaded = await documentsService.upload(file, {
            title: file.name.replace(/\.[^.]+$/, '') || file.name,
            category: 'other',
          });
          if (uploaded.document.processing_status === 'ready') {
            uploadedIds.push(uploaded.document.id);
          }
        }
        if (uploadedIds.length > 0) {
          const created = await aiSortService.createJob({
            document_ids: uploadedIds,
            allow_reclassify: false,
          });
          mergeUpdatedJob(created);
          setActiveJobId(created.id);
          updateUrlJobParam(created.id);
          workspaceCtx?.refetchDashboard();
        }
      } catch (err) {
        setActionError(handleAuthFailureIfNeeded(err).message);
      } finally {
        setSubmittingJob(false);
      }
    })();
  };

  const handleCancelActiveJob = async () => {
    const targetJob = activeJob ?? jobs[0] ?? aiSortNotification?.notification?.job ?? null;
    if (!targetJob || cancellingJob) return;
    setCancellingJob(true);
    setActionError(null);
    try {
      const updated = aiSortNotification
        ? await aiSortNotification.cancelBatch(targetJob.id)
        : await aiSortService.cancelJob(targetJob.id);
      if (updated) {
        mergeUpdatedJob(updated);
      }
      setPollingPaused(false);
    } catch (err) {
      setActionError(handleAuthFailureIfNeeded(err).message);
    } finally {
      setCancellingJob(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 pb-12 sm:px-6">
      <header className="border-b border-[var(--border-subtle)] pb-4">
        <Link
          to="/workspace/documents"
          className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Document Vault
        </Link>
        <h1 className="mt-1.5 font-serif text-3xl text-[var(--text-primary)]">
          AI Sort
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
          Upload new files or pick existing Vault documents to auto-categorize and review.
        </p>
      </header>

      {!hasHost && actionError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-xs text-[var(--danger-text)]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        <div className="order-2 lg:order-1 lg:col-span-7">
          <AiSortDocumentSelector
            documents={documents}
            totalDocuments={totalDocuments}
            hasMoreDocuments={currentDocPage < totalDocPages}
            loadingMoreDocuments={loadingMoreDocs}
            loadingDocuments={loadingDocuments}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            onLoadMoreDocuments={() => void handleLoadMoreDocuments()}
            selectedIds={selectedIds}
            onToggleSelect={handleToggleSelect}
            onSelectAllEligible={handleSelectAllEligible}
            onClearSelection={() => setSelectedIds([])}
            activeJobDocIds={activeJobDocIds}
            resultsByDocId={resultsByDocId}
            allowReclassify={allowReclassify}
            onAllowReclassifyChange={(checked) => {
              setAllowReclassify(checked);
              setReclassifyPrompted(false);
            }}
            reclassifyPrompted={reclassifyPrompted}
            submittingJob={submittingJob}
            onRunAiSort={() => void handleRunAiSort()}
          />
        </div>

        <div className="order-1 space-y-5 lg:order-2 lg:col-span-5 lg:sticky lg:top-20">
          <AiSortMassUploadPanel
            busy={Boolean(aiSortNotification?.isBatchBusy) || submittingJob}
            cancelling={Boolean(aiSortNotification?.cancelling)}
            onStartBatchUpload={handleStartMassUpload}
            onCancelBatch={
              aiSortNotification
                ? () => {
                    void aiSortNotification.cancelBatch();
                  }
                : undefined
            }
          />

          <AiSortJobProgressPanel
            jobs={jobs}
            activeJob={activeJob}
            documentsById={documentsById}
            resultsByDocId={resultsByDocId}
            pollingPaused={pollingPaused}
            queuedOverThreshold={queuedOverThreshold}
            refreshing={refreshingJob}
            cancelling={cancellingJob || Boolean(aiSortNotification?.cancelling)}
            onSelectJob={(jobId) => {
              setActiveJobId(jobId);
              setPollingPaused(false);
              updateUrlJobParam(jobId);
            }}
            onRefreshJob={() => void handleManualRefreshJob()}
            onCancelJob={() => void handleCancelActiveJob()}
            onResumePolling={() => {
              setActionError(null);
              setPollingPaused(false);
            }}
            onRequeueDocumentIds={(docIds) => {
              setSelectedIds(docIds.filter((id) => !activeJobDocIds.has(id)));
              setActionError(null);
            }}
          />
        </div>
      </div>

      <AiSortResultsReview
        results={reviewResults}
        documentsById={documentsById}
        categories={categories}
        documentTypeDrafts={documentTypeDrafts}
        onDocumentTypeDraftChange={handleChangeDocumentTypeDraft}
        categoryDrafts={categoryDrafts}
        onCategoryDraftChange={(docId, category) =>
          setCategoryDrafts((prev) => ({ ...prev, [docId]: category }))
        }
        destinationDrafts={destinationDrafts}
        onDestinationDraftChange={(docId, destination) =>
          setDestinationDrafts((prev) => ({ ...prev, [docId]: destination }))
        }
        selectedConfirmIds={selectedConfirmIds}
        onToggleConfirmSelect={(docId) =>
          setSelectedConfirmIds((prev) => {
            const next = new Set(prev);
            if (next.has(docId)) {
              next.delete(docId);
            } else {
              next.add(docId);
            }
            return next;
          })
        }
        allowRecategorize={allowRecategorize}
        onAllowRecategorizeChange={(checked) => {
          setAllowRecategorize(checked);
          setRecategorizePrompted(false);
        }}
        recategorizePrompted={recategorizePrompted}
        confirming={confirming}
        confirmSuccessMsg={confirmSuccessMsg}
        loadingResults={loadingResults}
        onConfirmSelected={handleConfirmSelected}
        onConfirmSingle={handleConfirmSingle}
      />
    </div>
  );
};
