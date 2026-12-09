import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Globe,
  GraduationCap,
  Link2,
  Lock,
  Mail,
  MapPin,
  Phone,
  Plus,
  QrCode,
  Share2,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ErrorState, LoadingState } from '@/design/components/EditorialStates';
import { PillButton } from '@/design/components/PillButton';
import { useNotifications } from '@/features/notifications/NotificationContext';
import {
  profileService,
  sharingService,
} from '@/services/api';
import type { ApiClientError } from '@/services/http';
import type {
  PortfolioAnalytics,
  Profile,
  PublicSettings,
  ShareItemType,
  ShareLink,
  UUID,
} from '@/types/api';
import { CreateShareLinkModal } from './CreateShareLinkModal';
import {
  downloadQrPng,
  downloadQrSvg,
  generateQrMatrix,
} from './qrGenerator';

function resolveShareUrl(rawUrl: string): string {
  const idx = rawUrl.indexOf('/shared/');
  if (idx !== -1 && typeof window !== 'undefined') {
    return `${window.location.origin}${rawUrl.slice(idx)}`;
  }
  if (rawUrl.startsWith('/') && typeof window !== 'undefined') {
    return `${window.location.origin}${rawUrl}`;
  }
  return rawUrl;
}

function isShareUrlUsable(rawUrl: string): boolean {
  return Boolean(rawUrl) && !rawUrl.endsWith('...');
}

const SHARE_TYPE_LABELS: Record<ShareItemType, [string, string]> = {
  project: ['Project', 'Projects'],
  document: ['Document', 'Documents'],
  education: ['Education', 'Education'],
  academic_record: ['Academic Record', 'Academic Records'],
  experience: ['Experience', 'Experiences'],
  certificate: ['Certificate', 'Certificates'],
  skill: ['Skill', 'Skills'],
  achievement: ['Achievement', 'Achievements'],
  resume: ['Resume', 'Resumes'],
};

function summarizeShareItems(items: ShareLink['items']): string[] {
  const counts = new Map<ShareItemType, number>();
  for (const item of items) {
    counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([type, count]) => {
    const [singular, plural] = SHARE_TYPE_LABELS[type] ?? [type, `${type}s`];
    return `${count} ${count === 1 ? singular : plural}`;
  });
}

export const SharingPage: React.FC = () => {
  const { hasHost, notifySuccess, notifyError } = useNotifications();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [visibility, setVisibility] = useState<PublicSettings | null>(null);
  const [analytics, setAnalytics] = useState<PortfolioAnalytics | null>(null);
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [savingVis, setSavingVis] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const pushSuccess = useCallback(
    (msg: string) => {
      if (hasHost) {
        notifySuccess(msg, 'Sharing & QR');
      } else {
        setActionError(null);
        setActionSuccess(msg);
      }
    },
    [hasHost, notifySuccess],
  );

  const pushError = useCallback(
    (msg: string) => {
      if (hasHost) {
        notifyError(msg, 'Sharing & QR');
      } else {
        setActionSuccess(null);
        setActionError(msg);
      }
    },
    [hasHost, notifyError],
  );
  const [qrMode, setQrMode] = useState<'portfolio' | 'vcard'>('portfolio');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedLinkId, setCopiedLinkId] = useState<UUID | null>(null);
  const [recentViewsExpanded, setRecentViewsExpanded] = useState(false);

  // Private share link modal state
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [recentlyCreatedLink, setRecentlyCreatedLink] = useState<ShareLink | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prof, vis, linksRes, analyticsRes] = await Promise.all([
        profileService.getMe(),
        profileService.getVisibility(),
        sharingService.listLinks().catch(() => ({ items: [] as ShareLink[] })),
        sharingService.getPortfolioAnalytics().catch(() => null),
      ]);
      setProfile(prof);
      setVisibility(vis);
      setLinks(linksRes.items);
      setAnalytics(analyticsRes);
    } catch (err) {
      setError(err as ApiClientError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const publicUrl = useMemo(() => {
    if (!profile?.slug) return '';
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://folio360.in';
    return `${origin}/@${profile.slug}`;
  }, [profile?.slug]);

  const qrUrl = useMemo(() => {
    if (!publicUrl) return '';
    return `${publicUrl}?src=qr`;
  }, [publicUrl]);

  const vcardPayload = useMemo(() => {
    if (!profile) return '';
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${profile.full_name}`];
    const orgParts = [profile.college, profile.department].filter(Boolean);
    if (orgParts.length > 0) lines.push(`ORG:${orgParts.join('; ')}`);
    if (profile.headline) lines.push(`TITLE:${profile.headline}`);
    if (visibility?.public_contact.show_email && profile.contact_email) {
      lines.push(`EMAIL:${profile.contact_email}`);
    }
    if (visibility?.public_contact.show_phone && profile.phone) {
      lines.push(`TEL:${profile.phone}`);
    }
    if (visibility?.public_contact.show_location && profile.location) {
      lines.push(`ADR:;;${profile.location}`);
    }
    if (publicUrl) lines.push(`URL:${publicUrl}`);
    lines.push('END:VCARD');
    return lines.join('\n');
  }, [profile, publicUrl, visibility?.public_contact]);

  const activeQrPayload = qrMode === 'vcard' ? vcardPayload || qrUrl : qrUrl;

  const qrMatrix = useMemo(
    () => (activeQrPayload ? generateQrMatrix(activeQrPayload) : []),
    [activeQrPayload],
  );

  const updateVisibility = async (
    patch: Partial<{
      public_enabled: boolean;
      public_sections: Partial<PublicSettings['public_sections']>;
      public_contact: Partial<PublicSettings['public_contact']>;
    }>,
  ) => {
    if (!visibility) return;
    setSavingVis(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const updated = await profileService.updateVisibility({
        ...(patch.public_enabled !== undefined
          ? { public_enabled: patch.public_enabled }
          : {}),
        ...(patch.public_sections
          ? {
              public_sections: {
                ...visibility.public_sections,
                ...patch.public_sections,
              },
            }
          : {}),
        ...(patch.public_contact
          ? {
              public_contact: {
                ...visibility.public_contact,
                ...patch.public_contact,
              },
            }
          : {}),
      });
      setVisibility(updated);
      pushSuccess('Visibility settings saved.');
    } catch (err) {
      pushError(
        err instanceof Error ? err.message : 'Unable to save visibility preferences.',
      );
    } finally {
      setSavingVis(false);
    }
  };

  const handleCopyPublicUrl = async () => {
    if (!publicUrl) return;
    setActionError(null);
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopiedUrl(true);
      pushSuccess('Public portfolio link copied.');
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      pushError('Unable to copy link to clipboard. Copy the URL manually from the bar.');
    }
  };

  const handleNativeShare = async () => {
    if (!publicUrl) return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({
        title: `${profile?.full_name || 'Folio360'} — Portfolio`,
        url: publicUrl,
      });
    } else {
      await handleCopyPublicUrl();
    }
  };

  const handleCopyShareLink = async (link: ShareLink) => {
    if (!isShareUrlUsable(link.url)) return;
    setActionError(null);
    const resolved = resolveShareUrl(link.url);
    try {
      await navigator.clipboard.writeText(resolved);
      setCopiedLinkId(link.id);
      pushSuccess(`Copied link for "${link.label}".`);
      window.setTimeout(() => setCopiedLinkId(null), 1500);
    } catch {
      pushError('Unable to copy link to clipboard. Use the Open button or copy the URL manually.');
    }
  };

  const handleLinkCreated = (created: ShareLink) => {
    setLinks((prev) => [created, ...prev]);
    setRecentlyCreatedLink(created);
    setShowLinkModal(false);
    setActionError(null);
    pushSuccess(`Private share link "${created.label}" created.`);
  };

  const handleRevokeLink = async (linkId: UUID) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      await sharingService.revokeLink(linkId);
      setLinks((prev) =>
        prev.map((l) =>
          l.id === linkId ? { ...l, status: 'revoked', revoked_at: new Date().toISOString() } : l,
        ),
      );
      if (recentlyCreatedLink?.id === linkId) {
        setRecentlyCreatedLink(null);
      }
      pushSuccess('Share link revoked.');
    } catch (err) {
      pushError(
        err instanceof Error ? err.message : 'Unable to revoke share link.',
      );
    }
  };

  const maxTrendViews = useMemo(() => {
    if (!analytics?.trend?.length) return 1;
    return Math.max(1, ...analytics.trend.map((t) => t.views));
  }, [analytics]);

  return (
    <div className="mx-auto max-w-[1120px] px-6 py-10 md:px-10 md:py-12">
      <div className="border-b border-[var(--border-subtle)] pb-6">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[var(--text-secondary)]">
          SHARING & QR
        </p>
        <h1 className="mt-2 font-serif text-4xl text-[var(--text-primary)]">
          Public Portfolio & QR
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-[var(--text-secondary)]">
          Control what appears on your public portfolio, generate a scannable QR code, and track
          privacy-conscious portfolio views.
        </p>
      </div>

      {!hasHost && actionError && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-600 dark:text-red-400">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}
      {!hasHost && actionSuccess && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          <span>{actionSuccess}</span>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <LoadingState label="Loading Sharing & QR settings" />
      ) : error ? (
        <div className="mt-6">
          <ErrorState error={error} onRetry={loadAll} />
        </div>
      ) : visibility && (
        <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: Status, Link, Visibility Controls */}
          <div className="space-y-6 lg:col-span-7">
            {/* Public Status & Link Card */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  {visibility.public_enabled ? (
                    <Globe className="h-5 w-5 text-emerald-600" />
                  ) : (
                    <Lock className="h-5 w-5 text-[var(--text-secondary)]" />
                  )}
                  <div>
                    <h2 className="font-serif text-xl text-[var(--text-primary)]">
                      Public Portfolio{' '}
                      <span className="text-sm font-sans font-normal text-[var(--text-secondary)]">
                        ({visibility.public_enabled ? 'Enabled' : 'Disabled'})
                      </span>
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)]">
                      {visibility.public_enabled
                        ? 'Anyone with your link or QR code can view enabled sections.'
                        : 'Public access is completely disabled; visitors see 404.'}
                    </p>
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={visibility.public_enabled}
                    disabled={savingVis}
                    onChange={(e) =>
                      void updateVisibility({ public_enabled: e.target.checked })
                    }
                  />
                  Enable Public Profile
                </label>
              </div>

              {publicUrl && (
                <div className="mt-5 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                  <Link2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--text-primary)]">
                    {publicUrl}
                  </span>
                  <PillButton variant="secondary" size="sm" onClick={() => void handleCopyPublicUrl()}>
                    {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedUrl ? 'Copied' : 'Copy'}
                  </PillButton>
                  <PillButton variant="secondary" size="sm" onClick={() => void handleNativeShare()}>
                    <Share2 className="h-3.5 w-3.5" />
                    Share
                  </PillButton>
                  {visibility.public_enabled && profile?.slug && (
                    <PillButton to={`/@${profile.slug}`} variant="primary" size="sm">
                      <ExternalLink className="h-3.5 w-3.5" />
                      Preview
                    </PillButton>
                  )}
                </div>
              )}
            </div>

            {/* Public Visibility Controls */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-serif text-xl text-[var(--text-primary)]">
                    Public Visibility Controls
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    Choose which sections and contact fields appear on your public portfolio.
                  </p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(
                  [
                    ['show_photo', 'Profile Photo'],
                    ['show_summary', 'Bio / Summary'],
                    ['current_activities', 'Current Activities'],
                    ['education', 'Education'],
                    ['projects', 'Projects'],
                    ['skills', 'Skills'],
                    ['experience', 'Experience'],
                    ['certificates', 'Certificates'],
                    ['achievements', 'Achievements'],
                    ['show_github', 'GitHub Link'],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      disabled={savingVis}
                      checked={Boolean(visibility.public_sections[key])}
                      onChange={(e) =>
                        void updateVisibility({
                          public_sections: { [key]: e.target.checked },
                        })
                      }
                    />
                  </label>
                ))}
              </div>

              <div className="mt-5 border-t border-[var(--border-subtle)] pt-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Contact Information (Private by default)
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      ['show_email', 'Contact Email'],
                      ['show_phone', 'Phone Number'],
                      ['show_location', 'Location'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs text-[var(--text-primary)]"
                    >
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        disabled={savingVis}
                        checked={visibility.public_contact[key]}
                        onChange={(e) =>
                          void updateVisibility({
                            public_contact: { [key]: e.target.checked },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="mt-4 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                Document Vault files are always private and never exposed on your public portfolio.
              </div>
            </div>

            {/* Private Sharing Links */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-serif text-xl text-[var(--text-primary)]">
                    Expiring Share Links
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Share only the specific projects, documents, credentials, or skills you select.
                  </p>
                </div>
                <PillButton variant="secondary" size="sm" onClick={() => setShowLinkModal(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  Create Link
                </PillButton>
              </div>

              {recentlyCreatedLink && isShareUrlUsable(recentlyCreatedLink.url) && (
                <div className="mt-4 rounded-xl border border-[var(--border-accent)] bg-[var(--accent)]/10 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--accent)]">
                      Private link ready · {recentlyCreatedLink.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRecentlyCreatedLink(null)}
                      className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-2.5">
                    <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--text-primary)]">
                      {resolveShareUrl(recentlyCreatedLink.url)}
                    </span>
                    <PillButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleCopyShareLink(recentlyCreatedLink)}
                    >
                      {copiedLinkId === recentlyCreatedLink.id ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedLinkId === recentlyCreatedLink.id ? 'Copied' : 'Copy Link'}
                    </PillButton>
                    <a
                      href={resolveShareUrl(recentlyCreatedLink.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--btn-primary-bg)] px-3 text-xs font-medium text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Link
                    </a>
                  </div>
                </div>
              )}

              {links.length === 0 ? (
                <p className="mt-4 text-xs text-[var(--text-secondary)]">
                  No private sharing links created yet.
                </p>
              ) : (
                <div className="mt-4 space-y-2.5">
                  {links.map((link) => {
                    const usable = link.status === 'active' && isShareUrlUsable(link.url);
                    const resolvedUrl = usable ? resolveShareUrl(link.url) : '';
                    const itemSummary = summarizeShareItems(link.items);

                    return (
                      <div
                        key={link.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-[var(--text-primary)]">
                              {link.label}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${
                                link.status === 'active'
                                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {link.status}
                            </span>
                          </div>
                          {itemSummary.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {itemSummary.map((summary) => (
                                <span
                                  key={summary}
                                  className="rounded-md bg-[var(--bg-secondary)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                                >
                                  {summary}
                                </span>
                              ))}
                            </div>
                          )}
                          <p className="mt-1 font-mono text-[11px] text-[var(--text-secondary)]">
                            {link.access_count} views · Expires{' '}
                            {new Date(link.expires_at).toLocaleDateString()}
                            {link.status === 'active' && !usable
                              ? ' · Legacy link (create a new link to copy or open)'
                              : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {usable && (
                            <>
                              <a
                                href={resolvedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-medium)] hover:bg-[var(--bg-secondary)]"
                                title="Open shared bundle"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Open
                              </a>
                              <button
                                type="button"
                                onClick={() => void handleCopyShareLink(link)}
                                className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
                                title="Copy link"
                              >
                                {copiedLinkId === link.id ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </>
                          )}
                          {link.status === 'active' && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeLink(link.id)}
                              className="rounded p-1.5 text-red-600 hover:bg-red-500/10"
                              title="Revoke link"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Live Sharing Preview, QR Code & Portfolio Analytics */}
          <div className="space-y-6 lg:col-span-5">
            {/* Live Sharing Preview Card */}
            {profile && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-5 text-left">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-secondary)]">
                      Live Sharing Preview
                    </p>
                    <h2 className="mt-1 font-serif text-lg text-[var(--text-primary)]">
                      Public Snapshot
                    </h2>
                  </div>
                  <Link
                    to="/workspace/profile"
                    className="rounded-full border border-[var(--border-subtle)] px-3 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-medium)] hover:text-[var(--text-primary)]"
                  >
                    Edit Profile
                  </Link>
                </div>

                <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                  <div className="flex items-center gap-3">
                    {visibility.public_sections.show_photo && profile.avatar_url ? (
                      <img
                        src={profile.avatar_url}
                        alt={profile.full_name}
                        loading="lazy"
                        decoding="async"
                        className="h-12 w-12 shrink-0 rounded-full object-cover border border-[var(--border-subtle)]"
                      />
                    ) : (
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 font-serif text-base font-medium text-[var(--accent)]">
                        {profile.full_name.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate font-serif text-base text-[var(--text-primary)]">
                        {profile.full_name}
                      </p>
                      {profile.headline && (
                        <p className="truncate text-xs text-[var(--text-secondary)]">
                          {profile.headline}
                        </p>
                      )}
                    </div>
                  </div>

                  {(profile.college || profile.department || profile.academic_year) && (
                    <div className="mt-3 flex items-start gap-2 text-xs text-[var(--text-secondary)]">
                      <GraduationCap className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      <span>
                        {[profile.college, profile.department, profile.academic_year]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                  )}

                  <div className="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                        <Mail className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {profile.contact_email || 'No email set'}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {visibility.public_contact.show_email ? 'Visible' : 'Hidden'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                        <Phone className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {profile.phone || 'No phone set'}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {visibility.public_contact.show_phone ? 'Visible' : 'Hidden'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                        <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {profile.location || 'No location set'}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {visibility.public_contact.show_location ? 'Visible' : 'Hidden'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* QR Code Card */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-6 text-center">
              <div className="flex items-center justify-center gap-2">
                <QrCode className="h-4 w-4 text-[var(--text-secondary)]" />
                <h2 className="font-serif text-xl text-[var(--text-primary)]">Portfolio QR Code</h2>
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {qrMode === 'vcard'
                  ? 'Encodes your public contact card (vCard) from saved profile data.'
                  : 'Scan to open your public portfolio directly.'}
              </p>

              <div className="mt-3 inline-flex rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setQrMode('portfolio')}
                  className={`rounded-full px-3 py-1 font-medium transition-colors ${
                    qrMode === 'portfolio'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Portfolio Link
                </button>
                <button
                  type="button"
                  onClick={() => setQrMode('vcard')}
                  className={`rounded-full px-3 py-1 font-medium transition-colors ${
                    qrMode === 'vcard'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Contact Card
                </button>
              </div>

              {qrMatrix.length > 0 ? (
                <div className="mx-auto mt-4 inline-block rounded-xl border border-[var(--border-subtle)] bg-white p-3 shadow-sm">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox={`0 0 ${qrMatrix.length + 8} ${qrMatrix.length + 8}`}
                    width={196}
                    height={196}
                    role="img"
                    aria-label="Portfolio QR Code"
                    shapeRendering="crispEdges"
                  >
                    <rect width="100%" height="100%" fill="#ffffff" />
                    <g fill="#111827">
                      {qrMatrix.map((row, rIdx) =>
                        row.map((cell, cIdx) =>
                          cell ? (
                            <rect
                              key={`${rIdx}-${cIdx}`}
                              x={cIdx + 4}
                              y={rIdx + 4}
                              width={1}
                              height={1}
                            />
                          ) : null,
                        ),
                      )}
                    </g>
                  </svg>
                </div>
              ) : (
                <p className="mt-6 text-xs text-[var(--text-secondary)]">
                  Set your profile slug to generate a QR code.
                </p>
              )}

              {qrMatrix.length > 0 && (
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <PillButton
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      downloadQrPng(
                        qrMatrix,
                        `${profile?.slug || 'folio360'}-portfolio-qr.png`,
                      )
                    }
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download PNG
                  </PillButton>
                  <PillButton
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      downloadQrSvg(
                        qrMatrix,
                        `${profile?.slug || 'folio360'}-portfolio-qr.svg`,
                      )
                    }
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download SVG
                  </PillButton>
                </div>
              )}
            </div>

            {/* Portfolio Analytics Card */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-6">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-[var(--text-secondary)]" />
                <h2 className="font-serif text-xl text-[var(--text-primary)]">
                  Portfolio Analytics
                </h2>
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Privacy-conscious view counts (no visitor IP or PII stored).
              </p>

              {analytics ? (
                <>
                  <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                      <div className="font-serif text-2xl text-[var(--text-primary)]">
                        {analytics.total_views}
                      </div>
                      <div className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                        Total Views
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                      <div className="font-serif text-2xl text-[var(--text-primary)]">
                        {analytics.views_last_7_days}
                      </div>
                      <div className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                        Last 7d
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                      <div className="font-serif text-2xl text-[var(--text-primary)]">
                        {analytics.views_last_30_days}
                      </div>
                      <div className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                        Last 30d
                      </div>
                    </div>
                  </div>

                  {analytics.trend.length > 0 && (
                    <div className="mt-4">
                      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                        14-Day View Trend
                      </p>
                      <div className="mt-2 flex h-16 items-end gap-1">
                        {analytics.trend.map((pt) => (
                          <div
                            key={pt.date}
                            title={`${pt.date}: ${pt.views} views`}
                            className="flex-1 rounded-t bg-[var(--text-primary)]/80"
                            style={{
                              height: `${Math.max(8, Math.round((pt.views / maxTrendViews) * 100))}%`,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {analytics.recent_views.length > 0 && (
                    <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                      <button
                        type="button"
                        aria-expanded={recentViewsExpanded}
                        aria-controls="portfolio-recent-views-list"
                        onClick={() => setRecentViewsExpanded((prev) => !prev)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 -mx-2 text-left transition-colors hover:bg-[var(--bg-main)]/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)] cursor-pointer"
                      >
                        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                          Recent Views
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className={`h-3.5 w-3.5 text-[var(--text-secondary)] transition-transform duration-200 ${
                            recentViewsExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      <div
                        id="portfolio-recent-views-list"
                        aria-hidden={!recentViewsExpanded}
                        className={`grid transition-all duration-200 ease-in-out ${
                          recentViewsExpanded
                            ? 'mt-2 grid-rows-[1fr] opacity-100'
                            : 'grid-rows-[0fr] opacity-0'
                        }`}
                      >
                        <div className="overflow-hidden">
                          {recentViewsExpanded && (
                            <ul className="space-y-1.5 pb-0.5 text-xs text-[var(--text-secondary)]">
                              {analytics.recent_views.slice(0, 10).map((v, idx) => (
                                <li
                                  key={`${v.viewed_at}-${idx}`}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="truncate capitalize text-[var(--text-primary)]/85">
                                    {v.source === 'qr' ? 'QR Scan' : v.source}
                                    {v.referrer_domain ? ` · ${v.referrer_domain}` : ''}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)]">
                                    {new Date(v.viewed_at).toLocaleDateString()}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="mt-4 text-xs text-[var(--text-secondary)]">
                  No view data recorded yet.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <CreateShareLinkModal
        isOpen={showLinkModal}
        onClose={() => setShowLinkModal(false)}
        onCreated={handleLinkCreated}
      />
    </div>
  );
};
