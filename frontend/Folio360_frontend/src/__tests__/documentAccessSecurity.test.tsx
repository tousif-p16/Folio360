import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DocumentThumbnail, clearDocumentThumbnailCache } from '@/features/certificates/DocumentThumbnail';
import { DocumentDetailsModal } from '@/features/documents/DocumentDetailsModal';
import { openDocumentSignedUrl } from '@/services/api';
import { tokenStore } from '@/services/http';
import type { Document } from '@/types/api';

const READY_PDF_DOC: Document = {
  id: '44444444-4444-4444-4444-444444444444',
  title: 'Semester 4 Marksheet',
  original_filename: 'sem4_marksheet.pdf',
  category: 'marksheet',
  mime_type: 'application/pdf',
  size_bytes: 102400,
  page_count: 2,
  sha256: 'deadbeef',
  notes: null,
  processing_status: 'ready',
  failure_reason: null,
  show_in_education: true,
  attached_to: [],
  uploaded_at: '2026-01-03T00:00:00Z',
  updated_at: '2026-01-03T00:00:00Z',
};

const READY_PNG_DOC: Document = {
  ...READY_PDF_DOC,
  id: '55555555-5555-5555-5555-555555555555',
  title: 'Certificate Scan',
  original_filename: 'cert_scan.png',
  category: 'certificate',
  mime_type: 'image/png',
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
  const entry = Object.entries(init.headers as Record<string, string>).find(
    ([k]) => k.toLowerCase() === lower,
  );
  return entry ? entry[1] : null;
}

describe('Authenticated Document Access & Cache Cleanup Security', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:doc-thumb-1');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('rejects unsafe signed URLs in openDocumentSignedUrl and opens valid URLs safely', () => {
    const openedWindow = { opener: {} as Window };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(openedWindow as unknown as Window);

    openDocumentSignedUrl('javascript:alert(1)', 'preview');
    openDocumentSignedUrl('data:text/html,<script>alert(1)</script>', 'download');
    expect(openSpy).not.toHaveBeenCalled();

    openDocumentSignedUrl('https://storage.local/signed/sem4_marksheet.pdf?sig=abc', 'preview');
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      'https://storage.local/signed/sem4_marksheet.pdf?sig=abc',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('requests authenticated preview and download URLs with Bearer token', async () => {
    tokenStore.setAccessToken('doc-access-jwt');
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({ opener: {} } as unknown as Window);
    const seenAuthHeaders: (string | null)[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      seenAuthHeaders.push(getHeaderValue(init, 'Authorization'));
      if (url.endsWith(`/documents/${READY_PDF_DOC.id}/preview`)) {
        return jsonResponse(200, {
          url: 'https://storage.local/preview-sem4.pdf',
          expires_at: '2026-12-31T00:00:00Z',
          mime_type: 'application/pdf',
        });
      }
      if (url.endsWith(`/documents/${READY_PDF_DOC.id}/download`)) {
        return jsonResponse(200, {
          url: 'https://storage.local/download-sem4.pdf',
          expires_at: '2026-12-31T00:00:00Z',
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <DocumentDetailsModal
        open
        doc={READY_PDF_DOC}
        categories={[{ key: 'marksheet', label: 'Marksheet' }]}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        'https://storage.local/preview-sem4.pdf',
        '_blank',
        'noopener,noreferrer',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Download/i }));
    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        'https://storage.local/download-sem4.pdf',
        '_blank',
        'noopener,noreferrer',
      );
    });

    expect(seenAuthHeaders).toEqual(['Bearer doc-access-jwt', 'Bearer doc-access-jwt']);
  });

  it('surfaces 403 forbidden document errors cleanly without calling window.open', async () => {
    tokenStore.setAccessToken('other-user-jwt');
    const openSpy = vi.spyOn(window, 'open');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith(`/documents/${READY_PDF_DOC.id}/preview`)) {
        return jsonResponse(403, {
          error: {
            code: 'FORBIDDEN',
            message: 'You do not have access to this private document.',
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <DocumentDetailsModal
        open
        doc={READY_PDF_DOC}
        categories={[{ key: 'marksheet', label: 'Marksheet' }]}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'You do not have access to this private document.',
      );
    });
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('handles 401 session expiry on download by clearing tokens and showing alert', async () => {
    tokenStore.setAccessToken('expired-doc-jwt');
    const openSpy = vi.spyOn(window, 'open');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith(`/documents/${READY_PDF_DOC.id}/download`)) {
        return jsonResponse(401, {
          error: { code: 'TOKEN_EXPIRED', message: 'Session expired' },
        });
      }
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHENTICATED', message: 'Refresh denied' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    render(
      <DocumentDetailsModal
        open
        doc={READY_PDF_DOC}
        categories={[{ key: 'marksheet', label: 'Marksheet' }]}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Download/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(openSpy).not.toHaveBeenCalled();
    expect(tokenStore.getAccessToken()).toBeNull();
  });

  it('fetches authenticated thumbnail preview, handles 403 cleanly, and revokes cached blob URLs on cache clear', async () => {
    tokenStore.setAccessToken('thumb-bearer');
    let previewUrlFetches = 0;
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith(`/documents/${READY_PNG_DOC.id}/preview`)) {
        previewUrlFetches += 1;
        return jsonResponse(200, {
          url: 'https://storage.local/cert-scan-thumb.png',
          expires_at: '2026-12-31T00:00:00Z',
          mime_type: 'image/png',
        });
      }
      if (url === 'https://storage.local/cert-scan-thumb.png') {
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob(['png'], { type: 'image/png' }),
        } as unknown as Response;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { rerender } = render(<DocumentThumbnail doc={READY_PNG_DOC} />);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByRole('img', { name: /Certificate Scan/i })).toHaveAttribute(
        'src',
        'blob:doc-thumb-1',
      );
    });
    expect(previewUrlFetches).toBe(1);

    // Clear cache (simulating logout/session expiry cleanup) -> revokes blob URL & invalidates cache
    clearDocumentThumbnailCache();
    expect(revokeSpy).toHaveBeenCalledWith('blob:doc-thumb-1');

    // Deny access on subsequent fetch -> fallback renders without throwing or mounting an image
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith(`/documents/${READY_PNG_DOC.id}/preview`)) {
        return jsonResponse(403, { error: { code: 'FORBIDDEN', message: 'Forbidden' } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    rerender(<DocumentThumbnail key="re-render" doc={{ ...READY_PNG_DOC, id: '66666666-6666-6666-6666-666666666666' }} />);
    await waitFor(() => {
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
    });
  });
});
