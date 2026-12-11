import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Award,
  Briefcase,
  FileText,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GraduationCap,
  Share2,
  Sparkles,
  Upload,
  User,
} from 'lucide-react';
import { Link, useOutletContext } from 'react-router-dom';
import { useAuth } from '@/app/AuthContext';
import { ErrorState, LoadingState } from '@/design/components/EditorialStates';
import { StrandCanvas } from '@/design/strands/StrandCanvas';
import { DocumentThumbnail } from '@/features/certificates/DocumentThumbnail';
import { isDocumentReady } from '@/features/documents/DocumentStatusBadge';
import {
  formatDocumentCategory,
  formatFileSize,
} from '@/features/documents/DocumentUploadWidget';
import { DocumentUploadModal } from '@/features/overview/DocumentUploadModal';
import { resolveAvatarUrl } from '@/features/profile/profileHelpers';
import { useApiQuery } from '@/hooks/useApiQuery';
import type { WorkspaceOutletContext } from '@/layouts/WorkspaceLayout';
import { analyticsService, documentsService } from '@/services/api';
import type { Document } from '@/types/api';

const MAX_OVERVIEW_ACTIVITY = 4;

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const hours = Math.max(1, Math.floor(diffMs / 3_600_000));
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const CONTINUE_ICONS: Record<
  string,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  profile_setup: User,
  profile_details: User,
  education_records: GraduationCap,
  projects_update: FolderGit2,
  skills_added: Sparkles,
  experience_added: Briefcase,
  certificates_added: Award,
  documents_vault: FolderOpen,
  resume_generated: FileText,
};

interface QuickActionItem {
  label: string;
  to?: string;
  onClick?: () => void;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

export const OverviewPage: React.FC = () => {
  const { user } = useAuth();
  const workspaceCtx = useOutletContext<WorkspaceOutletContext | null>();
  const standaloneQuery = useApiQuery(
    () => analyticsService.getDashboard(),
    [],
    workspaceCtx === null,
  );
  const data = workspaceCtx ? workspaceCtx.dashboard : standaloneQuery.data;
  const loading = workspaceCtx ? workspaceCtx.dashboardLoading : standaloneQuery.loading;
  const error = workspaceCtx ? workspaceCtx.dashboardError : standaloneQuery.error;
  const refetch = workspaceCtx ? workspaceCtx.refetchDashboard : standaloneQuery.refetch;
  const [recentDocs, setRecentDocs] = useState<Document[]>([]);
  const [docsTotal, setDocsTotal] = useState<number | null>(null);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);

  const loadRecentDocs = useCallback(async () => {
    try {
      const res = await documentsService.list({ page: 1, page_size: 4 });
      setRecentDocs(res.items);
      setDocsTotal(res.total);
    } catch {
      // Non-fatal if documents fail to load separately
    }
  }, []);

  useEffect(() => {
    void loadRecentDocs();
  }, [loadRecentDocs]);

  useEffect(() => {
    const onInvalidate = () => {
      void loadRecentDocs();
    };
    window.addEventListener('folio360:dashboard-invalidate', onInvalidate);
    return () => window.removeEventListener('folio360:dashboard-invalidate', onInvalidate);
  }, [loadRecentDocs]);

  const handleDocumentUploaded = useCallback(
    (doc: Document) => {
      setRecentDocs((prev) => [doc, ...prev.filter((item) => item.id !== doc.id)].slice(0, 4));
      setDocsTotal((prev) => (prev ?? data?.counts.documents ?? 0) + 1);
      void loadRecentDocs();
      void refetch();
    },
    [data?.counts.documents, loadRecentDocs, refetch],
  );

  if (loading) {
    return (
      <div className="mx-auto max-w-[1120px] px-4 py-6 sm:px-6 sm:py-10 md:px-10">
        <LoadingState label="Loading dashboard overview" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-[1120px] px-4 py-6 sm:px-6 sm:py-10 md:px-10">
        <ErrorState error={error} onRetry={refetch} />
      </div>
    );
  }

  const avatarUrl = resolveAvatarUrl(user?.avatar_url ?? data.avatar_url ?? null);
  const displayName = user?.full_name || data.first_name;
  const profileSlug = data.slug || user?.slug || '';
  const initials = displayName
    .split(' ')
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const visibleActivities = data.recent_activity.slice(0, MAX_OVERVIEW_ACTIVITY);

  const quickActions: QuickActionItem[] = [
    {
      label: 'Upload Document',
      onClick: () => setUploadModalOpen(true),
      icon: Upload,
    },
    { label: 'Create Resume', to: '/workspace/resumes', icon: FileText },
    { label: 'Add Project', to: '/workspace/projects?action=new', icon: FolderPlus },
    { label: 'Share Profile', to: '/workspace/sharing', icon: Share2 },
  ];

  return (
    <div className="relative min-h-[calc(100dvh-58px)] md:min-h-[calc(100vh-68px)] overflow-hidden">
      <div className="relative z-10 mx-auto max-w-[1120px] px-4 py-5 sm:px-6 sm:py-8 md:px-10 md:py-10">
        {/* Personalized Greeting + Compact Mobile Identity Card */}
        <div className="flex flex-col gap-4 sm:gap-5">
          <div className="max-w-xl">
            <h1 className="font-serif text-[2rem] leading-[1.12] tracking-[-0.01em] text-[var(--text-primary)] sm:text-4xl md:text-[2.75rem]">
              {getGreeting()}, {data.first_name}.
            </h1>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Continue building your digital identity.
            </p>
          </div>

          <Link
            to="/workspace/profile"
            className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]/95 p-3 active:bg-[var(--bg-secondary)] lg:hidden"
          >
            <div className="flex min-w-0 items-center gap-3">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={`${displayName} profile portrait`}
                  className="h-11 w-11 shrink-0 rounded-full border border-[var(--border-medium)] object-cover"
                />
              ) : (
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-secondary)] font-serif text-base text-[var(--text-primary)]">
                  {initials}
                </span>
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                  {displayName}
                </p>
                <p className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                  {profileSlug ? `folio360.in/@${profileSlug}` : 'Set up your public handle'}
                </p>
              </div>
            </div>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          </Link>
        </div>

        {/* Editorial 3-column layout */}
        <div className="mt-6 sm:mt-8 grid grid-cols-1 gap-7 sm:gap-8 lg:grid-cols-12">
          {/* Left profile visual card: uploaded photo replaces the card strand animation; removing restores it */}
          <div className="hidden lg:block lg:col-span-3">
            <div className="relative h-[320px] w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={`${displayName} profile portrait`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <StrandCanvas variant="dashboard-card" className="h-full w-full" />
              )}
            </div>
          </div>

          {/* Center column: Progress + Continue Working On + Compact Recent Activity */}
          <div className="lg:col-span-5 flex flex-col gap-7">
            {/* Profile Completion */}
            <section aria-labelledby="progress-heading">
              <div className="flex items-baseline justify-between">
                <h2
                  id="progress-heading"
                  className="font-serif text-[1.35rem] text-[var(--text-primary)]"
                >
                  Your Progress
                </h2>
                <span className="font-mono text-sm font-medium text-[var(--text-primary)]">
                  {data.completeness.percent}%
                </span>
              </div>

              <div
                role="progressbar"
                aria-valuenow={data.completeness.percent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--progress-track)]"
              >
                <div
                  className="h-full rounded-full bg-[var(--progress-fill)] transition-all duration-500"
                  style={{ width: `${data.completeness.percent}%` }}
                />
              </div>
            </section>

            {/* Continue Working On */}
            <section aria-labelledby="continue-heading">
              <h2
                id="continue-heading"
                className="font-serif text-[1.35rem] text-[var(--text-primary)]"
              >
                Continue Working On
              </h2>

              <div className="mt-2.5 flex flex-col gap-2">
                {data.continue_items.length === 0 ? (
                  <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 py-2.5 text-sm text-[var(--text-secondary)]">
                    All core portfolio sections have records. Keep adding updates as you grow.
                  </p>
                ) : (
                  data.continue_items.map((item) => {
                    const Icon = CONTINUE_ICONS[item.key] ?? FileText;
                    return (
                      <Link
                        key={item.key}
                        to={item.action_route}
                        className="group flex min-h-[46px] items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 py-2.5 text-sm transition-colors hover:border-[var(--border-medium)] hover:bg-[var(--bg-secondary)]/55 active:bg-[var(--bg-secondary)]/80"
                      >
                        <span className="flex items-center gap-3 text-[var(--text-primary)]">
                          <Icon
                            className="h-4 w-4 text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                            strokeWidth={1.6}
                          />
                          <span>{item.label}</span>
                        </span>
                        <ArrowRight className="h-4 w-4 text-[var(--text-secondary)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)]" />
                      </Link>
                    );
                  })
                )}
              </div>
            </section>

            {/* Compact Recent Activity */}
            <section aria-labelledby="activity-heading">
              <div className="flex items-baseline justify-between border-b border-[var(--border-subtle)] pb-2">
                <h2
                  id="activity-heading"
                  className="font-serif text-[1.35rem] text-[var(--text-primary)]"
                >
                  Recent Activity
                </h2>
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-secondary)]">
                  {data.counts.projects} projects · {docsTotal ?? data.counts.documents} docs
                </span>
              </div>

              {visibleActivities.length === 0 ? (
                <p className="py-3 text-sm text-[var(--text-secondary)]">
                  No recent activity yet. Add records or upload a document to get started.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border-subtle)]">
                  {visibleActivities.map((event) => (
                    <li
                      key={event.id}
                      className="flex items-center justify-between gap-4 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[var(--text-primary)]">{event.label}</p>
                        <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                          {event.verb} · {event.entity_type.replace('_', ' ')}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)]">
                        {formatRelativeTime(event.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Right column: Quick Actions + Public Profile */}
          <div className="lg:col-span-4 lg:border-l lg:border-[var(--border-subtle)] lg:pl-8">
            <section aria-labelledby="quick-actions-heading">
              <h2
                id="quick-actions-heading"
                className="font-serif text-[1.35rem] text-[var(--text-primary)]"
              >
                Quick Actions
              </h2>

              <div className="mt-2.5 divide-y divide-[var(--border-subtle)] border-b border-[var(--border-subtle)]">
                {quickActions.map((action) => {
                  const Icon = action.icon;
                  const rowClass =
                    'group flex min-h-[46px] w-full items-center justify-between rounded-sm py-3 text-left text-sm text-[var(--text-primary)] transition-colors hover:text-[var(--accent)] active:bg-[var(--bg-secondary)]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-main)] cursor-pointer';
                  if (action.to) {
                    return (
                      <Link key={action.label} to={action.to} className={rowClass}>
                        <span>{action.label}</span>
                        <Icon
                          className="h-4 w-4 shrink-0 text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text-primary)]"
                          strokeWidth={1.6}
                        />
                      </Link>
                    );
                  }
                  return (
                    <button
                      key={action.label}
                      type="button"
                      onClick={action.onClick}
                      className={rowClass}
                    >
                      <span>{action.label}</span>
                      <Icon
                        className="h-4 w-4 shrink-0 text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text-primary)]"
                        strokeWidth={1.6}
                      />
                    </button>
                  );
                })}
              </div>

              <div className="mt-6 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/55 p-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-secondary)]">
                  PUBLIC PROFILE
                </p>
                <p className="mt-1.5 font-mono text-xs text-[var(--text-primary)]">
                  {profileSlug ? `folio360.in/@${profileSlug}` : 'Username not set yet'}
                </p>
                <Link
                  to="/workspace/profile"
                  className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)] hover:underline"
                >
                  Manage profile &amp; visibility
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </section>
          </div>
        </div>

        {/* Compact Recent Documents */}
        <section
          aria-labelledby="recent-docs-heading"
          className="mt-8 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]/95 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              id="recent-docs-heading"
              className="font-serif text-[1.25rem] text-[var(--text-primary)]"
            >
              Recent Documents ({docsTotal ?? recentDocs.length})
            </h2>
            <div className="flex flex-wrap items-center gap-3 sm:gap-4">
              <button
                type="button"
                onClick={() => setUploadModalOpen(true)}
                className="inline-flex min-h-[36px] sm:min-h-0 cursor-pointer items-center gap-1.5 py-1 font-mono text-xs text-[var(--text-primary)] hover:text-[var(--accent)]"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload
              </button>
              <Link
                to="/workspace/documents/ai-sort"
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 py-1 font-mono text-xs text-[var(--accent)] hover:opacity-80"
              >
                <Sparkles className="h-3.5 w-3.5" />
                AI Sort
              </Link>
              <Link
                to="/workspace/documents"
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 py-1 font-mono text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Open Vault
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {recentDocs.length === 0 ? (
            <p className="mt-3 text-xs text-[var(--text-secondary)]">
              No documents uploaded yet.
            </p>
          ) : (
            <ul className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {recentDocs.map((doc) => {
                const ready = isDocumentReady(doc);
                return (
                  <li
                    key={doc.id}
                    className="flex items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2.5 text-xs"
                  >
                    {ready ? (
                      <DocumentThumbnail doc={doc} size="sm" />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)]"
                      >
                        <FileText className="h-4 w-4 text-[var(--text-secondary)]" />
                      </div>
                    )}
                    <Link
                      to="/workspace/documents"
                      className="min-w-0 flex-1 hover:underline"
                    >
                      <p className="truncate font-medium text-[var(--text-primary)]">{doc.title}</p>
                      <p className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-secondary)]">
                        {formatDocumentCategory(doc.category)} · {formatFileSize(doc.size_bytes)}
                      </p>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <DocumentUploadModal
        open={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
        onUploaded={handleDocumentUploaded}
      />
    </div>
  );
};
