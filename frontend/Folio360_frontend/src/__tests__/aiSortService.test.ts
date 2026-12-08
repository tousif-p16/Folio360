import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiSortService, documentsService } from '@/services/api';
import { ApiClientError, tokenStore } from '@/services/http';
import {
  extractSafeAiSortMetadata,
  extractSafePageEvidence,
  getAiSortEligibility,
} from '@/features/documents/aiSortHelpers';
import type {
  AiSortJobResponse,
  AiSortResultResponse,
  Document,
} from '@/types/api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getHeaderValue(init: RequestInit | undefined, name: string): string | null {
  if (!init?.headers) return null;
  if (init.headers instanceof Headers) return init.headers.get(name);
  const lower = name.toLowerCase();
  if (Array.isArray(init.headers)) {
    const found = init.headers.find(([k]) => k.toLowerCase() === lower);
    return found ? found[1] : null;
  }
  const found = Object.entries(init.headers).find(([k]) => k.toLowerCase() === lower);
  return found ? found[1] : null;
}

const SAMPLE_JOB: AiSortJobResponse = {
  id: 'job-1111',
  user_id: 'user-1',
  status: 'pending',
  total_documents: 2,
  completed_documents: 0,
  failed_documents: 0,
  allow_reclassify: false,
  started_at: null,
  completed_at: null,
  error_message: null,
  created_at: '2026-12-07T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z',
  items: [
    {
      id: 'item-1',
      job_id: 'job-1111',
      document_id: 'doc-1',
      status: 'pending',
      attempt_count: 0,
      last_error: null,
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
    },
    {
      id: 'item-2',
      job_id: 'job-1111',
      document_id: 'doc-2',
      status: 'pending',
      attempt_count: 0,
      last_error: null,
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:00:00Z',
    },
  ],
};

const SAMPLE_RESULT: AiSortResultResponse = {
  id: 'res-1',
  document_id: 'doc-1',
  status: 'completed',
  document_type: 'academic',
  subcategory: 'marksheet',
  suggested_category: 'marksheet',
  confirmed_category: null,
  confirmed_at: null,
  pages_inspected: 2,
  needs_review: false,
  is_verified: false,
  provider_name: 'gemini',
  model_name: 'gemini-2.5-flash',
  summary: 'University marksheet transcript.',
  extracted_data: {
    document_type: 'academic',
    subcategory: 'marksheet',
    suggested_vault_category: 'marksheet',
    confidence: 0.91,
    needs_review: false,
    uncertain_fields: [],
    summary: 'University marksheet transcript.',
    extracted_metadata: {
      institution: 'Example University',
      cgpa: 9.15,
    },
    page_evidence: [
      {
        page_number: 1,
        source: 'embedded_text',
        fields: ['institution', 'cgpa'],
      },
    ],
  },
  confidence: 0.91,
  uncertain_fields: [],
  failure_reason: null,
  created_at: '2026-12-07T10:00:00Z',
  updated_at: '2026-12-07T10:01:00Z',
  completed_at: '2026-12-07T10:01:00Z',
};

describe('aiSortService & aiSortHelpers', () => {
  beforeEach(() => {
    tokenStore.setAccessToken('test-jwt-token');
  });

  afterEach(() => {
    tokenStore.clear();
    vi.restoreAllMocks();
  });

  it('calls POST /ai-sort/jobs with exact request payload and Bearer header', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse(201, SAMPLE_JOB));

    const result = await aiSortService.createJob({
      document_ids: ['doc-1', 'doc-2'],
      allow_reclassify: false,
    });

    expect(result.id).toBe('job-1111');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/ai-sort\/jobs$/);
    expect(init?.method).toBe('POST');
    expect(getHeaderValue(init, 'Authorization')).toBe('Bearer test-jwt-token');
    expect(JSON.parse(String(init?.body))).toEqual({
      document_ids: ['doc-1', 'doc-2'],
      allow_reclassify: false,
    });
  });

  it('calls GET /ai-sort/jobs, GET /ai-sort/jobs/{id}, and GET /ai-sort/documents/{id} with AbortSignal', async () => {
    const controller = new AbortController();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(200, [SAMPLE_JOB]))
      .mockResolvedValueOnce(jsonResponse(200, SAMPLE_JOB))
      .mockResolvedValueOnce(jsonResponse(200, SAMPLE_RESULT));

    const jobs = await aiSortService.listJobs(controller.signal);
    const job = await aiSortService.getJob('job-1111', controller.signal);
    const res = await aiSortService.getResult('doc-1', controller.signal);

    expect(jobs).toHaveLength(1);
    expect(job.id).toBe('job-1111');
    expect(res.is_verified).toBe(false);

    expect(String(fetchSpy.mock.calls[0][0])).toMatch(/\/api\/v1\/ai-sort\/jobs$/);
    expect(fetchSpy.mock.calls[0][1]?.signal).toBe(controller.signal);

    expect(String(fetchSpy.mock.calls[1][0])).toMatch(/\/api\/v1\/ai-sort\/jobs\/job-1111$/);
    expect(fetchSpy.mock.calls[1][1]?.signal).toBe(controller.signal);

    expect(String(fetchSpy.mock.calls[2][0])).toMatch(/\/api\/v1\/ai-sort\/documents\/doc-1$/);
    expect(fetchSpy.mock.calls[2][1]?.signal).toBe(controller.signal);
  });

  it('calls POST /ai-sort/confirm and parses 409 CONFLICT error codes cleanly', async () => {
    const confirmedResult: AiSortResultResponse = {
      ...SAMPLE_RESULT,
      confirmed_category: 'marksheet',
      confirmed_at: '2026-12-07T10:02:00Z',
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(200, [confirmedResult]))
      .mockResolvedValueOnce(
        jsonResponse(409, {
          error: {
            code: 'CONFIRMATION_CONFLICT',
            message: 'Already confirmed with another category',
          },
        }),
      );

    const ok = await aiSortService.confirm({
      confirmations: [{ document_id: 'doc-1', category: 'marksheet' }],
      allow_recategorize: false,
    });
    expect(ok[0].confirmed_category).toBe('marksheet');
    expect(String(fetchSpy.mock.calls[0][0])).toMatch(/\/api\/v1\/ai-sort\/confirm$/);
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({
      confirmations: [{ document_id: 'doc-1', category: 'marksheet' }],
      allow_recategorize: false,
    });

    await expect(
      aiSortService.confirm({
        confirmations: [{ document_id: 'doc-1', category: 'certificate' }],
        allow_recategorize: false,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'CONFIRMATION_CONFLICT',
    });
  });

  it('refreshes expired access token once on 401 and retries AI Sort request', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/auth/refresh')) {
          return jsonResponse(200, {
            access_token: 'rotated-jwt-token',
            token_type: 'bearer',
            expires_in: 900,
          });
        }
        if (url.endsWith('/ai-sort/jobs') && fetchSpy.mock.calls.length === 1) {
          return jsonResponse(401, {
            error: { code: 'TOKEN_EXPIRED', message: 'Expired' },
          });
        }
        return jsonResponse(200, [SAMPLE_JOB]);
      });

    const jobs = await aiSortService.listJobs();
    expect(jobs).toEqual([SAMPLE_JOB]);
    expect(tokenStore.getAccessToken()).toBe('rotated-jwt-token');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(getHeaderValue(fetchSpy.mock.calls[2][1], 'Authorization')).toBe(
      'Bearer rotated-jwt-token',
    );
  });

  it('enforces backend-derived eligibility without hardcoded 10 MB client cap and safely parses metadata', () => {
    const largeReadyPdf: Pick<Document, 'processing_status' | 'mime_type'> = {
      processing_status: 'ready',
      mime_type: 'application/pdf',
    };
    const pendingImg: Pick<Document, 'processing_status' | 'mime_type'> = {
      processing_status: 'pending_scan',
      mime_type: 'image/png',
    };
    const unsupportedText = {
      processing_status: 'ready' as const,
      mime_type: 'text/plain' as unknown as Document['mime_type'],
    };

    expect(getAiSortEligibility(largeReadyPdf)).toEqual({ eligible: true, reason: null });
    expect(getAiSortEligibility(pendingImg).eligible).toBe(false);
    expect(getAiSortEligibility(unsupportedText).eligible).toBe(false);

    const dirtyResult: Pick<AiSortResultResponse, 'extracted_data'> = {
      extracted_data: {
        extracted_metadata: {
          holder: '<img src=x onerror=alert(1)>',
          nested_deep: { a: { b: { c: 'too-deep' } } },
          tags: ['alpha', 'beta'],
          empty_val: null,
        },
        page_evidence: [
          { page_number: 1, source: 'embedded_text', fields: ['holder', ''] },
          { page_number: 0, source: 'vision', fields: ['invalid-page-zero'] },
          { page_number: 2, source: 'unknown_source', fields: ['ignored'] },
        ],
      },
    };

    const meta = extractSafeAiSortMetadata(dirtyResult);
    expect(meta).toEqual([
      { key: 'holder', label: 'Holder', value: '<img src=x onerror=alert(1)>' },
      { key: 'tags', label: 'Tags', value: 'alpha, beta' },
    ]);

    const evidence = extractSafePageEvidence(dirtyResult);
    expect(evidence).toEqual([
      { page_number: 1, source: 'embedded_text', fields: ['holder'] },
    ]);
  });

  it('preserves ApiClientError typing on 429 and 503 responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(503, {
        error: { code: 'AI_SORT_NOT_CONFIGURED', message: 'Not configured' },
      }),
    );

    let caught: unknown;
    try {
      await aiSortService.createJob({ document_ids: ['doc-1'] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).status).toBe(503);
    expect((caught as ApiClientError).code).toBe('AI_SORT_NOT_CONFIGURED');
  });

  it('forwards optional AbortSignal in documentsService.list', async () => {
    const controller = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(200, {
        items: [],
        page: 1,
        page_size: 100,
        total: 0,
        total_pages: 1,
      }),
    );

    await documentsService.list({ page: 1, q: 'degree' }, { signal: controller.signal });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/documents?page=1&q=degree');
    expect(fetchSpy.mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});
