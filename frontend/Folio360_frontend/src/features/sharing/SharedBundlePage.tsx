import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ExternalLink, FileText, Lock } from 'lucide-react';
import { PublicLayout } from '@/layouts/PublicLayout';
import { LoadingState } from '@/design/components/EditorialStates';
import { PillButton } from '@/design/components/PillButton';
import { resolveAvatarUrl } from '@/features/profile/profileHelpers';
import { sharingService } from '@/services/api/sharing.service';
import type { SharedBundle } from '@/types/api';
import { toSafeMediaUrl } from '@/utils/urlSecurity';

function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Active share link';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function renderDetailPairs(data: Record<string, unknown>): [string, string][] {
  const pairs: [string, string][] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value == null || value === '' || key === 'id' || key === 'user_id') continue;
    if (key.toLowerCase().includes('cgpa') || key.toLowerCase().includes('sgpa')) continue;
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every((v) => typeof v === 'string' || typeof v === 'number')) {
        pairs.push([key.replace(/_/g, ' '), value.join(', ')]);
      }
      continue;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      pairs.push([key.replace(/_/g, ' '), String(value)]);
    }
  }
  return pairs.slice(0, 8);
}

export const SharedBundlePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const [bundle, setBundle] = useState<SharedBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [openingDocId, setOpeningDocId] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setError('Invalid share link.');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    sharingService
      .accessSharedBundle(token)
      .then((res) => {
        if (!cancelled) setBundle(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'This share link is invalid, expired, or has been revoked.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleOpenDocument = async (
    documentId: string,
    disposition: 'inline' | 'attachment',
  ) => {
    if (!token) return;
    setOpeningDocId(documentId);
    setDocError(null);
    try {
      const signed = await sharingService.getSharedDocumentUrl(token, documentId, disposition);
      const safeSignedUrl = toSafeMediaUrl(signed.url);
      if (!safeSignedUrl) {
        throw new Error('Blocked unsafe document URL.');
      }
      window.open(safeSignedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setDocError(err instanceof Error ? err.message : 'Unable to open shared document.');
    } finally {
      setOpeningDocId(null);
    }
  };

  return (
    <PublicLayout>
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
        {loading && (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-8">
            <LoadingState label="Loading shared academic bundle" />
          </div>
        )}

        {!loading && error && (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-8 text-center">
            <Lock className="mx-auto h-8 w-8 text-[var(--text-secondary)]" />
            <h1 className="mt-4 font-serif text-2xl text-[var(--text-primary)]">
              Share link unavailable
            </h1>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">{error}</p>
            <div className="mt-6 flex justify-center">
              <PillButton to="/" variant="secondary" size="sm">
                Return to Folio360
              </PillButton>
            </div>
          </div>
        )}

        {!loading && !error && bundle && (
          <div className="space-y-6">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6 sm:p-8">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-4">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-[var(--accent)] text-lg font-semibold text-[var(--accent-fg)]">
                    {resolveAvatarUrl(bundle.owner.avatar_url) ? (
                      <img
                        src={resolveAvatarUrl(bundle.owner.avatar_url)!}
                        alt={bundle.owner.full_name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      bundle.owner.full_name.charAt(0).toUpperCase()
                    )}
                  </div>
                  <div>
                    <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                      Shared Academic Bundle
                    </span>
                    <h1 className="mt-1 font-serif text-2xl font-medium tracking-tight text-[var(--text-primary)]">
                      {bundle.label}
                    </h1>
                    <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
                      Shared by {bundle.owner.full_name}
                      {bundle.owner.headline ? ` · ${bundle.owner.headline}` : ''}
                    </p>
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 py-2 text-xs text-[var(--text-secondary)]">
                  Expires {formatExpiry(bundle.expires_at)} ·{' '}
                  {bundle.allow_download ? 'Downloads allowed' : 'View only'}
                </div>
              </div>
            </div>

            {docError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
                {docError}
              </div>
            )}

            {bundle.items.length === 0 ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-8 text-center">
                <FileText className="mx-auto h-7 w-7 text-[var(--text-secondary)]" />
                <h2 className="mt-3 font-serif text-xl text-[var(--text-primary)]">
                  No items in this bundle
                </h2>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">
                  The owner has not attached any portfolio items to this shared link.
                </p>
                <div className="mt-5">
                  <Link to="/" className="text-xs font-medium text-[var(--accent)] underline">
                    Explore Folio360
                  </Link>
                </div>
              </div>
            ) : (
              <div className="grid gap-4">
                {bundle.items.map((item, idx) => {
                  if (item.type === 'document') {
                    return (
                      <div
                        key={`${item.id}-${idx}`}
                        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <span className="inline-flex rounded-md bg-[var(--bg-secondary)] px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                              Document · {item.category}
                            </span>
                            <h2 className="mt-2 text-base font-medium text-[var(--text-primary)]">
                              {item.title}
                            </h2>
                            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                              {item.mime_type}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <PillButton
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={openingDocId === item.id}
                              onClick={() => handleOpenDocument(item.id, 'inline')}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              {openingDocId === item.id ? 'Opening...' : 'Preview'}
                            </PillButton>
                            {bundle.allow_download && (
                              <PillButton
                                type="button"
                                variant="primary"
                                size="sm"
                                disabled={openingDocId === item.id}
                                onClick={() => handleOpenDocument(item.id, 'attachment')}
                              >
                                Download
                              </PillButton>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const pairs = renderDetailPairs(item.data);
                  const title =
                    (typeof item.data.title === 'string' && item.data.title) ||
                    (typeof item.data.name === 'string' && item.data.name) ||
                    (typeof item.data.role === 'string' && item.data.role) ||
                    (typeof item.data.degree === 'string' && item.data.degree) ||
                    'Shared Record';

                  return (
                    <div
                      key={`${item.type}-${idx}`}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5"
                    >
                      <span className="inline-flex rounded-md bg-[var(--bg-secondary)] px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                        {item.type}
                      </span>
                      <h2 className="mt-2 text-base font-medium text-[var(--text-primary)]">
                        {title}
                      </h2>
                      {pairs.length > 0 && (
                        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
                          {pairs.map(([k, v]) => (
                            <div
                              key={k}
                              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs"
                            >
                              <dt className="capitalize text-[var(--text-secondary)]">{k}</dt>
                              <dd className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                                {v}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </PublicLayout>
  );
};
