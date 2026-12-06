import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrandCanvas } from '@/design/strands/StrandCanvas';
import { ThemeProvider } from '@/design/theme';
import { PublicProfilePage } from '@/features/profile/PublicProfilePage';
import { ResumesPage } from '@/features/resumes/ResumesPage';
import { ApiClientError } from '@/services/http';
import type { PublicProfile, Resume } from '@/types/api';

const mockAuthState = vi.hoisted(() => ({
  user: null as { id: string; slug: string; email: string } | null,
  isAuthenticated: false,
  isInitializing: true,
}));

const mockPublicGetProfile = vi.hoisted(() => vi.fn());
const mockResumesList = vi.hoisted(() => vi.fn());
const mockResumesTemplates = vi.hoisted(() => vi.fn());
const mockResumesGet = vi.hoisted(() => vi.fn());
const mockResumeEditorRender = vi.hoisted(() => vi.fn());

vi.mock('@/app/AuthContext', () => ({
  useAuth: () => mockAuthState,
}));

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    publicService: {
      ...actual.publicService,
      getProfile: mockPublicGetProfile,
    },
    resumesService: {
      ...actual.resumesService,
      list: mockResumesList,
      listTemplates: mockResumesTemplates,
      get: mockResumesGet,
    },
    profileService: {
      ...actual.profileService,
      getMe: vi.fn().mockResolvedValue(null),
    },
    educationService: {
      ...actual.educationService,
      list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 }),
    },
    projectsService: {
      ...actual.projectsService,
      list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 }),
    },
    skillsService: {
      ...actual.skillsService,
      listMySkills: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 }),
    },
    experienceService: {
      ...actual.experienceService,
      list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 }),
    },
    certificatesService: {
      ...actual.certificatesService,
      list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 }),
    },
    achievementsService: {
      ...actual.achievementsService,
      list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, total_pages: 1 }),
    },
  };
});

vi.mock('@/features/resumes/ResumeEditor', () => ({
  ResumeEditor: (props: { initialResume: Resume }) => {
    mockResumeEditorRender(props.initialResume.id);
    return <div data-testid="lazy-resume-editor">Editor: {props.initialResume.title}</div>;
  },
}));

function buildProfile(overrides: Partial<PublicProfile> = {}): PublicProfile {
  return {
    slug: 'ada_lovelace',
    full_name: 'Ada Lovelace',
    headline: 'Analytical Engine Architect',
    bio: 'Computing pioneer.',
    location: undefined,
    college: null,
    department: null,
    academic_year: null,
    graduation_year: null,
    contact_email: undefined,
    phone: undefined,
    links: { other: [] },
    avatar_url: null,
    interests: [],
    current_activities: [],
    is_owner: false,
    sections: {
      education: [],
      projects: [],
      skills: [],
      certificates: [],
      achievements: [],
      experience: [],
      academics: undefined,
      education_documents: [],
    },
    ...overrides,
  };
}

describe('Stage 2A Frontend Performance Regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = null;
    mockAuthState.isAuthenticated = false;
    mockAuthState.isInitializing = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('PublicProfilePage fetches immediately while AuthContext isInitializing and reconciles owner controls once auth finishes', async () => {
    mockPublicGetProfile
      .mockResolvedValueOnce(buildProfile({ is_owner: false }))
      .mockResolvedValueOnce(buildProfile({ is_owner: true }));

    const { rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/@ada_lovelace']}>
          <Routes>
            <Route path="/:handle" element={<PublicProfilePage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    // Must fetch and render immediately without waiting for isInitializing=false
    await waitFor(() => {
      expect(mockPublicGetProfile).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.queryByText('Edit Profile')).not.toBeInTheDocument();

    // Auth finishes with authenticated owner -> reconciles owner actions
    mockAuthState.isInitializing = false;
    mockAuthState.isAuthenticated = true;
    mockAuthState.user = { id: 'owner-1', slug: 'ada_lovelace', email: 'ada@example.com' };

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/@ada_lovelace']}>
          <Routes>
            <Route path="/:handle" element={<PublicProfilePage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(mockPublicGetProfile).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('Edit Profile')).toBeInTheDocument();
    expect(screen.getByText('Back to Overview')).toBeInTheDocument();
  });

  it('PublicProfilePage avoids flashing 404 for a disabled profile while auth is still initializing, then loads owner preview', async () => {
    mockPublicGetProfile
      .mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Profile not found.'))
      .mockResolvedValueOnce(buildProfile({ is_owner: true }));

    const { rerender } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/@ada_lovelace']}>
          <Routes>
            <Route path="/:handle" element={<PublicProfilePage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(mockPublicGetProfile).toHaveBeenCalledTimes(1);
    });
    // Still initializing -> must show loading state, NOT premature 404
    expect(screen.queryByText('Profile unavailable')).not.toBeInTheDocument();

    // Auth finishes as owner -> re-fetches with auth and shows preview
    mockAuthState.isInitializing = false;
    mockAuthState.isAuthenticated = true;
    mockAuthState.user = { id: 'owner-1', slug: 'ada_lovelace', email: 'ada@example.com' };

    rerender(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/@ada_lovelace']}>
          <Routes>
            <Route path="/:handle" element={<PublicProfilePage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('Edit Profile')).toBeInTheDocument();
  });

  it('StrandCanvas pauses rAF when offscreen or tab hidden, resumes when visible, cleans up on unmount, and skips rAF when animated=false', () => {
    let ioCallback: ((entries: Partial<IntersectionObserverEntry>[]) => void) | null = null;
    const disconnectIO = vi.fn();

    class MockIntersectionObserver {
      constructor(cb: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {
        disconnectIO();
      }
    }

    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 101);
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    // 1. Static mode (used on project cards) schedules zero rAF loops
    const { unmount: unmountStatic } = render(
      <StrandCanvas variant="dashboard-card" animated={false} interactive={false} />,
    );
    expect(rafSpy).not.toHaveBeenCalled();
    unmountStatic();

    // 2. Animated mode starts rAF, pauses on IntersectionObserver false, resumes on true, pauses on tab hidden
    const { unmount } = render(<StrandCanvas variant="hero" />);
    expect(rafSpy).toHaveBeenCalledTimes(1);

    act(() => {
      ioCallback?.([{ isIntersecting: false }]);
    });
    expect(cancelSpy).toHaveBeenCalledWith(101);

    act(() => {
      ioCallback?.([{ isIntersecting: true }]);
    });
    expect(rafSpy).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(cancelSpy).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(rafSpy).toHaveBeenCalledTimes(3);

    unmount();
    expect(disconnectIO).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledTimes(3);

    vi.unstubAllGlobals();
  });

  it('ResumesPage renders list view without mounting ResumeEditor and lazy-loads ResumeEditor when opening a resume', async () => {
    const sampleResume: Resume = {
      id: 'res-1',
      title: 'Systems Engineer Resume',
      target_role: 'Backend Engineer',
      status: 'draft',
      mode: 'standard',
      template_id: 'tpl-classic',
      personal: {
        show_email: true,
        show_phone: false,
        show_location: true,
        show_links: ['github'],
      },
      sections: [],
      custom_sections: [],
      overrides: {},
      content: {
        education: [],
        skills: [],
        projects: [],
        experience: [],
        certificates: [],
        achievements: [],
        leadership: [],
        publications: [],
      },
      last_pdf_at: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };

    mockResumesList.mockResolvedValue({
      items: [
        {
          id: sampleResume.id,
          title: sampleResume.title,
          target_role: sampleResume.target_role,
          status: sampleResume.status,
          mode: sampleResume.mode,
          template_id: sampleResume.template_id,
          last_pdf_at: sampleResume.last_pdf_at,
          updated_at: sampleResume.updated_at,
        },
      ],
      total: 1,
      page: 1,
      page_size: 20,
      total_pages: 1,
    });
    mockResumesTemplates.mockResolvedValue({ items: [] });
    mockResumesGet.mockResolvedValue(sampleResume);

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/workspace/resumes']}>
          <ResumesPage />
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Systems Engineer Resume' }),
    ).toBeInTheDocument();
    expect(mockResumeEditorRender).not.toHaveBeenCalled();

    const openBtn = screen.getByRole('button', { name: /continue editing/i });
    fireEvent.click(openBtn);

    expect(await screen.findByTestId('lazy-resume-editor')).toBeInTheDocument();
    expect(mockResumeEditorRender).toHaveBeenCalledWith('res-1');
  });
});
