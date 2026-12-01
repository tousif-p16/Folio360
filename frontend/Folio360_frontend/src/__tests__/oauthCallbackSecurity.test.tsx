import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { OAuthCallbackPage } from '@/features/auth/OAuthCallbackPage';
import { prepareOAuthStartUrl } from '@/services/api/oauth';
import { tokenStore } from '@/services/http';
import type { CurrentUser } from '@/types/api';

const OAUTH_USER: CurrentUser = {
  id: '33333333-3333-3333-3333-333333333333',
  email: 'oauth.user@example.edu',
  email_verified: true,
  full_name: 'OAuth User',
  slug: 'oauth-user',
  avatar_url: null,
  has_password: false,
  linked_providers: ['google'],
  profile_completed: true,
  created_at: '2026-01-01T00:00:00Z',
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function AuthBootGate({ children }: { children: React.ReactNode }) {
  const { isInitializing } = useAuth();
  if (isInitializing) return <div>Booting session...</div>;
  return <>{children}</>;
}

function renderOAuthCallback(initialEntry: string) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <AuthBootGate>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route path="/auth/callback" element={<OAuthCallbackPage />} />
              <Route path="/workspace" element={<div>Workspace Destination</div>} />
              <Route path="/education" element={<div>Education Destination</div>} />
              <Route path="/onboarding" element={<div>Onboarding Destination</div>} />
              <Route path="/login" element={<div>Login Page</div>} />
            </Routes>
          </MemoryRouter>
        </AuthBootGate>
      </AuthProvider>
    </ThemeProvider>,
  );
}

describe('OAuth Callback PKCE / State & Redirect Security', () => {
  it('stores PKCE transaction in sessionStorage and sanitizes unsafe redirect targets', async () => {
    const startUrlEvil = await prepareOAuthStartUrl('google', 'https://evil.attacker.example/steal');
    const parsedEvil = new URL(startUrlEvil, 'http://localhost');
    expect(parsedEvil.searchParams.get('exchange_code_challenge')).toBeTruthy();

    const storedAfterEvil = JSON.parse(sessionStorage.getItem('f360_oauth_tx') ?? '{}') as {
      redirectTo?: string;
      codeVerifier?: string;
      state?: string;
    };
    expect(storedAfterEvil.redirectTo).toBe('/workspace');
    expect(storedAfterEvil.codeVerifier).toBeTruthy();
    expect(storedAfterEvil.state).toBeTruthy();

    await prepareOAuthStartUrl('github', '//evil.attacker.example/proto-rel');
    expect(JSON.parse(sessionStorage.getItem('f360_oauth_tx') ?? '{}').redirectTo).toBe('/workspace');

    await prepareOAuthStartUrl('github', '/\\evil.example');
    expect(JSON.parse(sessionStorage.getItem('f360_oauth_tx') ?? '{}').redirectTo).toBe('/workspace');

    await prepareOAuthStartUrl('google', '/education?view=summary');
    expect(JSON.parse(sessionStorage.getItem('f360_oauth_tx') ?? '{}').redirectTo).toBe(
      '/education?view=summary',
    );
  });

  it('rejects URLs containing access_token or refresh_token without calling token exchange', async () => {
    let exchangeCalled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'None' } });
      }
      if (url.includes('/oauth/exchange')) {
        exchangeCalled = true;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderOAuthCallback('/auth/callback?code=auth-code&state=s1&access_token=leaked-jwt');

    await waitFor(() => {
      expect(screen.getByText(/Security policy violation: tokens were present in the redirect URL/i)).toBeInTheDocument();
    });
    expect(exchangeCalled).toBe(false);
    expect(tokenStore.getAccessToken()).toBeNull();
  });

  it('rejects OAuth callbacks when state does not match stored transaction', async () => {
    await prepareOAuthStartUrl('google', '/workspace');

    let exchangeCalled = false;
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'None' } });
      }
      if (url.includes('/oauth/exchange')) {
        exchangeCalled = true;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderOAuthCallback('/auth/callback?code=valid-code&state=tampered-attacker-state');

    await waitFor(() => {
      expect(screen.getByText(/invalid or expired OAuth state/i)).toBeInTheDocument();
    });
    expect(exchangeCalled).toBe(false);
    expect(replaceStateSpy).toHaveBeenCalledWith({}, expect.any(String), '/auth/callback');
    expect(tokenStore.getAccessToken()).toBeNull();
  });

  it('exchanges verified code + PKCE verifier once, scrubs callback URL, and navigates safely', async () => {
    await prepareOAuthStartUrl('google', '/education');
    const tx = JSON.parse(sessionStorage.getItem('f360_oauth_tx') ?? '{}') as {
      state: string;
      codeVerifier: string;
    };
    const returnedState = tx.state;
    const expectedVerifier = tx.codeVerifier;

    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    let exchangedBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'None' } });
      }
      if (url.endsWith('/auth/oauth/exchange')) {
        exchangedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse(200, {
          access_token: 'oauth-exchanged-jwt',
          token_type: 'bearer',
          expires_in: 900,
          user: OAUTH_USER,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderOAuthCallback(`/auth/callback?code=one-time-code-789&state=${encodeURIComponent(returnedState)}`);

    await waitFor(() => {
      expect(screen.getByText('Education Destination')).toBeInTheDocument();
    });

    expect(exchangedBody).toEqual({
      code: 'one-time-code-789',
      exchange_code_verifier: expectedVerifier,
    });
    expect(replaceStateSpy).toHaveBeenCalledWith({}, expect.any(String), '/auth/callback');
    expect(tokenStore.getAccessToken()).toBe('oauth-exchanged-jwt');
    expect(sessionStorage.getItem('f360_oauth_tx')).toBeNull();
  });

  it('falls back to /workspace when stored redirectTo was tampered externally to an unsafe origin', async () => {
    await prepareOAuthStartUrl('google', '/education');
    const tx = JSON.parse(sessionStorage.getItem('f360_oauth_tx') ?? '{}') as Record<string, string>;
    tx.redirectTo = 'https://phishing.attacker.example/grab';
    sessionStorage.setItem('f360_oauth_tx', JSON.stringify(tx));

    const returnedState = tx.state;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'None' } });
      }
      if (url.endsWith('/auth/oauth/exchange')) {
        return jsonResponse(200, {
          access_token: 'oauth-exchanged-jwt-2',
          token_type: 'bearer',
          expires_in: 900,
          user: OAUTH_USER,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    renderOAuthCallback(`/auth/callback?code=safe-code&state=${encodeURIComponent(returnedState)}`);

    await waitFor(() => {
      expect(screen.getByText('Workspace Destination')).toBeInTheDocument();
    });
  });
});
