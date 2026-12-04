import { describe, expect, it, vi, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthProvider } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { OverviewPage } from '@/features/overview/OverviewPage';
import { analyticsService, documentsService } from '@/services/api';

function stubOverviewData() {
  vi.spyOn(analyticsService, 'getDashboard').mockResolvedValue({
    first_name: 'Prajwal',
    slug: 'prajwal_dev',
    avatar_url: null,
    completeness: { percent: 75 },
    counts: {
      projects: 2,
      skills: 5,
      certificates: 1,
      experience: 1,
      documents: 1,
      pending_reviews: 0,
    },
    continue_items: [],
    recent_activity: [],
  });
  vi.spyOn(documentsService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 4,
    total_pages: 1,
  });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Not signed in' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Overview Dashboard Quick Actions', () => {
  it('renders exactly the four task-oriented Quick Actions with correct destinations and omits redundant sidebar links', async () => {
    stubOverviewData();

    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={['/workspace']}>
            <Routes>
              <Route path="/workspace" element={<OverviewPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );

    const heading = await screen.findByRole('heading', { name: 'Quick Actions' });
    const section = heading.closest('section')!;

    // Exactly 4 actions present
    const uploadBtn = within(section).getByRole('button', { name: 'Upload Document' });
    const createResumeLink = within(section).getByRole('link', { name: 'Create Resume' });
    const addProjectLink = within(section).getByRole('link', { name: 'Add Project' });
    const shareProfileLink = within(section).getByRole('link', { name: 'Share Profile' });

    expect(uploadBtn).toBeInTheDocument();
    expect(createResumeLink).toHaveAttribute('href', '/workspace/resumes');
    expect(addProjectLink).toHaveAttribute('href', '/workspace/projects?action=new');
    expect(shareProfileLink).toHaveAttribute('href', '/workspace/sharing');

    // Redundant sidebar items removed from Quick Actions
    for (const removed of [
      'Education',
      'Document Vault',
      'Projects',
      'Skills',
      'Certificates & Achievements',
      'Experience',
      'Profile Settings',
      'Generate Resume',
    ]) {
      expect(within(section).queryByRole('link', { name: removed })).not.toBeInTheDocument();
      expect(within(section).queryByRole('button', { name: removed })).not.toBeInTheDocument();
    }

    // Clicking Upload Document opens the existing DocumentUploadModal
    fireEvent.click(uploadBtn);
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });
});
