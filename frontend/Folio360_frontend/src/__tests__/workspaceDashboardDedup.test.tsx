import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
import { AuthProvider } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { OverviewPage } from '@/features/overview/OverviewPage';
import { WorkspaceLayout } from '@/layouts/WorkspaceLayout';
import type { CurrentUser, DashboardSummary } from '@/types/api';

const TEST_USER: CurrentUser = {
  id: '77777777-7777-7777-7777-777777777777',
  email: 'perf@example.edu',
  email_verified: true,
  full_name: 'Perf User',
  slug: 'perf-user',
  avatar_url: null,
  has_password: true,
  linked_providers: [],
  profile_completed: true,
  created_at: '2026-01-01T00:00:00Z',
};

const MOCK_DASHBOARD: DashboardSummary = {
  first_name: 'Perf',
  slug: 'perf-user',
  avatar_url: null,
  completeness: { percent: 80 },
  continue_items: [],
  counts: {
    projects: 2,
    skills: 5,
    certificates: 1,
    experience: 1,
    documents: 3,
    pending_reviews: 0,
  },
  recent_activity: [],
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Workspace Dashboard Request Deduplication', () => {
  it('fetches /analytics/dashboard exactly once when rendering WorkspaceLayout + OverviewPage', async () => {
    let dashboardCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          access_token: 'bench-jwt',
          token_type: 'bearer',
          expires_in: 900,
        });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, TEST_USER);
      }
      if (url.endsWith('/analytics/dashboard')) {
        dashboardCalls += 1;
        return jsonResponse(200, MOCK_DASHBOARD);
      }
      if (url.includes('/documents?')) {
        return jsonResponse(200, { items: [], page: 1, page_size: 4, total: 0, total_pages: 0 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={['/workspace']}>
            <Routes>
              <Route path="/workspace" element={<WorkspaceLayout />}>
                <Route index element={<OverviewPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Continue building your digital identity\./i)).toBeInTheDocument();
    });
    expect(dashboardCalls).toBe(1);
  });
});
