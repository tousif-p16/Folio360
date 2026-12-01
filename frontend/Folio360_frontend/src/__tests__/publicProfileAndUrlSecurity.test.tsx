import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { PublicProfilePage } from '@/features/profile/PublicProfilePage';
import type { PublicProfile } from '@/types/api';
import { sanitizeInternalRedirect, toSafeExternalUrl, toSafeMediaUrl } from '@/utils/urlSecurity';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderPublicProfile(slug: string) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[`/p/${slug}`]}>
          <Routes>
            <Route path="/p/:slug" element={<PublicProfilePage />} />
            <Route path="/login" element={<div>Login</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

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

  it('omits private contact fields, marks/CGPA, and documents on rendered public profile', async () => {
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
      interests: ['Systems'],
      sections: {
        education: [
          {
            institution: 'National Institute of Technology',
            degree: 'B.Tech Computer Science',
            start_year: 2022,
            end_year: 2026,
            achievements: ['Dean List'],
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

    const pageText = document.body.textContent ?? '';
    expect(pageText).not.toMatch(/cgpa/i);
    expect(pageText).not.toMatch(/sgpa/i);
    expect(pageText).not.toMatch(/marksheet/i);
    expect(pageText).not.toMatch(/\+91|\+1|@example\.edu/i);

    fireEvent.click(screen.getByRole('tab', { name: 'Education' }));
    await waitFor(() => {
      expect(screen.getByText('National Institute of Technology')).toBeInTheDocument();
    });
    expect(screen.getByText('B.Tech Computer Science')).toBeInTheDocument();

    const eduText = document.body.textContent ?? '';
    expect(eduText).not.toMatch(/cgpa/i);
    expect(eduText).not.toMatch(/percentage/i);
    expect(eduText).not.toMatch(/\.pdf/i);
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

    const assertNoUnsafeDomUrls = () => {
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
    };

    assertNoUnsafeDomUrls();
    expect(container.querySelector('a[href="https://github.com/alice-safe"]')).toBeInTheDocument();
    expect(container.querySelector('a[href="https://alice.safe.example/"]')).toBeInTheDocument();
    expect(screen.queryByText('EvilScript')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    await waitFor(() => {
      expect(screen.getByText('Hardened Portfolio')).toBeInTheDocument();
    });
    assertNoUnsafeDomUrls();
    expect(container.querySelector('a[href="https://demo.alice.safe.example/"]')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Certificates' }));
    await waitFor(() => {
      expect(screen.getByText('Security Cert')).toBeInTheDocument();
    });
    assertNoUnsafeDomUrls();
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
});
