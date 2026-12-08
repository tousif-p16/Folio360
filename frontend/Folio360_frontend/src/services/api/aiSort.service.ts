import { httpClient } from '@/services/http';
import type {
  AiSortBatchCreateRequest,
  AiSortConfirmBatchRequest,
  AiSortJobResponse,
  AiSortResultResponse,
  UUID,
} from '@/types/api';

/**
 * Owner-scoped AI Sort service (/api/v1/ai-sort/*).
 * Kept strictly separate from Stage 6 Document Analysis endpoints (/documents/{id}/analysis).
 */
export const aiSortService = {
  createJob(payload: AiSortBatchCreateRequest): Promise<AiSortJobResponse> {
    return httpClient.post<AiSortJobResponse>('/ai-sort/jobs', payload);
  },

  listJobs(signal?: AbortSignal): Promise<AiSortJobResponse[]> {
    return httpClient.get<AiSortJobResponse[]>('/ai-sort/jobs', { signal });
  },

  getJob(jobId: UUID, signal?: AbortSignal): Promise<AiSortJobResponse> {
    return httpClient.get<AiSortJobResponse>(`/ai-sort/jobs/${jobId}`, { signal });
  },

  cancelJob(jobId: UUID): Promise<AiSortJobResponse> {
    return httpClient.post<AiSortJobResponse>(`/ai-sort/jobs/${jobId}/cancel`, {});
  },

  getResult(documentId: UUID, signal?: AbortSignal): Promise<AiSortResultResponse> {
    return httpClient.get<AiSortResultResponse>(`/ai-sort/documents/${documentId}`, {
      signal,
    });
  },

  confirm(payload: AiSortConfirmBatchRequest): Promise<AiSortResultResponse[]> {
    return httpClient.post<AiSortResultResponse[]>('/ai-sort/confirm', payload);
  },
};
