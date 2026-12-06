import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuthProvider } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { PublicProfilePage } from '@/features/profile/PublicProfilePage';
import { resolvePublicProfileSections } from '@/features/profile/public/resolvePublicProfileSections';
import type { PublicProfile } from '@/types/api';
import { sanitizeInternalRedirect, toSafeExternalUrl, toSafeMediaUrl } from '@/utils/urlSecurity';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderPublicProfile(slug: string, initialPath?: string) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialPath ?? `/u/${slug}`]}>
          <Routes>
            <Route path="/u/:slug" element={<PublicProfilePage />} />
            <Route path="/:handle" element={<PublicProfilePage />} />
            <Route path="/workspace" element={<div>Overview Dashboard</div>} />
            <Route path="/workspace/profile" element={<div>Profile Editor</div>} />
            <Route path="/login" element={<div>Login</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('URL Sanitization & Public Profile Privacy Security', () => {
  it('blocks javascript:, data:, vbscript:, control-char, credentialed, and open-redirect URLs', () => {
    expect(toSafeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(toSafeExternalUrl('  JaVaScRiPt:alert(document.cookie)')).toBeNull();
    expect(toSafeExternalUrl('jav\nascript:alert(1)')).toBeNull();
    expect(toSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(toSafeExternalUrl('vbscript:msgbox(1)')).toBeNull();
    expect(toSafeExternalUrl('https://user:secret@example.com')).toBeNull();
    expect(toSafeExternalUrl('ftp://files.example.com/a')).toBeNull();
    expect(toSafeExternalUrl('https://github.com/alice')).toBe('https://github.com/alice');

    expect(toSafeExternalUrl('data:image/png;base64,AAAA')).toBeNull();
    expect(toSafeMediaUrl('javascript:alert(1)')).toBeNull();
    expect(toSafeMediaUrl('data:text/html,<svg onload=alert(1)>')).toBeNull();
    expect(toSafeMediaUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBeNull();
    expect(toSafeMediaUrl('/api/v1/public/avatars/alice.jpg')).toBe('/api/v1/public/avatars/alice.jpg');
    expect(toSafeMediaUrl('https://cdn.example.edu/avatar.webp')).toBe('https://cdn.example.edu/avatar.webp');

    expect(sanitizeInternalRedirect('https://evil.example/steal')).toBe('/workspace');
    expect(sanitizeInternalRedirect('//evil.example/steal')).toBe('/workspace');
    expect(sanitizeInternalRedirect('/\\evil.example')).toBe('/workspace');
    expect(sanitizeInternalRedirect('javascript:alert(1)')).toBe('/workspace');
    expect(sanitizeInternalRedirect('/projects?tab=all#featured')).toBe('/projects?tab=all#featured');
  });

  it('omits private contact fields, marks/CGPA, interests, and education document chips on rendered public profile', async () => {
    const cleanPublicProfile: PublicProfile = {
      slug: 'alice-private-defaults',
      full_name: 'Alice Student',
      headline: 'CS Undergraduate',
      bio: 'Building distributed systems.',
      avatar_url: null,
      links: {
        linkedin: 'https://linkedin.com/in/alice',
        other: [],
      },
      interests: ['HiddenInterestTag', 'Cryptography'],
      sections: {
        education: [
          {
            institution: 'National Institute of Technology',
            degree: 'B.Tech Computer Science',
            start_year: 2022,
            end_year: 2026,
            achievements: ['Dean List'],
            documents: [
              {
                id: 'doc-1',
                title: 'Confidential_Marksheet.pdf',
                category: 'marksheet',
                mime_type: 'application/pdf',
              },
            ],
          },
        ],
        education_documents: [
          {
            id: 'doc-2',
            title: 'Private_Transcript_Sem6.pdf',
            category: 'marksheet',
            mime_type: 'application/pdf',
          },
        ],
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous visitor' } });
      }
      if (url.endsWith('/public/profiles/alice-private-defaults')) {
        return jsonResponse(200, cleanPublicProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderPublicProfile('alice-private-defaults');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alice Student' })).toBeInTheDocument();
    });

    // Vertically scrolling layout renders About and Education directly without tabs
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByText('National Institute of Technology')).toBeInTheDocument();
    expect(screen.getByText('B.Tech Computer Science')).toBeInTheDocument();
    expect(screen.getByText('Building distributed systems.')).toBeInTheDocument();

    const pageText = document.body.textContent ?? '';
    expect(pageText).not.toMatch(/cgpa/i);
    expect(pageText).not.toMatch(/sgpa/i);
    expect(pageText).not.toMatch(/percentage/i);
    expect(pageText).not.toMatch(/marksheet/i);
    expect(pageText).not.toMatch(/Private_Transcript_Sem6/i);
    expect(pageText).not.toMatch(/\.pdf/i);
    expect(pageText).not.toMatch(/HiddenInterestTag/i);
    expect(pageText).not.toMatch(/\+91|\+1|@example\.edu/i);
  });

  it('never mounts javascript: or data: URLs onto anchor href or image src attributes', async () => {
    const hostilePayloadProfile: PublicProfile = {
      slug: 'alice-xss-test',
      full_name: 'Alice Hardened',
      headline: 'Security Engineer',
      bio: 'Bio text',
      avatar_url: 'data:text/html,<script>alert(1)</script>',
      links: {
        linkedin: 'javascript:alert("linkedin")',
        github: 'https://github.com/alice-safe',
        website: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
        other: [
          { label: 'EvilScript', url: 'javascript:void(0)' },
          { label: 'TrustedBlog', url: 'https://alice.safe.example' },
        ],
      },
      interests: [],
      sections: {
        projects: [
          {
            title: 'Hardened Portfolio',
            summary: 'Audited web app',
            category: 'web',
            technologies: ['React'],
            images: [
              { url: 'javascript:alert("img")', alt: 'malicious' },
              { url: 'data:text/html,<svg onload=alert(1)>', alt: 'malicious2' },
            ],
            github_url: 'javascript:alert("repo")',
            live_url: 'https://demo.alice.safe.example',
            featured: true,
          },
        ],
        certificates: [
          {
            name: 'Security Cert',
            issuer: 'Trusted Org',
            verification_url: 'javascript:alert("cert")',
            verification_status: 'link_provided',
            featured: true,
          },
        ],
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/alice-xss-test')) {
        return jsonResponse(200, hostilePayloadProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { container } = renderPublicProfile('alice-xss-test');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alice Hardened' })).toBeInTheDocument();
    });

    const anchors = Array.from(container.querySelectorAll('a'));
    for (const anchor of anchors) {
      const href = anchor.getAttribute('href') ?? '';
      expect(href).not.toMatch(/^\s*(javascript|data|vbscript):/i);
    }
    const images = Array.from(container.querySelectorAll('img'));
    for (const img of images) {
      const src = img.getAttribute('src') ?? '';
      expect(src).not.toMatch(/^\s*(javascript|data|vbscript):/i);
    }

    expect(container.querySelector('a[href="https://github.com/alice-safe"]')).toBeInTheDocument();
    expect(container.querySelector('a[href="https://alice.safe.example/"]')).toBeInTheDocument();
    expect(container.querySelector('a[href="https://demo.alice.safe.example/"]')).toBeInTheDocument();
    expect(screen.queryByText('EvilScript')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hardened Portfolio' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Security Cert' })).toBeInTheDocument();
  });

  it('omits empty sections, hides headline and bio when show_summary is off, and renders no filler', async () => {
    const minimalProfile: PublicProfile = {
      slug: 'dr-minimal',
      full_name: 'Dr. Priya Nair',
      headline: null,
      bio: null,
      avatar_url: null,
      links: { other: [] },
      interests: ['Clinical Trials'],
      sections: {
        education: [],
        projects: [],
        skills: [],
        certificates: [],
        experience: [],
        achievements: [],
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/dr-minimal')) {
        return jsonResponse(200, minimalProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderPublicProfile('dr-minimal', '/@dr-minimal');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Dr. Priya Nair' })).toBeInTheDocument();
    });

    expect(screen.queryByRole('navigation', { name: 'Profile sections' })).not.toBeInTheDocument();
    expect(screen.queryByText(/No biography provided/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/No public/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'About' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Experience' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Projects' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Skills & Expertise' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Education' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Contact & Links' })).not.toBeInTheDocument();
    expect(screen.queryByText('Clinical Trials')).not.toBeInTheDocument();
  });

  it('renders dynamic anchor navigation, grouped skills, publications, and credentials for rich profiles', async () => {
    const richProfile: PublicProfile = {
      slug: 'dr-elena-rostova',
      full_name: 'Dr. Elena Rostova',
      headline: 'Clinical Researcher & Educator',
      bio: 'Investigating translational immunology and mentoring graduate cohorts.',
      avatar_url: null,
      location: 'Boston, MA',
      contact_email: 'elena@institute.example',
      links: {
        linkedin: 'https://linkedin.com/in/elena-rostova',
        website: 'https://rostova-lab.example',
        other: [{ label: 'ORCID', url: 'https://orcid.org/0000-0001-2345-6789' }],
      },
      interests: ['ShouldNotRender'],
      sections: {
        experience: [
          {
            type: 'research',
            organization: 'Harbor Medical Institute',
            role: 'Principal Investigator',
            location: 'Boston, MA',
            is_remote: false,
            start_date: '2021-06-01',
            end_date: null,
            is_current: true,
            description: 'Leading clinical research studies.',
            highlights: ['Published 4 peer-reviewed studies'],
            skills: ['Biostatistics'],
            featured: true,
          },
        ],
        skills: [
          { name: 'Biostatistics', category: 'technical', proficiency: 'expert' },
          { name: 'RStudio', category: 'tool', proficiency: 'advanced' },
          { name: 'Mentorship', category: 'soft', proficiency: null },
        ],
        certificates: [
          {
            name: 'Good Clinical Practice',
            issuer: 'NIH',
            category: 'professional',
            issue_date: '2023-03-01',
            verification_status: 'issuer_verified',
            featured: true,
          },
        ],
        achievements: [
          {
            title: 'Adaptive Immune Signatures in Cohort Studies',
            category: 'publication',
            organization: 'Journal of Clinical Immunology',
            date: '2024-02-15',
            description: 'Lead author on multi-center biomarker study.',
            featured: true,
          },
          {
            title: 'Excellence in Graduate Teaching Award',
            category: 'award',
            organization: 'Harbor Medical Institute',
            date: '2023-11-01',
          },
        ],
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/dr-elena-rostova')) {
        return jsonResponse(200, richProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderPublicProfile('dr-elena-rostova');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Dr. Elena Rostova' })).toBeInTheDocument();
    });

    const nav = screen.getByRole('navigation', { name: 'Profile sections' });
    expect(within(nav).getByRole('link', { name: /About/i })).toHaveAttribute('href', '#about');
    expect(within(nav).getByRole('link', { name: /Experience/i })).toHaveAttribute('href', '#experience');
    expect(within(nav).getByRole('link', { name: /Skills/i })).toHaveAttribute('href', '#skills');
    expect(within(nav).getByRole('link', { name: /Publications/i })).toHaveAttribute('href', '#publications');
    expect(within(nav).getByRole('link', { name: /Credentials/i })).toHaveAttribute('href', '#credentials');
    expect(within(nav).getByRole('link', { name: /Contact/i })).toHaveAttribute('href', '#contact');
    // Projects & Education were omitted because they had no data
    expect(within(nav).queryByRole('link', { name: /Projects/i })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: /Education/i })).not.toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'Research & Publications' })).toBeInTheDocument();
    expect(screen.getByText('Adaptive Immune Signatures in Cohort Studies')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Credentials & Distinctions' })).toBeInTheDocument();
    expect(screen.getByText('Good Clinical Practice')).toBeInTheDocument();
    expect(screen.getByText('Excellence in Graduate Teaching Award')).toBeInTheDocument();
    expect(screen.getByText('Domain & Technical Expertise')).toBeInTheDocument();
    expect(screen.getByText('Tools, Software & Equipment')).toBeInTheDocument();
    expect(screen.getByText('Workplace & Soft Skills')).toBeInTheDocument();
    expect(screen.queryByText('ShouldNotRender')).not.toBeInTheDocument();
  });

  it('shows unavailable privacy screen when backend returns 404 for private profile', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/hidden-user')) {
        return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Profile not found' } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderPublicProfile('hidden-user');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Profile unavailable' })).toBeInTheDocument();
    });
    expect(
      screen.getByText(/This Folio360 public profile is disabled or does not exist/i),
    ).toBeInTheDocument();
  });

  it('resolvePublicProfileSections filters empty arrays and separates publications cleanly', () => {
    const resolved = resolvePublicProfileSections({
      slug: 'empty-check',
      full_name: 'Empty Check',
      headline: '   ',
      bio: '   ',
      avatar_url: null,
      links: {
        linkedin: 'javascript:alert(1)',
        github: null,
        website: null,
        other: [{ label: 'Bad', url: 'data:text/html,hi' }],
      },
      interests: ['Ignored'],
      sections: {
        education: [],
        projects: [],
        skills: [],
        certificates: [],
        experience: [],
        achievements: [],
      },
    });

    expect(resolved.headline).toBeNull();
    expect(resolved.bio).toBeNull();
    expect(resolved.hasContactSection).toBe(false);
    expect(resolved.navSections).toEqual([]);
    expect(resolved.currentActivities).toEqual([]);
  });

  it('renders public profile photo when present and falls back gracefully on broken image error', async () => {
    const profileWithPhoto: PublicProfile = {
      slug: 'maya-portrait',
      full_name: 'Maya Lin',
      headline: 'Architectural Designer',
      bio: null,
      avatar_url: 'https://cdn.example.edu/avatars/maya.webp',
      links: { other: [] },
      interests: [],
      sections: {},
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/maya-portrait')) {
        return jsonResponse(200, profileWithPhoto);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderPublicProfile('maya-portrait');

    const img = await screen.findByRole('img', { name: 'Maya Lin portrait' });
    expect(img).toHaveAttribute('src', 'https://cdn.example.edu/avatars/maya.webp');
    expect(screen.queryByTestId('hero-visual-fallback')).not.toBeInTheDocument();

    // Simulate broken image -> should fall back to animated artwork and remove <img>
    fireEvent.error(img);
    await waitFor(() => {
      expect(screen.getByTestId('hero-visual-fallback')).toBeInTheDocument();
    });
    expect(screen.queryByRole('img', { name: 'Maya Lin portrait' })).not.toBeInTheDocument();
  });

  it('renders animated visual fallback without mounting an <img> when avatar_url is null (e.g. show_photo=false)', async () => {
    const hiddenPhotoProfile: PublicProfile = {
      slug: 'hidden-photo-user',
      full_name: 'Sam Rivera',
      headline: 'Product Strategist',
      bio: null,
      avatar_url: null,
      links: { other: [] },
      interests: [],
      sections: {},
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/hidden-photo-user')) {
        return jsonResponse(200, hiddenPhotoProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { container } = renderPublicProfile('hidden-photo-user');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sam Rivera' })).toBeInTheDocument();
    });
    expect(screen.getByTestId('hero-visual-fallback')).toBeInTheDocument();
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });

  it('shows Back to Overview and Edit Profile only to the authenticated owner and navigates to /workspace', async () => {
    const ownerProfile: PublicProfile = {
      slug: 'owner-alice',
      full_name: 'Alice Owner',
      headline: 'Staff Engineer',
      bio: null,
      avatar_url: null,
      links: { other: [] },
      interests: [],
      sections: {},
    };

    const otherProfile: PublicProfile = {
      slug: 'someone-else',
      full_name: 'Bob VisitorTarget',
      headline: 'Researcher',
      bio: null,
      avatar_url: null,
      links: { other: [] },
      interests: [],
      sections: {},
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          access_token: 'mock-access-token',
          token_type: 'bearer',
          expires_in: 900,
        });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          id: 'user-owner-1',
          email: 'alice@example.com',
          email_verified: true,
          full_name: 'Alice Owner',
          slug: 'owner-alice',
          avatar_url: null,
          has_password: true,
          linked_providers: [],
          profile_completed: true,
          created_at: '2026-01-01T00:00:00Z',
        });
      }
      if (url.endsWith('/public/profiles/owner-alice')) {
        return jsonResponse(200, ownerProfile);
      }
      if (url.endsWith('/public/profiles/someone-else')) {
        return jsonResponse(200, otherProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    // 1. Authenticated owner viewing someone else's profile must NOT see owner-only controls
    const { unmount } = renderPublicProfile('someone-else', '/@someone-else');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Bob VisitorTarget' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: /Back to Overview/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Edit Profile/i })).not.toBeInTheDocument();
    unmount();

    // 2. Authenticated owner viewing their own profile sees both controls and navigates to /workspace
    renderPublicProfile('owner-alice', '/@owner-alice');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alice Owner' })).toBeInTheDocument();
    });

    const backLink = screen.getByRole('link', { name: /Back to Overview/i });
    const editLink = screen.getByRole('link', { name: /Edit Profile/i });
    expect(backLink).toHaveAttribute('href', '/workspace');
    expect(editLink).toHaveAttribute('href', '/workspace/profile');

    fireEvent.click(backLink);
    await waitFor(() => {
      expect(screen.getByText('Overview Dashboard')).toBeInTheDocument();
    });
  });

  it('navigates to Edit Profile (/workspace/profile) when owner clicks Edit Profile', async () => {
    const ownerProfile: PublicProfile = {
      slug: 'owner-edit-check',
      full_name: 'Alice Editor',
      headline: null,
      bio: null,
      avatar_url: null,
      links: { other: [] },
      interests: [],
      sections: {},
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          access_token: 'mock-access-token',
          token_type: 'bearer',
          expires_in: 900,
        });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          id: 'user-owner-2',
          email: 'alice2@example.com',
          email_verified: true,
          full_name: 'Alice Editor',
          slug: 'owner-edit-check',
          avatar_url: null,
          has_password: true,
          linked_providers: [],
          profile_completed: true,
          created_at: '2026-01-01T00:00:00Z',
        });
      }
      if (url.endsWith('/public/profiles/owner-edit-check')) {
        return jsonResponse(200, ownerProfile);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderPublicProfile('owner-edit-check', '/@owner-edit-check');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Alice Editor' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('link', { name: /Edit Profile/i }));
    await waitFor(() => {
      expect(screen.getByText('Profile Editor')).toBeInTheDocument();
    });
  });

  it('renders public Current Activities with optional descriptions and omits section when empty or hidden', async () => {
    const profileWithActivities: PublicProfile = {
      slug: 'active-student',
      full_name: 'Aarav Sharma',
      headline: 'CS Student',
      bio: 'Exploring systems programming.',
      avatar_url: null,
      links: { other: [] },
      interests: [],
      current_activities: [
        { key: 'studying', description: 'Pursuing B.Tech in Computer Science' },
        { key: 'interning', description: 'Backend Engineering Intern' },
        { key: 'job_seeking', description: null },
        { key: 'other', label: 'Open Source Maintainer', description: 'Maintaining CLI tools' },
      ],
      sections: {},
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Anonymous' } });
      }
      if (url.endsWith('/public/profiles/active-student')) {
        return jsonResponse(200, profileWithActivities);
      }
      if (url.endsWith('/public/profiles/hidden-activities')) {
        return jsonResponse(200, {
          ...profileWithActivities,
          slug: 'hidden-activities',
          current_activities: [],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { unmount } = renderPublicProfile('active-student', '/@active-student');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: "What I'm Doing" })).toBeInTheDocument();
    });

    const nav = screen.getByRole('navigation', { name: 'Profile sections' });
    expect(within(nav).getByRole('link', { name: /Current Focus/i })).toHaveAttribute(
      'href',
      '#current_focus',
    );
    expect(screen.getByText('Studying')).toBeInTheDocument();
    expect(screen.getByText('Pursuing B.Tech in Computer Science')).toBeInTheDocument();
    expect(screen.getByText('Interning')).toBeInTheDocument();
    expect(screen.getByText('Backend Engineering Intern')).toBeInTheDocument();
    expect(screen.getByText('Job Seeking')).toBeInTheDocument();
    expect(screen.getByText('Open Source Maintainer')).toBeInTheDocument();
    expect(screen.getByText('Maintaining CLI tools')).toBeInTheDocument();
    unmount();

    // When hidden/empty, section is omitted completely
    renderPublicProfile('hidden-activities', '/@hidden-activities');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Aarav Sharma' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { name: "What I'm Doing" })).not.toBeInTheDocument();
    expect(screen.queryByText('Pursuing B.Tech in Computer Science')).not.toBeInTheDocument();
  });

  it('shows owner actions via server is_owner even when user.slug is missing, and hides them when navigating to another profile', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          access_token: 'mock-access-token',
          token_type: 'bearer',
          expires_in: 900,
        });
      }
      if (url.endsWith('/auth/me')) {
        // Simulate session where slug is missing/stale on client user object
        return jsonResponse(200, {
          id: 'user-affected-1',
          email: 'affected@example.com',
          email_verified: true,
          full_name: 'Affected Owner',
          slug: '',
          avatar_url: null,
          has_password: false,
          linked_providers: ['google'],
          profile_completed: true,
          created_at: '2026-01-01T00:00:00Z',
        });
      }
      if (url.endsWith('/public/profiles/affected-slug')) {
        return jsonResponse(200, {
          slug: 'affected-slug',
          is_owner: true,
          full_name: 'Affected Owner',
          headline: 'Engineer',
          bio: null,
          avatar_url: null,
          links: { other: [] },
          interests: [],
          sections: {},
        });
      }
      if (url.endsWith('/public/profiles/other-slug')) {
        return jsonResponse(200, {
          slug: 'other-slug',
          is_owner: false,
          full_name: 'Other Person',
          headline: 'Designer',
          bio: null,
          avatar_url: null,
          links: { other: [] },
          interests: [],
          sections: {},
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    // 1. Affected account viewing own profile -> both owner buttons appear despite empty user.slug
    const { unmount } = renderPublicProfile('affected-slug', '/@affected-slug');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Affected Owner' })).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /Back to Overview/i })).toHaveAttribute('href', '/workspace');
    expect(screen.getByRole('link', { name: /Edit Profile/i })).toHaveAttribute('href', '/workspace/profile');
    unmount();

    // 2. Same authenticated account viewing another user's profile -> neither button appears
    renderPublicProfile('other-slug', '/@other-slug');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Other Person' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: /Back to Overview/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Edit Profile/i })).not.toBeInTheDocument();
  });
});
