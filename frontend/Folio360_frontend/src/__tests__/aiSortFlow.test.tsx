import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/app/AuthContext';
import { ProtectedRoute } from '@/app/ProtectedRoute';
import { ThemeProvider } from '@/design/theme';
import { AiSortPage } from '@/features/documents/AiSortPage';
import { DocumentDetailsModal } from '@/features/documents/DocumentDetailsModal';
import { DocumentVaultPage } from '@/features/documents/DocumentVaultPage';
import { OverviewPage } from '@/features/overview/OverviewPage';
import { WorkspaceLayout } from '@/layouts/WorkspaceLayout';
import { aiSortService, documentsService } from '@/services/api';
import { ApiClientError, tokenStore } from '@/services/http';
import type {
  AiSortJobItemResponse,
  AiSortJobResponse,
  AiSortResultResponse,
  CurrentUser,
  Document,
  DocumentCategoryInfo,
  Paginated,
} from '@/types/api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeDoc(overrides: Partial<Document> & { id: string; title: string }): Document {
  return {
    original_filename: `${overrides.id}.pdf`,
    category: 'other',
    mime_type: 'application/pdf',
    size_bytes: 2 * 1024 * 1024,
    page_count: 1,
    sha256: `sha-${overrides.id}`,
    notes: null,
    processing_status: 'ready',
    failure_reason: null,
    show_in_education: false,
    attached_to: [],
    uploaded_at: '2026-12-07T09:00:00Z',
    updated_at: '2026-12-07T09:00:00Z',
    ...overrides,
  };
}

function makeJobItem(
  overrides: Partial<AiSortJobItemResponse> & { id: string; document_id: string },
): AiSortJobItemResponse {
  return {
    job_id: 'job-1',
    status: 'pending',
    attempt_count: 0,
    last_error: null,
    created_at: '2026-12-07T10:00:00Z',
    updated_at: '2026-12-07T10:00:00Z',
    ...overrides,
  };
}

function makeResult(
  overrides: Partial<AiSortResultResponse> & { document_id: string },
): AiSortResultResponse {
  return {
    id: `res-${overrides.document_id}`,
    status: 'completed',
    document_type: 'academic',
    subcategory: 'marksheet',
    suggested_category: 'marksheet',
    confirmed_category: null,
    confirmed_at: null,
    pages_inspected: 1,
    needs_review: false,
    is_verified: false,
    provider_name: 'gemini',
    model_name: 'gemini-2.5-flash',
    summary: 'Classified summary',
    extracted_data: {},
    confidence: 0.9,
    uncertain_fields: [],
    failure_reason: null,
    created_at: '2026-12-07T10:00:00Z',
    updated_at: '2026-12-07T10:01:00Z',
    completed_at: '2026-12-07T10:01:00Z',
    ...overrides,
  };
}

const TEST_USER: CurrentUser = {
  id: 'user-1',
  email: 'student@example.edu',
  email_verified: true,
  full_name: 'Maya Student',
  slug: 'maya-student',
  avatar_url: null,
  has_password: true,
  linked_providers: [],
  profile_completed: true,
  created_at: '2026-01-01T00:00:00Z',
};

const CATEGORIES: { items: DocumentCategoryInfo[] } = {
  items: [
    { key: 'marksheet', label: 'Academic Marksheet' },
    { key: 'certificate', label: 'Certificate' },
    { key: 'resume', label: 'Resume Source' },
    { key: 'project_report', label: 'Project Document' },
    { key: 'identity', label: 'Identity' },
    { key: 'other', label: 'Other' },
  ],
};

function renderAiSortWithAuth(
  initialEntries: string[],
  refetchDashboard = vi.fn(),
) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthProvider>
        <Routes>
          <Route
            element={
              <Outlet
                context={{
                  dashboard: null,
                  dashboardLoading: false,
                  dashboardError: null,
                  refetchDashboard,
                }}
              />
            }
          >
            <Route path="/workspace/documents/ai-sort" element={<AiSortPage />} />
            <Route path="/workspace/documents" element={<div>Vault Page Marker</div>} />
          </Route>
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('Phase 6 AI Sort End-to-End Frontend Flows', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    tokenStore.setAccessToken('jwt-active');
    URL.createObjectURL = vi.fn(() => 'blob:mock-doc-thumb');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    tokenStore.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('supports server pagination (Load more), search, backend eligibility without 10 MB cap, and ?doc preselection without auto-start', async () => {
    const docLargeReady = makeDoc({
      id: 'doc-large',
      title: 'Oversized Portfolio PDF',
      original_filename: 'portfolio.pdf',
      mime_type: 'application/pdf',
      size_bytes: 16 * 1024 * 1024,
      processing_status: 'ready',
    });
    const docPending = makeDoc({
      id: 'doc-pending',
      title: 'Scanning Transcript',
      processing_status: 'pending_scan',
    });
    const docUnsupported = makeDoc({
      id: 'doc-txt',
      title: 'Plain Notes',
      mime_type: 'text/plain' as unknown as Document['mime_type'],
      processing_status: 'ready',
    });
    const docPage2 = makeDoc({
      id: 'doc-p2',
      title: 'AWS Cloud Certificate',
      mime_type: 'image/png',
      processing_status: 'ready',
    });

    const listSpy = vi
      .spyOn(documentsService, 'list')
      .mockImplementation(async (params): Promise<Paginated<Document>> => {
        if (params?.q === 'AWS') {
          return {
            items: [docPage2],
            total: 1,
            page: 1,
            page_size: 100,
            total_pages: 1,
          };
        }
        if ((params?.page ?? 1) === 2) {
          return {
            items: [docPage2],
            total: 4,
            page: 2,
            page_size: 100,
            total_pages: 2,
          };
        }
        return {
          items: [docLargeReady, docPending, docUnsupported],
          total: 4,
          page: 1,
          page_size: 100,
          total_pages: 2,
        };
      });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([]);
    vi.spyOn(aiSortService, 'getResult').mockRejectedValue(
      new ApiClientError(404, 'AI_SORT_RESULT_NOT_FOUND', 'No AI Sort result yet'),
    );
    const createJobSpy = vi.spyOn(aiSortService, 'createJob');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    renderAiSortWithAuth(['/workspace/documents/ai-sort?doc=doc-large']);

    await waitFor(() => {
      expect(screen.getByText('Oversized Portfolio PDF')).toBeInTheDocument();
    });

    // ?doc= preselected the >10 MB ready PDF without auto-starting a job
    await waitFor(() => {
      const largeCheckbox = screen.getByRole('checkbox', {
        name: 'Select Oversized Portfolio PDF for AI Sort',
      }) as HTMLInputElement;
      expect(largeCheckbox.checked).toBe(true);
      expect(largeCheckbox.disabled).toBe(false);
    });
    expect(screen.getByTestId('ai-sort-selection-count')).toHaveTextContent('1 / 20 selected');
    expect(createJobSpy).not.toHaveBeenCalled();

    // Pending & unsupported MIME files are disabled with backend-derived reasons
    expect(
      screen.getByRole('checkbox', { name: 'Select Scanning Transcript for AI Sort' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: 'Select Plain Notes for AI Sort' }),
    ).toBeDisabled();
    expect(screen.getByText(/Security scan must complete/i)).toBeInTheDocument();
    expect(screen.getByText(/Only PDF, JPEG, and PNG documents are supported/i)).toBeInTheDocument();

    // Load more loads page 2 cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Load more documents' }));
    await waitFor(() => {
      expect(screen.getByText('AWS Cloud Certificate')).toBeInTheDocument();
    });
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2 }),
    );

    // Search filters via backend query param `q` (debounced ~250ms, passing AbortSignal)
    fireEvent.change(screen.getByLabelText('Search Vault documents for AI Sort'), {
      target: { value: 'AWS' },
    });
    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'AWS', page: 1 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  it('queues batch AI Sort, restores active job on navigation, polls sequentially without overlaps, and syncs explicit confirm + Vault/dashboard', async () => {
    const doc1 = makeDoc({
      id: 'doc-1',
      title: 'Semester 6 Transcript',
      original_filename: 'sem6.pdf',
      category: 'other',
    });
    const doc2 = makeDoc({
      id: 'doc-2',
      title: 'Hackathon Winner Cert',
      original_filename: 'winner.png',
      mime_type: 'image/png',
      category: 'other',
    });

    const pendingJob: AiSortJobResponse = {
      id: 'job-batch-1',
      user_id: 'user-1',
      status: 'pending',
      total_documents: 2,
      completed_documents: 0,
      failed_documents: 0,
      allow_reclassify: false,
      started_at: null,
      completed_at: null,
      error_message: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      items: [
        makeJobItem({ id: 'ji-1', job_id: 'job-batch-1', document_id: 'doc-1' }),
        makeJobItem({ id: 'ji-2', job_id: 'job-batch-1', document_id: 'doc-2' }),
      ],
    };

    const completedJob: AiSortJobResponse = {
      ...pendingJob,
      status: 'completed',
      completed_documents: 2,
      completed_at: new Date().toISOString(),
      items: [
        makeJobItem({
          id: 'ji-1',
          job_id: 'job-batch-1',
          document_id: 'doc-1',
          status: 'completed',
          attempt_count: 1,
        }),
        makeJobItem({
          id: 'ji-2',
          job_id: 'job-batch-1',
          document_id: 'doc-2',
          status: 'completed',
          attempt_count: 1,
        }),
      ],
    };

    const res1 = makeResult({
      document_id: 'doc-1',
      document_type: 'academic',
      subcategory: 'marksheet',
      suggested_category: 'marksheet',
      confidence: 0.94,
      pages_inspected: 2,
      extracted_data: {
        extracted_metadata: {
          institution: 'MIT <script>alert(1)</script>',
          cgpa: '9.4',
        },
        page_evidence: [{ page_number: 1, source: 'embedded_text', fields: ['institution', 'cgpa'] }],
      },
    });

    const res2 = makeResult({
      document_id: 'doc-2',
      document_type: 'certificate',
      subcategory: 'hackathon_certificate',
      suggested_category: 'certificate',
      confidence: 0.58,
      needs_review: true,
      uncertain_fields: ['issuer'],
      pages_inspected: 1,
      extracted_data: {
        extracted_metadata: { issuer: 'GlobalHack' },
        page_evidence: [{ page_number: 1, source: 'vision', fields: ['issuer'] }],
      },
    });

    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [doc1, doc2],
      total: 2,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([pendingJob]);
    vi.spyOn(aiSortService, 'getResult').mockImplementation(async (docId) =>
      docId === 'doc-1' ? res1 : res2,
    );
    const refetchDashboard = vi.fn();

    let resolveDeferredPoll: ((job: AiSortJobResponse) => void) | null = null;
    const getJobSpy = vi.spyOn(aiSortService, 'getJob').mockImplementation(
      () =>
        new Promise<AiSortJobResponse>((resolve) => {
          resolveDeferredPoll = resolve;
        }),
    );
    const confirmSpy = vi.spyOn(aiSortService, 'confirm').mockResolvedValue([
      { ...res1, confirmed_category: 'project_report', confirmed_at: '2026-12-07T10:05:00Z' },
    ]);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAiSortWithAuth(['/workspace/documents/ai-sort'], refetchDashboard);

    // Restores active job on load and locks in-flight docs in selector
    await waitFor(() => {
      expect(screen.getByText('0 of 2 classified')).toBeInTheDocument();
    });
    expect(
      screen.getByRole('checkbox', { name: 'Select Semester 6 Transcript for AI Sort' }),
    ).toBeDisabled();
    expect(screen.getAllByText('In active job').length).toBeGreaterThanOrEqual(2);

    // Advance past 2500ms fast poll interval -> poll #1 starts
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);

    // Even after advancing 6000ms while poll #1 is in-flight, poll #2 MUST NOT overlap
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);

    // Complete poll #1 as terminal 'completed' -> stops polling permanently and fetches results
    await act(async () => {
      resolveDeferredPoll?.(completedJob);
    });

    await waitFor(() => {
      expect(screen.getByText('2 of 2 classified')).toBeInTheDocument();
      expect(screen.getAllByText('AI-Suggested · Unverified')).toHaveLength(2);
    });

    // Advance timer significantly after terminal state -> zero extra polling calls
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);

    // Review details: unverified warning, low confidence notice, safe literal text metadata & page evidence
    expect(screen.getByText(/Confidence is below 70%/i)).toBeInTheDocument();
    expect(screen.getByText(/Uncertain fields: issuer/i)).toBeInTheDocument();
    const toggleButtons = screen.getAllByRole('button', {
      name: /Extracted Details & Evidence/i,
    });
    fireEvent.click(toggleButtons[0]);
    expect(screen.getByText('MIT <script>alert(1)</script>')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 \(embedded text\): institution, cgpa/)).toBeInTheDocument();

    // Override suggested category and confirm one document explicitly
    const catSelect = screen.getByLabelText('Vault category for Semester 6 Transcript');
    fireEvent.change(catSelect, { target: { value: 'project_report' } });
    const confirmButtons = screen.getAllByRole('button', { name: 'Confirm category' });
    fireEvent.click(confirmButtons[0]);

    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith({
        confirmations: [{ document_id: 'doc-1', category: 'project_report' }],
        allow_recategorize: false,
      });
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Confirmed category for 1 document in your Document Vault/i),
      ).toBeInTheDocument();
    });
    expect(refetchDashboard).toHaveBeenCalledTimes(1);

    // Ensure Stage 6 Document Analysis endpoints were never invoked by AI Sort flow
    const calledUrls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(calledUrls.some((u) => u.includes('/analysis'))).toBe(false);
  });

  it('aborts active poll requests and stops scheduling timers on unmount, and stops cleanly on 401 polling auth error', async () => {
    const doc1 = makeDoc({ id: 'doc-1', title: 'Transcript' });
    const pendingJob: AiSortJobResponse = {
      id: 'job-abort-1',
      user_id: 'user-1',
      status: 'processing',
      total_documents: 1,
      completed_documents: 0,
      failed_documents: 0,
      allow_reclassify: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      started_at: new Date().toISOString(),
      completed_at: null,
      error_message: null,
      items: [
        makeJobItem({
          id: 'ji-1',
          job_id: 'job-abort-1',
          document_id: 'doc-1',
          status: 'processing',
          attempt_count: 1,
        }),
      ],
    };

    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [doc1],
      total: 1,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([pendingJob]);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Expired' } });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    let capturedSignal: AbortSignal | undefined;
    const getJobSpy = vi
      .spyOn(aiSortService, 'getJob')
      .mockImplementation((_id, signal) => {
        capturedSignal = signal;
        return new Promise(() => {
          // Intentionally unresolved until unmount
        });
      });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = renderAiSortWithAuth(['/workspace/documents/ai-sort']);

    await waitFor(() => {
      expect(screen.getByText('0 of 1 classified')).toBeInTheDocument();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);

    // Also verify 401 pauses polling cleanly without looping
    getJobSpy.mockReset().mockRejectedValue(
      new ApiClientError(401, 'TOKEN_EXPIRED', 'Session expired'),
    );
    renderAiSortWithAuth(['/workspace/documents/ai-sort']);
    await waitFor(() => {
      expect(screen.getByText('0 of 1 classified')).toBeInTheDocument();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    await waitFor(() => {
      expect(
        screen.getByText(/Your session has expired\. Please sign in again to continue\./i),
      ).toBeInTheDocument();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);
  });

  it('handles partial failures, failed-item retry prep, and 409/429/503 protections cleanly', async () => {
    const docOk = makeDoc({ id: 'doc-ok', title: 'Degree Cert' });
    const docFail = makeDoc({ id: 'doc-fail', title: 'Large Scan' });

    const partialJob: AiSortJobResponse = {
      id: 'job-partial',
      user_id: 'user-1',
      status: 'partial_failure',
      total_documents: 2,
      completed_documents: 1,
      failed_documents: 1,
      allow_reclassify: false,
      created_at: '2026-12-07T09:50:00Z',
      updated_at: '2026-12-07T09:50:15Z',
      started_at: '2026-12-07T09:50:02Z',
      completed_at: '2026-12-07T09:50:15Z',
      error_message: null,
      items: [
        makeJobItem({
          id: 'item-ok',
          job_id: 'job-partial',
          document_id: 'doc-ok',
          status: 'completed',
          attempt_count: 1,
        }),
        makeJobItem({
          id: 'item-fail',
          job_id: 'job-partial',
          document_id: 'doc-fail',
          status: 'failed',
          attempt_count: 2,
          last_error: 'AIProviderTimeoutError',
        }),
      ],
    };

    const okResult = makeResult({
      document_id: 'doc-ok',
      document_type: 'certificate',
      subcategory: 'degree',
      suggested_category: 'certificate',
      confirmed_category: 'certificate',
      confirmed_at: '2026-12-07T09:51:00Z',
      confidence: 0.96,
    });

    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [docOk, docFail],
      total: 2,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([partialJob]);
    vi.spyOn(aiSortService, 'getResult').mockResolvedValue(okResult);

    const createJobSpy = vi
      .spyOn(aiSortService, 'createJob')
      .mockRejectedValueOnce(
        new ApiClientError(409, 'ALREADY_CONFIRMED', 'Already confirmed on server'),
      )
      .mockRejectedValueOnce(
        new ApiClientError(409, 'OVERLAPPING_AI_SORT_JOB', 'Already queued in an active job'),
      )
      .mockRejectedValueOnce(new ApiClientError(429, 'RATE_LIMITED', 'Rate limited'))
      .mockRejectedValueOnce(
        new ApiClientError(503, 'AI_SORT_NOT_CONFIGURED', 'Missing server key'),
      );

    const confirmSpy = vi
      .spyOn(aiSortService, 'confirm')
      .mockRejectedValueOnce(
        new ApiClientError(409, 'CONFIRMATION_CONFLICT', 'Confirmed category conflict'),
      )
      .mockResolvedValueOnce([
        {
          ...okResult,
          confirmed_category: 'project_report',
          confirmed_at: '2026-12-07T10:10:00Z',
        },
      ]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    renderAiSortWithAuth(['/workspace/documents/ai-sort']);

    await waitFor(() => {
      expect(screen.getByText('1 of 2 classified · 1 failed')).toBeInTheDocument();
    });

    // Partial failure guidance + retry prep populates failed doc without touching succeeded docs
    expect(
      screen.getByText(/Timed out while waiting for the AI Sort provider/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare 1 failed for retry' }));
    expect(screen.getByTestId('ai-sort-selection-count')).toHaveTextContent('1 / 20 selected');

    // Run triggers 409 ALREADY_CONFIRMED -> 409 OVERLAPPING_AI_SORT_JOB -> 429 -> 503 messages
    fireEvent.click(screen.getByRole('button', { name: 'Run AI Sort (1)' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Already confirmed on server');
    });

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: /Allow reclassification of already-confirmed documents/i,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run AI Sort (1)' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Already queued in an active job');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run AI Sort (1)' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Too many AI Sort requests right now/i);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run AI Sort (1)' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/unavailable or not configured/i);
    });
    expect(createJobSpy).toHaveBeenCalledTimes(4);

    // Changing confirmed category triggers 409 CONFIRMATION_CONFLICT until allow_recategorize is checked
    const catSelect = screen.getByLabelText('Vault category for Degree Cert');
    fireEvent.change(catSelect, { target: { value: 'project_report' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm category' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Confirmed category conflict');
    });

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: /Allow overwriting previously confirmed categories/i,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm category' }));
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenLastCalledWith({
        confirmations: [{ document_id: 'doc-ok', category: 'project_report' }],
        allow_recategorize: true,
      });
    });
  });

  it('wires entry points in OverviewPage (outside Quick Actions), DocumentVaultPage, and DocumentDetailsModal without adding a top-level sidebar item', async () => {
    const sampleDoc = makeDoc({
      id: 'doc-entry-1',
      title: 'BTech Final Marksheet',
      processing_status: 'ready',
    });

    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [sampleDoc],
      total: 1,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      if (url.endsWith('/analytics/dashboard')) {
        return jsonResponse(200, {
          first_name: 'Maya',
          slug: 'maya-student',
          avatar_url: null,
          completeness: { percent: 75 },
          continue_items: [],
          counts: {
            projects: 1,
            skills: 2,
            certificates: 0,
            experience: 0,
            documents: 1,
            pending_reviews: 0,
          },
          recent_activity: [],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 1. OverviewPage + WorkspaceLayout: Recent Documents AI Sort link exists, Quick Actions remain 4, sidebar has no AI Sort nav link
    const { unmount } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/workspace/overview']}>
          <AuthProvider>
            <Routes>
              <Route element={<WorkspaceLayout />}>
                <Route path="/workspace/overview" element={<OverviewPage />} />
              </Route>
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Quick Actions' })).toBeInTheDocument();
    });

    const quickActionsSection = screen.getByRole('region', { name: 'Quick Actions' });
    expect(within(quickActionsSection).queryByRole('link', { name: /AI Sort/i })).toBeNull();

    const recentDocsSection = screen.getByRole('region', { name: /Recent Documents/i });
    const overviewAiSortLink = within(recentDocsSection).getByRole('link', { name: 'AI Sort' });
    expect(overviewAiSortLink).toHaveAttribute('href', '/workspace/documents/ai-sort');

    // No top greeting floating AI Sort button on Overview
    expect(screen.getAllByRole('link', { name: 'AI Sort' })).toHaveLength(1);

    const nav = screen.getByRole('navigation');
    expect(within(nav).queryByRole('link', { name: /AI Sort/i })).not.toBeInTheDocument();
    unmount();

    // 2. DocumentVaultPage omits AI Sort CTA (moved to Overview)
    const vaultRender = render(
      <MemoryRouter initialEntries={['/workspace/documents']}>
        <DocumentVaultPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Document Vault' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: 'AI Sort' })).toBeNull();
    vaultRender.unmount();

    // 3. DocumentDetailsModal deep-link shortcut (?doc=<id>)
    render(
      <MemoryRouter>
        <DocumentDetailsModal
          open
          doc={sampleDoc}
          categories={CATEGORIES.items}
          onClose={vi.fn()}
          onUpdated={vi.fn()}
          onDeleted={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Sort with AI' })).toHaveAttribute(
      'href',
      '/workspace/documents/ai-sort?doc=doc-entry-1',
    );
  });

  it('invalidates cached results and drafts on reclassification and refreshes stale/missing results on manual Refresh', async () => {
    const doc1 = makeDoc({
      id: 'doc-reclass',
      title: 'Semester 4 Transcript',
      category: 'other',
    });

    const oldResult = makeResult({
      document_id: 'doc-reclass',
      suggested_category: 'other',
      confirmed_category: 'other',
      confirmed_at: '2026-12-06T10:00:00Z',
      summary: 'Old classification summary',
    });

    const freshResult = makeResult({
      document_id: 'doc-reclass',
      document_type: 'academic',
      subcategory: 'marksheet',
      suggested_category: 'marksheet',
      confirmed_category: null,
      confirmed_at: null,
      summary: 'Fresh marksheet summary',
      confidence: 0.95,
    });

    const manualRefreshedResult: AiSortResultResponse = {
      ...freshResult,
      summary: 'Recovered manual refresh summary',
    };

    const processingNewJob: AiSortJobResponse = {
      id: 'job-reclass-2',
      user_id: 'user-1',
      status: 'pending',
      total_documents: 1,
      completed_documents: 0,
      failed_documents: 0,
      allow_reclassify: true,
      started_at: null,
      completed_at: null,
      error_message: null,
      created_at: '2026-12-07T11:00:00Z',
      updated_at: '2026-12-07T11:00:00Z',
      items: [
        makeJobItem({
          id: 'item-re-1',
          job_id: 'job-reclass-2',
          document_id: 'doc-reclass',
          status: 'pending',
        }),
      ],
    };

    const completedNewJob: AiSortJobResponse = {
      ...processingNewJob,
      status: 'completed',
      completed_documents: 1,
      completed_at: '2026-12-07T11:00:10Z',
      updated_at: '2026-12-07T11:00:10Z',
      items: [
        makeJobItem({
          id: 'item-re-1',
          job_id: 'job-reclass-2',
          document_id: 'doc-reclass',
          status: 'completed',
          attempt_count: 1,
          updated_at: '2026-12-07T11:00:10Z',
        }),
      ],
    };

    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [doc1],
      total: 1,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([]);
    vi.spyOn(aiSortService, 'createJob').mockResolvedValue(processingNewJob);
    const getJobSpy = vi
      .spyOn(aiSortService, 'getJob')
      .mockResolvedValue(completedNewJob);
    const getResultSpy = vi
      .spyOn(aiSortService, 'getResult')
      .mockResolvedValueOnce(oldResult)
      .mockResolvedValueOnce(freshResult)
      .mockResolvedValueOnce(manualRefreshedResult);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAiSortWithAuth(['/workspace/documents/ai-sort?doc=doc-reclass']);

    // Prior cached result loads first via ?doc=
    await waitFor(() => {
      expect(screen.getByText('Old classification summary')).toBeInTheDocument();
    });

    // User alters local draft, then unlocks and runs reclassification
    fireEvent.change(screen.getByLabelText('Vault category for Semester 4 Transcript'), {
      target: { value: 'identity' },
    });
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: /Allow reclassification of already-confirmed documents/i,
      }),
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Semester 4 Transcript for AI Sort' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run AI Sort (1)' }));

    // Cached old result is immediately invalidated when reclassification job starts
    await waitFor(() => {
      expect(screen.getByText('0 of 1 classified')).toBeInTheDocument();
    });
    expect(screen.queryByText('Old classification summary')).not.toBeInTheDocument();

    // Job completes -> completion watcher fetches fresh result (not blocked by old cache) and resets stale draft
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    await waitFor(() => {
      expect(screen.getByText('Fresh marksheet summary')).toBeInTheDocument();
    });
    expect(getJobSpy).toHaveBeenCalledTimes(1);
    expect(getResultSpy).toHaveBeenCalledTimes(2);
    expect(
      (screen.getByLabelText('Vault category for Semester 4 Transcript') as HTMLSelectElement)
        .value,
    ).toBe('marksheet');

    // Manual Refresh also re-fetches completed results to recover stale data
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(screen.getByText('Recovered manual refresh summary')).toBeInTheDocument();
    });
    expect(getResultSpy).toHaveBeenCalledTimes(3);
  });

  it('clears expired session cleanly without unhandled rejections on failed refresh and preserves session when refresh succeeds', async () => {
    let unhandledCount = 0;
    const onUnhandled = () => {
      unhandledCount += 1;
    };
    window.addEventListener('unhandledrejection', onUnhandled);

    try {
      const doc1 = makeDoc({ id: 'doc-auth-1', title: 'Auth Checked Doc' });
      vi.spyOn(documentsService, 'list').mockResolvedValue({
        items: [doc1],
        total: 1,
        page: 1,
        page_size: 100,
        total_pages: 1,
      });
      vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);

      let refreshCalls = 0;
      let meCalls = 0;
      let jobsCalls = 0;
      let refreshShouldFail = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/auth/refresh')) {
          refreshCalls += 1;
          if (refreshShouldFail) {
            return jsonResponse(401, {
              error: { code: 'UNAUTHENTICATED', message: 'Refresh expired' },
            });
          }
          return jsonResponse(200, {
            access_token: `jwt-rotated-${refreshCalls}`,
            token_type: 'bearer',
            expires_in: 900,
          });
        }
        if (url.endsWith('/auth/me')) {
          meCalls += 1;
          return jsonResponse(200, TEST_USER);
        }
        if (url.endsWith('/ai-sort/jobs')) {
          jobsCalls += 1;
          // 1st call returns 401 TOKEN_EXPIRED -> refresh succeeds -> retry succeeds!
          if (jobsCalls === 1) {
            return jsonResponse(401, {
              error: { code: 'TOKEN_EXPIRED', message: 'Access expired' },
            });
          }
          return jsonResponse(200, []);
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const { unmount } = render(
        <MemoryRouter initialEntries={['/workspace/documents/ai-sort']}>
          <AuthProvider>
            <Routes>
              <Route path="/auth/login" element={<div>Login Page Marker</div>} />
              <Route
                path="/workspace/documents/ai-sort"
                element={
                  <ProtectedRoute>
                    <AiSortPage />
                  </ProtectedRoute>
                }
              />
            </Routes>
          </AuthProvider>
        </MemoryRouter>,
      );

      // Successful token refresh keeps user on AiSortPage cleanly (refresh 1 on AuthProvider boot, refresh 2 on 401 TOKEN_EXPIRED)
      await waitFor(() => {
        expect(screen.getByText('Auth Checked Doc')).toBeInTheDocument();
      });
      expect(tokenStore.getAccessToken()).toBe('jwt-rotated-2');
      expect(refreshCalls).toBe(2);
      expect(unhandledCount).toBe(0);

      // Now expire both access and refresh tokens and trigger createJob -> 401 -> redirects cleanly via ProtectedRoute
      refreshShouldFail = true;
      vi.spyOn(aiSortService, 'createJob').mockImplementation(async () => {
        // Simulate httpClient failing /auth/refresh (clearing tokenStore) and throwing 401
        tokenStore.clear();
        throw new ApiClientError(401, 'TOKEN_EXPIRED', 'Session expired');
      });

      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select Auth Checked Doc for AI Sort' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Run AI Sort (1)' }));

      await waitFor(() => {
        expect(screen.getByText('Login Page Marker')).toBeInTheDocument();
      });
      expect(tokenStore.getAccessToken()).toBeNull();
      // Only 1 /auth/me call occurred on initial boot; zero redundant /auth/me or /logout calls on expiry
      expect(meCalls).toBe(1);
      expect(unhandledCount).toBe(0);
      unmount();
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled);
    }
  });

  it('debounces rapid search without refetching jobs/categories, prevents stale overwrites, keeps empty search input mounted, and surfaces non-404 result errors', async () => {
    const docSem = makeDoc({ id: 'doc-sem', title: 'Semester Results PDF' });

    let resolveStaleEmpty!: (res: Paginated<Document>) => void;
    const listSpy = vi
      .spyOn(documentsService, 'list')
      .mockImplementation(async (params) => {
        if (params?.q === 'empty') {
          return new Promise<Paginated<Document>>((resolve) => {
            resolveStaleEmpty = resolve;
          });
        }
        if (params?.q === 'zzz') {
          return { items: [], total: 0, page: 1, page_size: 100, total_pages: 1 };
        }
        return {
          items: [docSem],
          total: 1,
          page: 1,
          page_size: 100,
          total_pages: 1,
        };
      });

    const catsSpy = vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    const jobsSpy = vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([]);
    vi.spyOn(aiSortService, 'getResult').mockRejectedValue(
      new ApiClientError(500, 'INTERNAL_ERROR', 'Database timeout'),
    );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAiSortWithAuth(['/workspace/documents/ai-sort?doc=doc-sem']);

    // Non-404 result fetch error (500) is surfaced instead of swallowed
    await waitFor(() => {
      expect(screen.getByText('Semester Results PDF')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Database timeout');
    });
    expect(catsSpy).toHaveBeenCalledTimes(1);
    expect(jobsSpy).toHaveBeenCalledTimes(1);

    const searchInput = screen.getByLabelText('Search Vault documents for AI Sort');
    searchInput.focus();

    // Rapid keystrokes debounce cleanly: intermediate queries never hit API
    fireEvent.change(searchInput, { target: { value: 'e' } });
    fireEvent.change(searchInput, { target: { value: 'em' } });
    fireEvent.change(searchInput, { target: { value: 'empty' } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(listSpy).toHaveBeenCalledTimes(1);

    // 250ms debounce elapsed -> 'empty' starts (still pending)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(listSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'empty', page: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // Newer search 'zzz' supersedes 'empty' and returns 0 results without unmounting search input
    fireEvent.change(searchInput, { target: { value: 'zzz' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    await waitFor(() => {
      expect(screen.getByText('No matching documents')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('Search Vault documents for AI Sort')).toBe(searchInput);

    // Clear search -> 'Semester Results PDF' returns, and stale 'empty' resolving late cannot overwrite
    fireEvent.change(searchInput, { target: { value: '' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    await waitFor(() => {
      expect(screen.getByText('Semester Results PDF')).toBeInTheDocument();
    });
    await act(async () => {
      resolveStaleEmpty({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 });
    });
    expect(screen.getByText('Semester Results PDF')).toBeInTheDocument();

    // Categories & recent jobs were NOT re-fetched during search keystrokes
    expect(catsSpy).toHaveBeenCalledTimes(1);
    expect(jobsSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves loaded page 2+ docs after confirmation, keeps titles during search, and skips auto-selecting confirmed results for batch confirm', async () => {
    const docP1 = makeDoc({ id: 'doc-p1', title: 'Page One Marksheet' });
    const docP2 = makeDoc({ id: 'doc-p2', title: 'Page Two Certificate' });

    const job: AiSortJobResponse = {
      id: 'job-pag-1',
      user_id: 'user-1',
      status: 'completed',
      total_documents: 2,
      completed_documents: 2,
      failed_documents: 0,
      allow_reclassify: false,
      started_at: '2026-12-07T10:00:01Z',
      completed_at: '2026-12-07T10:00:10Z',
      error_message: null,
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:10Z',
      items: [
        makeJobItem({
          id: 'item-p1',
          job_id: 'job-pag-1',
          document_id: 'doc-p1',
          status: 'completed',
          attempt_count: 1,
        }),
        makeJobItem({
          id: 'item-p2',
          job_id: 'job-pag-1',
          document_id: 'doc-p2',
          status: 'completed',
          attempt_count: 1,
        }),
      ],
    };

    const unconfirmedRes = makeResult({
      document_id: 'doc-p1',
      suggested_category: 'marksheet',
      confirmed_category: null,
      confirmed_at: null,
    });
    const alreadyConfirmedRes = makeResult({
      document_id: 'doc-p2',
      suggested_category: 'certificate',
      confirmed_category: 'certificate',
      confirmed_at: '2026-12-07T09:00:00Z',
    });

    const listSpy = vi
      .spyOn(documentsService, 'list')
      .mockImplementation(async (params) => {
        if (params?.q === 'One') {
          return { items: [docP1], total: 1, page: 1, page_size: 100, total_pages: 1 };
        }
        if ((params?.page ?? 1) === 2) {
          return { items: [docP2], total: 2, page: 2, page_size: 100, total_pages: 2 };
        }
        return { items: [docP1], total: 2, page: 1, page_size: 100, total_pages: 2 };
      });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([job]);
    vi.spyOn(aiSortService, 'getResult').mockImplementation(async (id) =>
      id === 'doc-p1' ? unconfirmedRes : alreadyConfirmedRes,
    );
    const confirmSpy = vi.spyOn(aiSortService, 'confirm').mockResolvedValue([
      { ...unconfirmedRes, confirmed_category: 'marksheet', confirmed_at: '2026-12-07T10:15:00Z' },
    ]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'jwt-active', expires_in: 900 });
      }
      if (String(input).endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    renderAiSortWithAuth(['/workspace/documents/ai-sort']);

    // Load page 2 -> both page 1 and page 2 docs appear
    await waitFor(() => {
      expect(screen.getAllByText('Page One Marksheet').length).toBeGreaterThanOrEqual(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load more documents' }));
    await waitFor(() => {
      expect(screen.getAllByText('Page Two Certificate').length).toBeGreaterThanOrEqual(1);
    });

    // Already-confirmed doc-p2 is NOT auto-selected for batch confirm; only unconfirmed doc-p1 is
    const confirmP1Check = screen.getByRole('checkbox', {
      name: 'Select Page One Marksheet for confirmation',
    }) as HTMLInputElement;
    const confirmP2Check = screen.getByRole('checkbox', {
      name: 'Select Page Two Certificate for confirmation',
    }) as HTMLInputElement;
    expect(confirmP1Check.checked).toBe(true);
    expect(confirmP2Check.checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Confirm selected (1)' })).toBeInTheDocument();

    // Confirm selected -> refreshes BOTH page 1 and page 2 so Page Two Certificate stays in selector & panels
    fireEvent.click(screen.getByRole('button', { name: 'Confirm selected (1)' }));
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Confirmed category for 1 document in your Document Vault/i),
      ).toBeInTheDocument();
    });
    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2 }),
    );
    expect(
      screen.getByRole('checkbox', { name: 'Select Page Two Certificate for AI Sort' }),
    ).toBeInTheDocument();
  });

  it('mass uploads in AI Sort with a persistent right-hand pop-down notification, (x) dismiss, and click-to-open AI Sort navigation', async () => {
    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([]);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'tok-mass', token_type: 'bearer', expires_in: 900 });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          id: 'user-1',
          email: 'alice@example.com',
          full_name: 'Alice',
          avatar_url: null,
          slug: 'alice',
          is_active: true,
          is_email_verified: true,
          profile_completed: true,
        });
      }
      if (url.endsWith('/analytics/dashboard')) {
        return jsonResponse(200, {
          first_name: 'Alice',
          slug: 'alice',
          avatar_url: null,
          completeness: { percent: 80 },
          counts: { projects: 1, skills: 2, certificates: 0, experience: 0, documents: 2, pending_reviews: 0 },
          continue_items: [],
          recent_activity: [],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    let resolveFirstUpload!: (val: { document: Document; processing_job: null }) => void;
    const firstUploadPromise = new Promise<{ document: Document; processing_job: null }>((resolve) => {
      resolveFirstUpload = resolve;
    });
    const docA = makeDoc({ id: 'doc-up-1', title: 'marksheet_sem5', original_filename: 'marksheet_sem5.pdf' });
    const docB = makeDoc({ id: 'doc-up-2', title: 'cert_cloud', original_filename: 'cert_cloud.pdf' });

    let uploadCall = 0;
    vi.spyOn(documentsService, 'upload').mockImplementation(async () => {
      uploadCall += 1;
      if (uploadCall === 1) {
        return firstUploadPromise;
      }
      return { document: docB, processing_job: null };
    });

    const batchJob: AiSortJobResponse = {
      id: 'job-mass-777',
      user_id: 'user-1',
      status: 'completed',
      allow_reclassify: false,
      total_documents: 2,
      completed_documents: 2,
      failed_documents: 0,
      error_message: null,
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-08T10:00:05Z',
      started_at: '2026-12-08T10:00:01Z',
      completed_at: '2026-12-08T10:00:05Z',
      items: [
        makeJobItem({ id: 'item-a', job_id: 'job-mass-777', document_id: 'doc-up-1', status: 'completed' }),
        makeJobItem({ id: 'item-b', job_id: 'job-mass-777', document_id: 'doc-up-2', status: 'completed' }),
      ],
    };
    vi.spyOn(aiSortService, 'createJob').mockResolvedValue(batchJob);
    vi.spyOn(aiSortService, 'getResult').mockResolvedValue(
      makeResult({ document_id: 'doc-up-1' }),
    );

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/workspace/documents/ai-sort']}>
          <AuthProvider>
            <Routes>
              <Route element={<WorkspaceLayout />}>
                <Route path="/workspace" element={<OverviewPage />} />
                <Route path="/workspace/documents/ai-sort" element={<AiSortPage />} />
              </Route>
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const fileInput = await screen.findByLabelText('Mass upload documents for AI Sort');
    const f1 = new File(['pdf-a'], 'marksheet_sem5.pdf', { type: 'application/pdf' });
    const f2 = new File(['pdf-b'], 'cert_cloud.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [f1, f2] } });

    const uploadBtn = screen.getByRole('button', { name: /Upload & AI Sort \(2\)/i });
    fireEvent.click(uploadBtn);

    // Rich pop-down appears on right-hand side and stays pinned while upload is still in flight
    const popdown = await screen.findByTestId('ai-sort-popdown-notification');
    expect(popdown).toHaveTextContent(/Uploading 1 of 2 files/i);
    expect(popdown).toHaveTextContent(/Pinned until complete/i);

    // User leaves AI Sort page to Overview while upload is still running -> pop-down remains visible
    fireEvent.click(screen.getByRole('link', { name: 'Overview' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Quick Actions' })).toBeInTheDocument();
    });
    expect(screen.getByTestId('ai-sort-popdown-notification')).toBeInTheDocument();

    // Finish uploads -> auto-queues AI Sort and completes
    resolveFirstUpload({ document: docA, processing_job: null });
    await waitFor(() => {
      expect(screen.getByTestId('ai-sort-popdown-notification')).toHaveTextContent(/2 documents ready to review/i);
    });

    // Clicking the notification card navigates back to the AI Sort page
    const cardButton = within(screen.getByTestId('ai-sort-popdown-notification')).getByRole('button', {
      name: /AI SORT COMPLETE/i,
    });
    fireEvent.click(cardButton);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'AI Sort' })).toBeInTheDocument();
    });

    // Small (x) button dismisses the notification
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss AI Sort notification' }));
    expect(screen.queryByTestId('ai-sort-popdown-notification')).toBeNull();
  });

  it('renders AI Sort button to the left of Upload document inside Upload modal and mass-select sorts automatically', async () => {
    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([]);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'tok-modal', token_type: 'bearer', expires_in: 900 });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          id: 'user-1',
          email: 'alice@example.com',
          full_name: 'Alice',
          avatar_url: null,
          slug: 'alice',
          is_active: true,
          is_email_verified: true,
          profile_completed: true,
        });
      }
      if (url.endsWith('/analytics/dashboard')) {
        return jsonResponse(200, {
          first_name: 'Alice',
          slug: 'alice',
          avatar_url: null,
          completeness: { percent: 80 },
          counts: { projects: 1, skills: 2, certificates: 0, experience: 0, documents: 0, pending_reviews: 0 },
          continue_items: [],
          recent_activity: [],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const doc1 = makeDoc({ id: 'doc-modal-1', title: 'sem6', original_filename: 'sem6.pdf' });
    const doc2 = makeDoc({ id: 'doc-modal-2', title: 'award', original_filename: 'award.pdf' });
    let count = 0;
    const uploadSpy = vi.spyOn(documentsService, 'upload').mockImplementation(async () => {
      count += 1;
      return { document: count === 1 ? doc1 : doc2, processing_job: null };
    });
    const batchJob: AiSortJobResponse = {
      id: 'job-modal-888',
      user_id: 'user-1',
      status: 'completed',
      allow_reclassify: false,
      total_documents: 2,
      completed_documents: 2,
      failed_documents: 0,
      error_message: null,
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-08T10:00:05Z',
      started_at: '2026-12-08T10:00:01Z',
      completed_at: '2026-12-08T10:00:05Z',
      items: [
        makeJobItem({ id: 'i1', job_id: 'job-modal-888', document_id: 'doc-modal-1', status: 'completed' }),
        makeJobItem({ id: 'i2', job_id: 'job-modal-888', document_id: 'doc-modal-2', status: 'completed' }),
      ],
    };
    const createJobSpy = vi.spyOn(aiSortService, 'createJob').mockResolvedValue(batchJob);
    vi.spyOn(aiSortService, 'getResult').mockResolvedValue(makeResult({ document_id: 'doc-modal-1' }));

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/workspace']}>
          <AuthProvider>
            <Routes>
              <Route element={<WorkspaceLayout />}>
                <Route path="/workspace" element={<OverviewPage />} />
                <Route path="/workspace/documents/ai-sort" element={<AiSortPage />} />
              </Route>
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const quickActions = (await screen.findByRole('heading', { name: 'Quick Actions' })).closest('section')!;
    fireEvent.click(within(quickActions).getByRole('button', { name: 'Upload Document' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Open AI Sort' })).toHaveAttribute(
      'href',
      '/workspace/documents/ai-sort',
    );
    const aiSortBtn = within(dialog).getByRole('button', { name: 'AI Sort' });
    const uploadDocBtn = within(dialog).getByRole('button', { name: 'Upload document' });
    expect(
      Boolean(aiSortBtn.compareDocumentPosition(uploadDocBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    const multiInput = within(dialog).getByLabelText('Mass select documents for AI Sort');
    fireEvent.change(multiInput, {
      target: {
        files: [
          new File(['pdf-1'], 'sem6.pdf', { type: 'application/pdf' }),
          new File(['pdf-2'], 'award.pdf', { type: 'application/pdf' }),
        ],
      },
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(uploadSpy).toHaveBeenCalledTimes(2);
      expect(createJobSpy).toHaveBeenCalledWith({
        document_ids: ['doc-modal-1', 'doc-modal-2'],
        allow_reclassify: false,
      });
    });

    const popdown = await screen.findByTestId('ai-sort-popdown-notification');
    expect(popdown).toHaveTextContent(/2 documents ready to review/i);

    const openBtn = within(popdown).getByRole('button', { name: /Open AI Sort/i });
    fireEvent.click(openBtn);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'AI Sort' })).toBeInTheDocument();
    });
  });

  it('cancels active AI Sort from both the pop-down notification and the AI Sort page', async () => {
    vi.spyOn(documentsService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(documentsService, 'listCategories').mockResolvedValue(CATEGORIES);
    vi.spyOn(aiSortService, 'listJobs').mockResolvedValue([]);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, { access_token: 'tok-cancel', token_type: 'bearer', expires_in: 900 });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          id: 'user-1',
          email: 'alice@example.com',
          full_name: 'Alice',
          avatar_url: null,
          slug: 'alice',
          is_active: true,
          is_email_verified: true,
          profile_completed: true,
        });
      }
      if (url.endsWith('/analytics/dashboard')) {
        return jsonResponse(200, {
          first_name: 'Alice',
          slug: 'alice',
          avatar_url: null,
          completeness: { percent: 80 },
          counts: { projects: 1, skills: 2, certificates: 0, experience: 0, documents: 1, pending_reviews: 0 },
          continue_items: [],
          recent_activity: [],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const doc1 = makeDoc({ id: 'doc-c1', title: 'one', original_filename: 'one.pdf' });
    const uploadSpy = vi
      .spyOn(documentsService, 'upload')
      .mockResolvedValue({ document: doc1, processing_job: null });

    const activeJob: AiSortJobResponse = {
      id: 'job-cancel-99',
      user_id: 'user-1',
      status: 'processing',
      allow_reclassify: false,
      total_documents: 1,
      completed_documents: 0,
      failed_documents: 0,
      error_message: null,
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-08T10:00:01Z',
      started_at: '2026-12-08T10:00:01Z',
      completed_at: null,
      items: [makeJobItem({ id: 'ic1', job_id: 'job-cancel-99', document_id: 'doc-c1', status: 'processing' })],
    };
    const cancelledJob: AiSortJobResponse = {
      ...activeJob,
      status: 'failed',
      failed_documents: 1,
      error_message: 'Cancelled by user',
      completed_at: '2026-12-08T10:00:03Z',
      items: [
        makeJobItem({
          id: 'ic1',
          job_id: 'job-cancel-99',
          document_id: 'doc-c1',
          status: 'failed',
          last_error: 'Cancelled by user',
        }),
      ],
    };
    vi.spyOn(aiSortService, 'createJob').mockResolvedValue(activeJob);
    const cancelSpy = vi.spyOn(aiSortService, 'cancelJob').mockResolvedValue(cancelledJob);

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/workspace/documents/ai-sort']}>
          <AuthProvider>
            <Routes>
              <Route element={<WorkspaceLayout />}>
                <Route path="/workspace/documents/ai-sort" element={<AiSortPage />} />
              </Route>
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );

    const fileInput = await screen.findByLabelText('Mass upload documents for AI Sort');
    fireEvent.change(fileInput, {
      target: { files: [new File(['pdf-c1'], 'one.pdf', { type: 'application/pdf' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: /Upload & AI Sort \(1\)/i }));

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(1);
    });

    const popdown = await screen.findByTestId('ai-sort-popdown-notification');
    expect(within(popdown).getByRole('button', { name: 'Cancel AI Sort' })).toBeInTheDocument();

    // Cancel from the AI Sort page progress panel
    const progressPanel = (await screen.findByRole('heading', { name: /0 of 1 classified/i })).closest('section')!;
    fireEvent.click(within(progressPanel).getByRole('button', { name: 'Cancel AI Sort' }));

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith('job-cancel-99');
      expect(screen.getByTestId('ai-sort-popdown-notification')).toHaveTextContent(/AI Sort stopped/i);
    });
  });
});
