import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Clock,
  Download,
  ExternalLink,
  FileText,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { LoadingState } from '@/design/components/EditorialStates';
import { FolioLogo } from '@/design/components/FolioLogo';
import { PillButton } from '@/design/components/PillButton';
import { ThemeToggle } from '@/design/components/ThemeToggle';
import { StrandCanvas } from '@/design/strands/StrandCanvas';
import { resolveAvatarUrl } from '@/features/profile/profileHelpers';
import { PublicCredentialsSection } from '@/features/profile/public/PublicCredentialsSection';
import { PublicEducationSection } from '@/features/profile/public/PublicEducationSection';
import { PublicExperienceSection } from '@/features/profile/public/PublicExperienceSection';
import { PublicHeroVisualFallback } from '@/features/profile/public/PublicHeroVisualFallback';
import { PublicProjectsSection } from '@/features/profile/public/PublicProjectsSection';
import { PublicSectionHeader } from '@/features/profile/public/PublicSectionHeader';
import {
  PublicSectionNav,
  type SectionNavItem,
} from '@/features/profile/public/PublicSectionNav';
import { PublicSkillsSection } from '@/features/profile/public/PublicSkillsSection';
import type { SkillGroup } from '@/features/profile/public/resolvePublicProfileSections';
import { sharingService } from '@/services/api/sharing.service';
import type { PublicProfile, SharedBundle, ShareItemType } from '@/types/api';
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

function formatBytes(raw: unknown): string | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  if (raw < 1024) return `${raw} B`;
  if (raw < 1024 * 1024) return `${Math.round(raw / 1024)} KB`;
  return `${(raw / (1024 * 1024)).toFixed(1)} MB`;
}

function asString(val: unknown): string | null {
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

function normalizeSkillGroupKey(rawCategory: string): {
  key: string;
  label: string;
  order: number;
} {
  const normalized = rawCategory.trim().toLowerCase();
  if (normalized === 'technical' || normalized === 'domain' || normalized === 'core') {
    return { key: 'technical', label: 'Domain & Technical Expertise', order: 0 };
  }
  if (normalized === 'tool' || normalized === 'tools' || normalized === 'software') {
    return { key: 'tool', label: 'Tools, Software & Equipment', order: 1 };
  }
  if (normalized === 'soft' || normalized === 'communication' || normalized === 'workplace') {
    return { key: 'soft', label: 'Workplace & Soft Skills', order: 2 };
  }
  const readable = rawCategory
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
  return { key: normalized || 'other', label: readable || 'Additional Skills', order: 3 };
}

type BundleItem = SharedBundle['items'][number];

function getItemData(item: BundleItem): Record<string, unknown> {
  if ('data' in item && item.data && typeof item.data === 'object') {
    return item.data;
  }
  return item as unknown as Record<string, unknown>;
}

interface SharedDocumentEntry {
  id: string | null;
  title: string;
  category: string;
  mimeType: string;
  filename: string | null;
  sizeLabel: string | null;
  notes: string | null;
}

interface SharedResumeEntry {
  id: string;
  title: string;
  targetRole: string | null;
  summary: string | null;
  status: string | null;
}

export const SharedBundlePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const [bundle, setBundle] = useState<SharedBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [openingDocId, setOpeningDocId] = useState<string | null>(null);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const [loadedAvatarUrl, setLoadedAvatarUrl] = useState<string | null>(null);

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

  const resolvedBundle = useMemo(() => {
    if (!bundle) return null;

    const byType = new Map<ShareItemType, BundleItem[]>();
    for (const item of bundle.items) {
      const list = byType.get(item.type) ?? [];
      list.push(item);
      byType.set(item.type, list);
    }

    const experienceItems: NonNullable<PublicProfile['sections']['experience']> = (
      byType.get('experience') ?? []
    ).map((item) => {
      const d = getItemData(item);
      return {
        type: asString(d.type) ?? 'other',
        organization: asString(d.organization) ?? 'Organization',
        role: asString(d.role) ?? 'Role',
        location: asString(d.location),
        is_remote: Boolean(d.is_remote),
        organization_url: null,
        start_date: asString(d.start_date) ?? '',
        end_date: asString(d.end_date),
        is_current: Boolean(d.is_current),
        description: asString(d.description),
        highlights: asStringArray(d.highlights),
      };
    });

    const projectItems: NonNullable<PublicProfile['sections']['projects']> = (
      byType.get('project') ?? []
    ).map((item) => {
      const d = getItemData(item);
      return {
        title: asString(d.title) ?? 'Project',
        summary: asString(d.summary) ?? '',
        description: asString(d.description) ?? undefined,
        category: asString(d.category) ?? 'project',
        technologies: asStringArray(d.technologies),
        images: [],
        github_url: asString(d.github_url) ?? undefined,
        live_url: asString(d.live_url) ?? undefined,
        start_date: asString(d.start_date) ?? undefined,
        end_date: asString(d.end_date) ?? undefined,
        featured: false,
      };
    });

    const rawSkills: NonNullable<PublicProfile['sections']['skills']> = (
      byType.get('skill') ?? []
    ).map((item) => {
      const d = getItemData(item);
      return {
        name: asString(d.name) ?? 'Skill',
        category: asString(d.category) ?? 'technical',
        proficiency: asString(d.proficiency),
      };
    });

    const skillGroupsMap = new Map<string, SkillGroup & { order: number }>();
    for (const skill of rawSkills) {
      const meta = normalizeSkillGroupKey(skill.category);
      const existing = skillGroupsMap.get(meta.key);
      if (existing) {
        existing.items.push(skill);
      } else {
        skillGroupsMap.set(meta.key, {
          key: meta.key,
          label: meta.label,
          order: meta.order,
          items: [skill],
        });
      }
    }
    const skillGroups: SkillGroup[] = Array.from(skillGroupsMap.values())
      .sort((a, b) => a.order - b.order)
      .map(({ key, label, items }) => ({ key, label, items }));

    const educationItems: NonNullable<PublicProfile['sections']['education']> = (
      byType.get('education') ?? []
    ).map((item) => {
      const d = getItemData(item);
      return {
        institution: asString(d.institution) ?? 'Institution',
        university_or_board: asString(d.university_or_board),
        education_level: (asString(d.education_level) as PublicProfile['sections']['education'] extends (infer E)[] ? E extends { education_level?: infer L } ? L : never : never) ?? null,
        degree: asString(d.degree) ?? 'Degree',
        branch: asString(d.branch),
        specialization: asString(d.specialization),
        start_year: typeof d.start_year === 'number' ? d.start_year : null,
        end_year: typeof d.end_year === 'number' ? d.end_year : null,
        is_current: Boolean(d.is_current),
        description: asString(d.description),
        achievements: [],
      };
    });

    const certificateItems: NonNullable<PublicProfile['sections']['certificates']> = (
      byType.get('certificate') ?? []
    ).map((item) => {
      const d = getItemData(item);
      const verificationUrl = asString(d.verification_url);
      return {
        name: asString(d.name) ?? 'Certificate',
        issuer: asString(d.issuer) ?? 'Issuer',
        category: asString(d.category) ?? undefined,
        issue_date: asString(d.issue_date),
        expiry_date: asString(d.expiry_date),
        credential_id: asString(d.credential_id),
        verification_url: verificationUrl,
        verification_status: verificationUrl ? 'link_provided' : 'self_reported',
      };
    });

    const achievementItems: NonNullable<PublicProfile['sections']['achievements']> = (
      byType.get('achievement') ?? []
    ).map((item) => {
      const d = getItemData(item);
      return {
        title: asString(d.title) ?? 'Achievement',
        category: asString(d.category) ?? 'other',
        organization: asString(d.organization),
        date: asString(d.date),
        description: asString(d.description),
      };
    });

    const documentItems: SharedDocumentEntry[] = (byType.get('document') ?? []).map(
      (item) => {
        const d = getItemData(item);
        return {
          id: asString(d.id) ?? (typeof item.id === 'string' ? item.id : null),
          title: asString(d.title) ?? 'Shared Document',
          category: (asString(d.category) ?? 'document').replace(/_/g, ' '),
          mimeType: asString(d.mime_type) ?? '',
          filename: asString(d.original_filename),
          sizeLabel: formatBytes(d.size_bytes),
          notes: asString(d.notes),
        };
      },
    );

    const resumeItems: SharedResumeEntry[] = (byType.get('resume') ?? []).map(
      (item, idx) => {
        const d = getItemData(item);
        return {
          id: typeof item.id === 'string' ? item.id : `resume-${idx}`,
          title: asString(d.title) ?? 'Shared Resume',
          targetRole: asString(d.target_role),
          summary: asString(d.summary),
          status: asString(d.status),
        };
      },
    );

    let credentialsTitle = 'Certificates & Achievements';
    if (certificateItems.length > 0 && achievementItems.length === 0) {
      credentialsTitle = 'Certificates';
    } else if (achievementItems.length > 0 && certificateItems.length === 0) {
      credentialsTitle = 'Achievements';
    }

    const rawSections: { id: string; label: string; count?: number }[] = [];
    if (experienceItems.length > 0) {
      rawSections.push({ id: 'experience', label: 'Experience', count: experienceItems.length });
    }
    if (projectItems.length > 0) {
      rawSections.push({ id: 'projects', label: 'Projects', count: projectItems.length });
    }
    if (rawSkills.length > 0) {
      rawSections.push({ id: 'skills', label: 'Skills', count: rawSkills.length });
    }
    if (educationItems.length > 0) {
      rawSections.push({ id: 'education', label: 'Education', count: educationItems.length });
    }
    if (certificateItems.length + achievementItems.length > 0) {
      rawSections.push({
        id: 'credentials',
        label: credentialsTitle,
        count: certificateItems.length + achievementItems.length,
      });
    }
    if (documentItems.length > 0) {
      rawSections.push({ id: 'documents', label: 'Documents', count: documentItems.length });
    }
    if (resumeItems.length > 0) {
      rawSections.push({ id: 'resumes', label: 'Resumes', count: resumeItems.length });
    }

    const navSections: SectionNavItem[] = [];
    const indexMap: Record<string, string> = {};
    rawSections.forEach((sec, idx) => {
      const indexLabel = String(idx + 1).padStart(2, '0');
      navSections.push({ ...sec, indexLabel });
      indexMap[sec.id] = indexLabel;
    });

    return {
      experienceItems,
      projectItems,
      skillGroups,
      totalSkills: rawSkills.length,
      educationItems,
      certificateItems,
      achievementItems,
      credentialsTitle,
      documentItems,
      resumeItems,
      navSections,
      indexMap,
    };
  }, [bundle]);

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

  const safeAvatarUrl = bundle ? resolveAvatarUrl(bundle.owner.avatar_url) : null;
  const showPhoto = Boolean(safeAvatarUrl && failedAvatarUrl !== safeAvatarUrl);
  const isPhotoLoaded = Boolean(safeAvatarUrl && loadedAvatarUrl === safeAvatarUrl);

  return (
    <div className="relative flex min-h-screen flex-col overflow-x-clip bg-[var(--bg-main)] text-[var(--text-primary)]">
      <a
        href="#shared-bundle-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-[var(--btn-primary-bg)] focus:px-4 focus:py-2 focus:text-xs focus:font-medium focus:text-[var(--btn-primary-text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
      >
        Skip to shared content
      </a>

      {/* Editorial Masthead matching PublicProfilePage */}
      <header className="relative z-10 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]/92 backdrop-blur-xs">
        <div className="mx-auto flex min-h-16 max-w-[1200px] flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-6 py-2.5 md:px-10">
          <FolioLogo to="/" size="sm" />

          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            {bundle && (
              <span className="hidden lg:inline-block font-mono text-[11px] tracking-[0.02em] text-[var(--text-secondary)]">
                Private Share · Expires {formatExpiry(bundle.expires_at)}
              </span>
            )}
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main id="shared-bundle-main" className="relative z-10 flex-1">
        {loading ? (
          <div className="mx-auto max-w-[1200px] px-6 py-12 md:px-10">
            <LoadingState label="Loading shared portfolio" />
          </div>
        ) : error || !bundle || !resolvedBundle ? (
          <div className="mx-auto max-w-md px-6 py-20 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-secondary)]">
              <Lock className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
            </div>
            <h1 className="mt-5 font-serif text-3xl text-[var(--text-primary)]">
              Share link unavailable
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
              {error ?? 'This private share link is invalid, expired, or has been revoked.'}
            </p>
            <div className="mt-7 flex justify-center">
              <PillButton to="/" variant="secondary" size="sm">
                Return to Folio360
              </PillButton>
            </div>
          </div>
        ) : (
          <>
            {/* Open Editorial Hero Spread with Subtle Strand Atmosphere */}
            <div className="relative overflow-hidden">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-45"
              >
                <StrandCanvas variant="subtle" className="h-full w-full" />
              </div>

              <div className="relative z-10 mx-auto max-w-[1200px] px-6 md:px-10">
                <section
                  aria-label="Shared portfolio overview"
                  className="py-10 sm:py-14 md:py-16 lg:py-20"
                >
                  <div className="grid grid-cols-1 gap-8 sm:grid-cols-12 sm:items-center lg:gap-12">
                    {/* Editorial Typography Column */}
                    <div className="sm:col-span-7 md:col-span-8">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--accent)]">
                        <span aria-hidden="true" className="h-px w-8 bg-[var(--accent)]" />
                        <span>Private Share</span>
                        <span aria-hidden="true" className="text-[var(--border-medium)]">
                          /
                        </span>
                        <span className="text-[var(--text-secondary)]">{bundle.label}</span>
                      </div>

                      <h1 className="mt-4 font-serif text-5xl leading-[0.98] tracking-[-0.025em] text-[var(--text-primary)] sm:text-5xl md:text-6xl lg:text-[4.5rem]">
                        {bundle.owner.full_name}
                      </h1>

                      {bundle.owner.headline && (
                        <p className="mt-4 max-w-2xl text-base leading-relaxed text-[var(--text-secondary)] sm:mt-5 sm:text-lg lg:text-xl">
                          {bundle.owner.headline}
                        </p>
                      )}

                      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-[var(--text-secondary)]">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                          {bundle.items.length} curated{' '}
                          {bundle.items.length === 1 ? 'item' : 'items'}
                        </span>
                        <span aria-hidden="true" className="text-[var(--border-medium)]">
                          ·
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                          Expires {formatExpiry(bundle.expires_at)}
                        </span>
                        <span aria-hidden="true" className="text-[var(--border-medium)]">
                          ·
                        </span>
                        <span>
                          {bundle.allow_download ? 'Downloads allowed' : 'View only'}
                        </span>
                      </div>
                    </div>

                    {/* Dedicated Editorial Portrait / Animated Fallback Column */}
                    <div className="order-first sm:order-last sm:col-span-5 sm:flex sm:justify-end md:col-span-4">
                      <div className="w-28 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]/85 p-1.5 sm:w-48 md:w-56 lg:w-[272px]">
                        <div className="relative aspect-[5/6] overflow-hidden rounded-xl bg-[var(--bg-secondary)]">
                          {showPhoto && safeAvatarUrl ? (
                            <img
                              src={safeAvatarUrl}
                              alt={`${bundle.owner.full_name} portrait`}
                              decoding="async"
                              fetchPriority="high"
                              onLoad={() => setLoadedAvatarUrl(safeAvatarUrl)}
                              onError={() => setFailedAvatarUrl(safeAvatarUrl)}
                              className={`h-full w-full object-cover object-center transition-opacity duration-300 motion-reduce:transition-none ${
                                isPhotoLoaded ? 'opacity-100' : 'opacity-95'
                              }`}
                            />
                          ) : (
                            <PublicHeroVisualFallback />
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            </div>

            {/* Integrated Sticky Editorial Section Index */}
            <PublicSectionNav sections={resolvedBundle.navSections} />

            {docError && (
              <div className="mx-auto mt-6 max-w-[1200px] px-6 md:px-10">
                <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-text)]">
                  {docError}
                </div>
              </div>
            )}

            {bundle.items.length === 0 ? (
              <div className="mx-auto max-w-md px-6 py-20 text-center">
                <FileText className="mx-auto h-7 w-7 text-[var(--text-secondary)]" />
                <h2 className="mt-3 font-serif text-2xl text-[var(--text-primary)]">
                  No items in this bundle
                </h2>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                  The owner has not attached any portfolio items to this shared link.
                </p>
                <div className="mt-6">
                  <Link
                    to="/"
                    className="text-xs font-medium text-[var(--accent)] underline underline-offset-4"
                  >
                    Explore Folio360
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <PublicExperienceSection
                  items={resolvedBundle.experienceItems}
                  indexLabel={resolvedBundle.indexMap.experience}
                />

                <PublicProjectsSection
                  items={resolvedBundle.projectItems}
                  indexLabel={resolvedBundle.indexMap.projects}
                />

                <PublicSkillsSection
                  groups={resolvedBundle.skillGroups}
                  totalCount={resolvedBundle.totalSkills}
                  indexLabel={resolvedBundle.indexMap.skills}
                />

                <PublicEducationSection
                  items={resolvedBundle.educationItems}
                  indexLabel={resolvedBundle.indexMap.education}
                />

                <PublicCredentialsSection
                  title={resolvedBundle.credentialsTitle}
                  certificates={resolvedBundle.certificateItems}
                  achievements={resolvedBundle.achievementItems}
                  indexLabel={resolvedBundle.indexMap.credentials}
                />

                {resolvedBundle.documentItems.length > 0 && (
                  <section
                    id="documents"
                    aria-labelledby="documents-heading"
                    className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
                  >
                    <div className="mx-auto max-w-[1200px] px-6 md:px-10">
                      <PublicSectionHeader
                        headingId="documents-heading"
                        indexLabel={resolvedBundle.indexMap.documents}
                        eyebrow="Shared Vault"
                        title="Documents"
                        count={resolvedBundle.documentItems.length}
                      />

                      <div className="mt-10 grid grid-cols-1 gap-x-10 gap-y-10 md:grid-cols-2">
                        {resolvedBundle.documentItems.map((doc, idx) => {
                          const displayIndex = String(idx + 1).padStart(2, '0');
                          const meta = [doc.filename, doc.mimeType, doc.sizeLabel]
                            .filter(Boolean)
                            .join(' · ');

                          return (
                            <article
                              key={`${doc.id ?? doc.title}-${idx}`}
                              className="flex flex-col border-t border-[var(--border-subtle)] pt-6"
                            >
                              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--accent)]">
                                <span>{displayIndex}</span>
                                <span aria-hidden="true" className="text-[var(--border-medium)]">
                                  /
                                </span>
                                <span className="text-[var(--text-secondary)]">
                                  {doc.category}
                                </span>
                              </div>

                              <h3 className="mt-2.5 font-serif text-2xl leading-snug text-[var(--text-primary)]">
                                {doc.title}
                              </h3>

                              {meta && (
                                <p className="mt-1.5 truncate font-mono text-[11px] text-[var(--text-secondary)]">
                                  {meta}
                                </p>
                              )}

                              {doc.notes && (
                                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                                  {doc.notes}
                                </p>
                              )}

                              {doc.id && (
                                <div className="mt-auto flex flex-wrap items-center gap-3 pt-5">
                                  <PillButton
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    disabled={openingDocId === doc.id}
                                    onClick={() => handleOpenDocument(doc.id!, 'inline')}
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    {openingDocId === doc.id ? 'Opening...' : 'Preview'}
                                  </PillButton>
                                  {bundle.allow_download && (
                                    <PillButton
                                      type="button"
                                      variant="primary"
                                      size="sm"
                                      disabled={openingDocId === doc.id}
                                      onClick={() => handleOpenDocument(doc.id!, 'attachment')}
                                    >
                                      <Download className="h-3.5 w-3.5" />
                                      Download
                                    </PillButton>
                                  )}
                                </div>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  </section>
                )}

                {resolvedBundle.resumeItems.length > 0 && (
                  <section
                    id="resumes"
                    aria-labelledby="resumes-heading"
                    className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
                  >
                    <div className="mx-auto max-w-[1200px] px-6 md:px-10">
                      <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
                        <div className="lg:col-span-4">
                          <PublicSectionHeader
                            headingId="resumes-heading"
                            indexLabel={resolvedBundle.indexMap.resumes}
                            eyebrow="Curriculum Vitae"
                            title="Resumes"
                            count={resolvedBundle.resumeItems.length}
                            layout="side"
                          />
                        </div>

                        <div className="lg:col-span-8">
                          <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] lg:border-t-0">
                            {resolvedBundle.resumeItems.map((res, idx) => (
                              <li key={`${res.id}-${idx}`} className="py-6 first:pt-0 last:pb-0">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <h3 className="font-serif text-2xl text-[var(--text-primary)]">
                                    {res.title}
                                  </h3>
                                  {res.targetRole && (
                                    <span className="font-mono text-xs text-[var(--accent)]">
                                      {res.targetRole}
                                    </span>
                                  )}
                                </div>
                                {res.summary && (
                                  <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
                                    {res.summary}
                                  </p>
                                )}
                              </li>
                            ))}
                          </ol>
                        </div>
                      </div>
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        )}
      </main>

      {bundle && (
        <footer className="relative z-10 border-t border-[var(--border-subtle)] py-6">
          <div className="mx-auto flex max-w-[1200px] items-center justify-between px-6 text-xs text-[var(--text-secondary)] md:px-10">
            <span>Shared privately via Folio360</span>
            <span className="font-mono text-[11px]">
              {bundle.label} · Expires {formatExpiry(bundle.expires_at)}
            </span>
          </div>
        </footer>
      )}
    </div>
  );
};
