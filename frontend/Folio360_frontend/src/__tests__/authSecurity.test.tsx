import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '@/app/AuthContext';
import { DocumentThumbnail } from '@/features/certificates/DocumentThumbnail';
import { ApiClientError, httpClient, tokenStore } from '@/services/http';
import type { CurrentUser, Document } from '@/types/api';

const TEST_USER: CurrentUser = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'alice@example.edu',
  email_verified: true,
  full_name: 'Alice Student',
  slug: 'alice-student',
  avatar_url: null,
  has_password: true,
  linked_providers: [],
  profile_completed: true,
  created_at: '2026-01-01T00:00:00Z',
};

const TEST_IMAGE_DOC: Document = {
  id: '22222222-2222-2222-2222-222222222222',
  title: 'Transcript Preview',
  original_filename: 'transcript.png',
  category: 'marksheet',
  mime_type: 'image/png',
  size_bytes: 2048,
  page_count: 1,
  sha256: 'abc123',
  notes: null,
  processing_status: 'ready',
  failure_reason: null,
  show_in_education: false,
  attached_to: [],
  uploaded_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getHeaderValue(init: RequestInit | undefined, headerName: string): string | null {
  if (!init?.headers) return null;
  if (init.headers instanceof Headers) {
    return init.headers.get(headerName);
  }
  const lower = headerName.toLowerCase();
  if (Array.isArray(init.headers)) {
    const found = init.headers.find(([k]) => k.toLowerCase() === lower);
    return found ? found[1] : null;
  }
  const entry = Object.entries(init.headers).find(([k]) => k.toLowerCase() === lower);
  return entry ? entry[1] : null;
}

function AuthTestHarness({ showThumb = false }: { showThumb?: boolean }) {
  const { user, isAuthenticated, isInitializing, login, logout, logoutAll } = useAuth();
  const [errorText, setErrorText] = useState<string | null>(null);

  return (
    <div>
      <div data-testid="init-state">{isInitializing ? 'initializing' : 'ready'}</div>
      <div data-testid="auth-state">{isAuthenticated ? 'authenticated' : 'anonymous'}</div>
      <div data-testid="user-email">{user?.email ?? 'none'}</div>
      {errorText && <div role="alert">{errorText}</div>}
      <button
        type="button"
        onClick={() => {
          void login('alice@example.edu', 'TestOnlyPassword#1').catch((err: unknown) => {
            setErrorText(err instanceof Error ? err.message : 'login failed');
          });
        }}
      >
        Sign in
      </button>
      <button type="button" onClick={() => void logout()}>
        Logout
      </button>
      <button type="button" onClick={() => void logoutAll()}>
        Logout all
      </button>
      {showThumb && isAuthenticated && <DocumentThumbnail doc={TEST_IMAGE_DOC} />}
    </div>
  );
}

describe('Frontend Authentication & Session Security', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:mock-thumb-1');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('stores access tokens strictly in memory on login and attaches Bearer header on requests', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      calls.push({ url, init });

      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHENTICATED', message: 'No active session' },
        });
      }
      if (url.endsWith('/auth/login')) {
        return jsonResponse(200, {
          access_token: 'in-memory-jwt-1',
          token_type: 'bearer',
          expires_in: 900,
          user: TEST_USER,
        });
      }
      if (url.endsWith('/account')) {
        return jsonResponse(200, {
          id: TEST_USER.id,
          email: TEST_USER.email,
          email_verified: true,
          pending_email: null,
          has_password: true,
          created_at: TEST_USER.created_at,
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    render(
      <AuthProvider>
        <AuthTestHarness />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('init-state')).toHaveTextContent('ready');
    });
    expect(screen.getByTestId('auth-state')).toHaveTextContent('anonymous');
    expect(tokenStore.getAccessToken()).toBeNull();

    await act(async () => {
      screen.getByRole('button', { name: 'Sign in' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('authenticated');
    });
    expect(screen.getByTestId('user-email')).toHaveTextContent('alice@example.edu');
    expect(tokenStore.getAccessToken()).toBe('in-memory-jwt-1');

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain('in-memory-jwt-1');

    await httpClient.get('/account');
    const accountCall = calls.find((c) => c.url.endsWith('/account'));
    expect(accountCall).toBeDefined();
    expect(getHeaderValue(accountCall?.init, 'Authorization')).toBe('Bearer in-memory-jwt-1');
    expect(accountCall?.init?.credentials).toBe('include');
  });

  it('coalesces concurrent 401 TOKEN_EXPIRED retries into one CSRF-protected cookie refresh', async () => {
    document.cookie = 'f360_csrf=csrf-cookie-abc; path=/';
    tokenStore.setAccessToken('expired-access-jwt');

    let refreshCount = 0;
    const authHeadersPerPath: Record<string, (string | null)[]> = {
      '/resource-a': [],
      '/resource-b': [],
    };
    let refreshInit: RequestInit | undefined;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();

      if (url.endsWith('/auth/refresh')) {
        refreshCount += 1;
        refreshInit = init;
        return jsonResponse(200, {
          access_token: 'rotated-fresh-jwt',
          token_type: 'bearer',
          expires_in: 900,
        });
      }

      const key = url.endsWith('/resource-a') ? '/resource-a' : '/resource-b';
      const auth = getHeaderValue(init, 'Authorization');
      authHeadersPerPath[key].push(auth);

      if (auth === 'Bearer expired-access-jwt') {
        return jsonResponse(401, {
          error: { code: 'TOKEN_EXPIRED', message: 'Access token expired' },
        });
      }

      if (auth === 'Bearer rotated-fresh-jwt') {
        return jsonResponse(200, { ok: true, resource: key });
      }

      return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Bad auth' } });
    });

    const [resA, resB] = await Promise.all([
      httpClient.get<{ ok: boolean; resource: string }>('/resource-a'),
      httpClient.get<{ ok: boolean; resource: string }>('/resource-b'),
    ]);

    expect(resA).toEqual({ ok: true, resource: '/resource-a' });
    expect(resB).toEqual({ ok: true, resource: '/resource-b' });
    expect(refreshCount).toBe(1);
    expect(refreshInit?.credentials).toBe('include');
    expect(getHeaderValue(refreshInit, 'X-CSRF-Token')).toBe('csrf-cookie-abc');
    expect(getHeaderValue(refreshInit, 'X-Client-Type')).toBe('web');
    expect(tokenStore.getAccessToken()).toBe('rotated-fresh-jwt');
    expect(authHeadersPerPath['/resource-a']).toEqual([
      'Bearer expired-access-jwt',
      'Bearer rotated-fresh-jwt',
    ]);
    expect(authHeadersPerPath['/resource-b']).toEqual([
      'Bearer expired-access-jwt',
      'Bearer rotated-fresh-jwt',
    ]);
  });

  it('clears in-memory tokens when 401 refresh fails on expired session', async () => {
    tokenStore.setAccessToken('stale-jwt-value');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHENTICATED', message: 'Refresh session revoked' },
        });
      }
      return jsonResponse(401, {
        error: { code: 'TOKEN_EXPIRED', message: 'Token expired' },
      });
    });

    await expect(httpClient.get('/profile')).rejects.toBeInstanceOf(ApiClientError);
    expect(tokenStore.getAccessToken()).toBeNull();
  });

  it('rejects unverified restored sessions on mount and clears token/thumbnail state', async () => {
    tokenStore.setAccessToken('preexisting-jwt');
    document.cookie = 'f360_csrf=csrf-boot; path=/';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          access_token: 'unverified-jwt',
          token_type: 'bearer',
          expires_in: 900,
        });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          ...TEST_USER,
          email_verified: false,
          is_email_verified: false,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <AuthProvider>
        <AuthTestHarness />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('init-state')).toHaveTextContent('ready');
    });

    expect(screen.getByTestId('auth-state')).toHaveTextContent('anonymous');
    expect(screen.getByTestId('user-email')).toHaveTextContent('none');
    expect(tokenStore.getAccessToken()).toBeNull();
  });

  it('logout and logout-all send CSRF header, clear tokens/user, and revoke cached document thumbnails', async () => {
    document.cookie = 'f360_csrf=csrf-logout-999; path=/';

    let thumbBlobCounter = 0;
    URL.createObjectURL = vi.fn(() => `blob:secret-preview-${++thumbBlobCounter}`);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    const logoutRequests: {
      path: string;
      csrf: string | null;
      auth: string | null;
      clientType: string | null;
      credentials?: RequestCredentials;
    }[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();

      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHENTICATED', message: 'Not logged in' },
        });
      }
      if (url.endsWith('/auth/login')) {
        return jsonResponse(200, {
          access_token: `jwt-session-${thumbBlobCounter + 1}`,
          token_type: 'bearer',
          expires_in: 900,
          user: TEST_USER,
        });
      }
      if (url.includes('/documents/') && url.endsWith('/preview')) {
        return jsonResponse(200, {
          url: 'https://storage.example.test/signed-thumb.png',
          expires_at: '2026-12-31T00:00:00Z',
          mime_type: 'image/png',
        });
      }
      if (url === 'https://storage.example.test/signed-thumb.png') {
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob(['png-bytes'], { type: 'image/png' }),
        } as unknown as Response;
      }
      if (url.endsWith('/auth/logout') || url.endsWith('/auth/logout-all')) {
        logoutRequests.push({
          path: url.endsWith('/auth/logout-all') ? '/auth/logout-all' : '/auth/logout',
          csrf: getHeaderValue(init, 'X-CSRF-Token'),
          auth: getHeaderValue(init, 'Authorization'),
          clientType: getHeaderValue(init, 'X-Client-Type'),
          credentials: init?.credentials,
        });
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <AuthProvider>
        <AuthTestHarness showThumb />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('init-state')).toHaveTextContent('ready');
    });

    // Session 1: login -> thumbnail loads & caches blob URL -> logout revokes it
    await act(async () => {
      screen.getByRole('button', { name: 'Sign in' }).click();
    });
    await waitFor(() => {
      const img = screen.getByRole('img', { name: /Transcript Preview/i });
      expect(img).toHaveAttribute('src', 'blob:secret-preview-1');
    });

    await act(async () => {
      screen.getByRole('button', { name: 'Logout' }).click();
    });
    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('anonymous');
    });
    expect(tokenStore.getAccessToken()).toBeNull();
    expect(revokeSpy).toHaveBeenCalledWith('blob:secret-preview-1');
    expect(logoutRequests[0]).toEqual({
      path: '/auth/logout',
      csrf: 'csrf-logout-999',
      auth: 'Bearer jwt-session-1',
      clientType: 'web',
      credentials: 'include',
    });

    // Session 2: login -> new preview fetched (cache was cleared) -> logout-all revokes it
    await act(async () => {
      screen.getByRole('button', { name: 'Sign in' }).click();
    });
    await waitFor(() => {
      const img = screen.getByRole('img', { name: /Transcript Preview/i });
      expect(img).toHaveAttribute('src', 'blob:secret-preview-2');
    });

    await act(async () => {
      screen.getByRole('button', { name: 'Logout all' }).click();
    });
    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('anonymous');
    });
    expect(tokenStore.getAccessToken()).toBeNull();
    expect(revokeSpy).toHaveBeenCalledWith('blob:secret-preview-2');
    expect(logoutRequests[1]).toEqual({
      path: '/auth/logout-all',
      csrf: null,
      auth: 'Bearer jwt-session-2',
      clientType: 'web',
      credentials: 'include',
    });
  });
});
