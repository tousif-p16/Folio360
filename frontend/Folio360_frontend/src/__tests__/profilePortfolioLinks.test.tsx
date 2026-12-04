import { describe, expect, it, vi, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { ProfilePage } from '@/features/profile/ProfilePage';
import {
  achievementsService,
  authService,
  certificatesService,
  documentsService,
  educationService,
  experienceService,
  profileService,
  projectsService,
  skillsService,
} from '@/services/api';
import type { Profile, PublicSettings } from '@/types/api';

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    user_id: 'user-1',
    slug: 'prajwal_dev',
    public_url: '/@prajwal_dev',
    full_name: 'Prajwal Vasista',
    date_of_birth: '2003-06-15',
    headline: 'CS Undergraduate',
    bio: 'Building Folio360.',
    avatar_url: null,
    location: 'Bengaluru, IN',
    college: 'RVCE',
    department: 'CSE',
    academic_year: '4th Year',
    graduation_year: 2027,
    contact_email: 'prajwal@example.com',
    phone: '+91 9876543210',
    website: null,
    links: {
      linkedin: null,
      github: null,
      other: [],
    },
    interests: ['Systems'],
    current_activities: [],
    profile_completed: true,
    updated_at: '2026-12-04T10:00:00Z',
    ...overrides,
  };
}

const DEFAULT_VISIBILITY: PublicSettings = {
  public_enabled: true,
  discoverable: false,
  public_sections: {
    education: true,
    projects: true,
    skills: true,
    certificates: true,
    experience: true,
    achievements: true,
    academics_cgpa: false,
    show_photo: true,
    show_summary: true,
    show_github: true,
  },
  public_contact: {
    show_email: false,
    show_phone: false,
    show_location: false,
  },
};

function stubSupportingServices() {
  vi.spyOn(profileService, 'getVisibility').mockResolvedValue(DEFAULT_VISIBILITY);
  vi.spyOn(profileService, 'updateVisibility').mockResolvedValue(DEFAULT_VISIBILITY);
  vi.spyOn(profileService, 'getCompleteness').mockResolvedValue({
    percent: 85,
    items: [],
  });
  vi.spyOn(educationService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    total_pages: 1,
  });
  vi.spyOn(skillsService, 'listMySkills').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 100,
    total_pages: 1,
  });
  vi.spyOn(certificatesService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    total_pages: 1,
  });
  vi.spyOn(achievementsService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    total_pages: 1,
  });
  vi.spyOn(projectsService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    total_pages: 1,
  });
  vi.spyOn(documentsService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    total_pages: 1,
  });
  vi.spyOn(experienceService, 'list').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    page_size: 20,
    total_pages: 1,
  });
  vi.spyOn(authService, 'me').mockResolvedValue({
    id: 'user-1',
    email: 'prajwal@example.com',
    full_name: 'Prajwal Vasista',
    slug: 'prajwal_dev',
    avatar_url: null,
    email_verified: true,
    profile_completed: true,
    has_password: true,
    linked_providers: [],
    oauth_providers: [],
    created_at: '2026-12-01T00:00:00Z',
  });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Not signed in' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function renderProfilePage() {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={['/workspace/profile']}>
          <Routes>
            <Route path="/workspace/profile" element={<ProfilePage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Profile Portfolio Links — Editor & Overview', () => {
  it('renders Website, LinkedIn, GitHub, and multiple Additional Links safely in Profile Overview and omits invalid/empty links', async () => {
    stubSupportingServices();
    vi.spyOn(profileService, 'getMe').mockResolvedValue(
      makeProfile({
        website: 'https://prajwal.dev',
        links: {
          linkedin: 'https://linkedin.com/in/prajwal',
          github: 'https://github.com/prajwal',
          other: [
            { label: 'LeetCode', url: 'https://leetcode.com/u/prajwal' },
            { label: 'Research Blog', url: 'https://blog.prajwal.dev/posts/distributed-systems' },
            { label: 'Bad Script', url: 'javascript:alert(1)' },
            { label: '   ', url: 'https://empty-label.example.com' },
            { label: 'Empty URL', url: '   ' },
          ],
        },
      }),
    );

    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByText('Portfolio Links')).toBeInTheDocument();
    });

    const websiteLink = screen.getByRole('link', { name: 'Website' });
    expect(websiteLink).toHaveAttribute('href', 'https://prajwal.dev/');
    expect(websiteLink).toHaveAttribute('target', '_blank');
    expect(websiteLink).toHaveAttribute('rel', 'noopener noreferrer');

    const linkedinLink = screen.getByRole('link', { name: 'LinkedIn' });
    expect(linkedinLink).toHaveAttribute('href', 'https://linkedin.com/in/prajwal');
    expect(linkedinLink).toHaveAttribute('target', '_blank');
    expect(linkedinLink).toHaveAttribute('rel', 'noopener noreferrer');

    const githubLink = screen.getByRole('link', { name: 'GitHub' });
    expect(githubLink).toHaveAttribute('href', 'https://github.com/prajwal');
    expect(githubLink).toHaveAttribute('target', '_blank');
    expect(githubLink).toHaveAttribute('rel', 'noopener noreferrer');

    const leetcodeLink = screen.getByRole('link', { name: 'LeetCode' });
    expect(leetcodeLink).toHaveAttribute('href', 'https://leetcode.com/u/prajwal');
    expect(leetcodeLink).toHaveAttribute('target', '_blank');
    expect(leetcodeLink).toHaveAttribute('rel', 'noopener noreferrer');

    const blogLink = screen.getByRole('link', { name: 'Research Blog' });
    expect(blogLink).toHaveAttribute('href', 'https://blog.prajwal.dev/posts/distributed-systems');

    expect(screen.queryByRole('link', { name: 'Bad Script' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Empty URL' })).not.toBeInTheDocument();
  });

  it('saves Website, LinkedIn, GitHub, and multiple Additional Links, then persists on full reload and supports editing/deleting', async () => {
    stubSupportingServices();
    let persisted = makeProfile();

    vi.spyOn(profileService, 'getMe').mockImplementation(async () => persisted);
    const updateSpy = vi.spyOn(profileService, 'updateMe').mockImplementation(async (payload) => {
      persisted = makeProfile({
        ...persisted,
        ...payload,
        website: payload.website ?? null,
        links: {
          linkedin: payload.links?.linkedin ?? null,
          github: payload.links?.github ?? null,
          other: payload.links?.other ?? [],
        },
      });
      return persisted;
    });

    const firstRender = renderProfilePage();

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Your Personal & Professional Profile' }),
      ).toBeInTheDocument();
    });

    // Empty state does not show broken Portfolio Links section
    expect(screen.queryByText('Portfolio Links')).not.toBeInTheDocument();

    // Switch to editor
    fireEvent.click(screen.getByRole('button', { name: 'Edit Profile & Privacy' }));

    fireEvent.change(screen.getByPlaceholderText('https://yoursite.dev'), {
      target: { value: 'https://prajwal.dev' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://linkedin.com/in/...'), {
      target: { value: 'https://linkedin.com/in/prajwal' },
    });
    fireEvent.change(screen.getByPlaceholderText('https://github.com/...'), {
      target: { value: 'https://github.com/prajwal' },
    });

    // Add two additional links
    fireEvent.click(screen.getByRole('button', { name: /Add Link/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add Link/i }));

    const labelInputs = screen.getAllByPlaceholderText('Label (e.g., LeetCode)');
    const urlInputs = screen.getAllByPlaceholderText('https://...');

    fireEvent.change(labelInputs[0], { target: { value: 'LeetCode' } });
    fireEvent.change(urlInputs[0], { target: { value: 'https://leetcode.com/u/prajwal' } });
    fireEvent.change(labelInputs[1], { target: { value: 'Google Scholar' } });
    fireEvent.change(urlInputs[1], { target: { value: 'https://scholar.google.com/citations?user=abc' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Profile/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        website: 'https://prajwal.dev',
        links: {
          linkedin: 'https://linkedin.com/in/prajwal',
          github: 'https://github.com/prajwal',
          other: [
            { label: 'LeetCode', url: 'https://leetcode.com/u/prajwal' },
            { label: 'Google Scholar', url: 'https://scholar.google.com/citations?user=abc' },
          ],
        },
      }),
    );

    // Overview immediately displays all 5 links
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Website' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'LinkedIn' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'GitHub' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'LeetCode' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Google Scholar' })).toBeInTheDocument();
    });

    // Simulate full page refresh (unmount & remount reading from getMe())
    firstRender.unmount();
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute('href', 'https://prajwal.dev/');
      expect(screen.getByRole('link', { name: 'LinkedIn' })).toHaveAttribute('href', 'https://linkedin.com/in/prajwal');
      expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', 'https://github.com/prajwal');
      expect(screen.getByRole('link', { name: 'LeetCode' })).toHaveAttribute('href', 'https://leetcode.com/u/prajwal');
      expect(screen.getByRole('link', { name: 'Google Scholar' })).toHaveAttribute(
        'href',
        'https://scholar.google.com/citations?user=abc',
      );
    });

    // Edit and delete: clear LinkedIn and remove first additional link
    fireEvent.click(screen.getByRole('button', { name: 'Edit Profile & Privacy' }));
    fireEvent.change(screen.getByPlaceholderText('https://linkedin.com/in/...'), {
      target: { value: '' },
    });
    const removeButtons = screen.getAllByTitle('Remove link');
    fireEvent.click(removeButtons[0]);

    fireEvent.click(screen.getByRole('button', { name: /Save Profile/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(2);
    });

    expect(updateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        website: 'https://prajwal.dev',
        links: {
          linkedin: null,
          github: 'https://github.com/prajwal',
          other: [
            { label: 'Google Scholar', url: 'https://scholar.google.com/citations?user=abc' },
          ],
        },
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'LinkedIn' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'LeetCode' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Website' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'GitHub' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Google Scholar' })).toBeInTheDocument();
    });
  }, 15000);

  it('shows a validation error instead of silently dropping an incomplete additional link', async () => {
    stubSupportingServices();
    vi.spyOn(profileService, 'getMe').mockResolvedValue(makeProfile());
    const updateSpy = vi.spyOn(profileService, 'updateMe');

    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Edit Profile & Privacy' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit Profile & Privacy' }));
    fireEvent.click(screen.getByRole('button', { name: /Add Link/i }));

    fireEvent.change(screen.getByPlaceholderText('https://...'), {
      target: { value: 'https://kaggle.com/prajwal' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Profile/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Please provide a label for additional link "https:\/\/kaggle\.com\/prajwal"\./),
      ).toBeInTheDocument();
    });
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
