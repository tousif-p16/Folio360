import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Briefcase,
  Check,
  FileBadge2,
  FileText,
  FolderGit2,
  GraduationCap,
  Search,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import {
  achievementsService,
  certificatesService,
  documentsService,
  educationService,
  experienceService,
  projectsService,
  resumesService,
  sharingService,
  skillsService,
} from '@/services/api';
import type { SkillRecord } from '@/services/api/skills.service';
import type {
  Achievement,
  Certificate,
  Document,
  Education,
  Experience,
  Project,
  ResumeSummary,
  ShareItemType,
  ShareLink,
  UUID,
} from '@/types/api';

type PickerCategory =
  | 'project'
  | 'document'
  | 'education'
  | 'experience'
  | 'certificate'
  | 'skill'
  | 'achievement'
  | 'resume';

interface SelectableEntry {
  key: string;
  type: PickerCategory;
  id: UUID;
  title: string;
  subtitle: string;
  searchText: string;
  disabled?: boolean;
  disabledReason?: string;
}

interface CategoryConfig {
  type: PickerCategory;
  label: string;
  singular: string;
  emptyHint: string;
  icon: React.ComponentType<{ className?: string }>;
}

const CATEGORY_CONFIGS: CategoryConfig[] = [
  {
    type: 'project',
    label: 'Projects',
    singular: 'Project',
    emptyHint: 'No projects added yet.',
    icon: FolderGit2,
  },
  {
    type: 'document',
    label: 'Documents',
    singular: 'Document',
    emptyHint: 'No documents uploaded to Document Vault yet.',
    icon: FileText,
  },
  {
    type: 'education',
    label: 'Education',
    singular: 'Education',
    emptyHint: 'No education records added yet.',
    icon: GraduationCap,
  },
  {
    type: 'experience',
    label: 'Experience',
    singular: 'Experience',
    emptyHint: 'No experience records added yet.',
    icon: Briefcase,
  },
  {
    type: 'certificate',
    label: 'Certificates',
    singular: 'Certificate',
    emptyHint: 'No certificates added yet.',
    icon: Award,
  },
  {
    type: 'skill',
    label: 'Skills',
    singular: 'Skill',
    emptyHint: 'No skills added yet.',
    icon: Sparkles,
  },
  {
    type: 'achievement',
    label: 'Achievements',
    singular: 'Achievement',
    emptyHint: 'No achievements added yet.',
    icon: Trophy,
  },
  {
    type: 'resume',
    label: 'Resumes',
    singular: 'Resume',
    emptyHint: 'No resumes created yet.',
    icon: FileBadge2,
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function makeKey(type: PickerCategory, id: UUID): string {
  return `${type}:${id}`;
}

interface CreateShareLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (created: ShareLink) => void;
}

export const CreateShareLinkModal: React.FC<CreateShareLinkModalProps> = ({
  isOpen,
  onClose,
  onCreated,
}) => {
  const [label, setLabel] = useState('');
  const [days, setDays] = useState(7);
  const [allowDownload, setAllowDownload] = useState(false);
  const [activeTab, setActiveTab] = useState<PickerCategory>('project');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [itemsByCategory, setItemsByCategory] = useState<
    Record<PickerCategory, SelectableEntry[]>
  >({
    project: [],
    document: [],
    education: [],
    experience: [],
    certificate: [],
    skill: [],
    achievement: [],
    resume: [],
  });

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoadingItems(true);
    setSubmitError(null);

    Promise.all([
      projectsService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as Project[]),
      documentsService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as Document[]),
      educationService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as Education[]),
      experienceService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as Experience[]),
      certificatesService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as Certificate[]),
      skillsService
        .listMySkills({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as SkillRecord[]),
      achievementsService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as Achievement[]),
      resumesService
        .list({ page: 1, page_size: 100 })
        .then((r) => r.items)
        .catch(() => [] as ResumeSummary[]),
    ])
      .then(
        ([
          projects,
          documents,
          educations,
          experiences,
          certificates,
          skills,
          achievements,
          resumes,
        ]) => {
          if (cancelled) return;

          const mapped: Record<PickerCategory, SelectableEntry[]> = {
            project: projects.map((p) => ({
              key: makeKey('project', p.id),
              type: 'project',
              id: p.id,
              title: p.title,
              subtitle: [
                p.category,
                p.technologies?.slice(0, 3).join(', '),
                p.visibility,
              ]
                .filter(Boolean)
                .join(' · '),
              searchText: `${p.title} ${p.summary || ''} ${(p.technologies || []).join(' ')}`.toLowerCase(),
            })),
            document: documents.map((d) => {
              const isReady = d.processing_status === 'ready';
              return {
                key: makeKey('document', d.id),
                type: 'document',
                id: d.id,
                title: d.title,
                subtitle: [
                  d.category.replace(/_/g, ' '),
                  d.original_filename,
                  formatBytes(d.size_bytes),
                ]
                  .filter(Boolean)
                  .join(' · '),
                searchText: `${d.title} ${d.original_filename} ${d.category}`.toLowerCase(),
                disabled: !isReady,
                disabledReason: isReady
                  ? undefined
                  : d.processing_status.replace(/_/g, ' '),
              };
            }),
            education: educations.map((ed) => ({
              key: makeKey('education', ed.id),
              type: 'education',
              id: ed.id,
              title: `${ed.degree}${ed.branch ? ` (${ed.branch})` : ''}`,
              subtitle: [
                ed.institution,
                ed.start_year
                  ? `${ed.start_year}–${ed.is_current ? 'Present' : ed.end_year ?? ''}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · '),
              searchText: `${ed.degree} ${ed.institution} ${ed.branch || ''}`.toLowerCase(),
            })),
            experience: experiences.map((ex) => ({
              key: makeKey('experience', ex.id),
              type: 'experience',
              id: ex.id,
              title: `${ex.role} — ${ex.organization}`,
              subtitle: [
                ex.type,
                ex.is_remote ? 'Remote' : ex.location,
                `${ex.start_date} to ${ex.is_current ? 'Present' : ex.end_date ?? ''}`,
              ]
                .filter(Boolean)
                .join(' · '),
              searchText: `${ex.role} ${ex.organization} ${ex.type} ${ex.location || ''}`.toLowerCase(),
            })),
            certificate: certificates.map((c) => ({
              key: makeKey('certificate', c.id),
              type: 'certificate',
              id: c.id,
              title: c.name,
              subtitle: [c.issuer, c.issue_date].filter(Boolean).join(' · '),
              searchText: `${c.name} ${c.issuer} ${c.category || ''}`.toLowerCase(),
            })),
            skill: skills.map((s) => ({
              key: makeKey('skill', s.id),
              type: 'skill',
              id: s.id,
              title: s.name,
              subtitle: [s.category, s.proficiency].filter(Boolean).join(' · '),
              searchText: `${s.name} ${s.category} ${s.proficiency || ''}`.toLowerCase(),
            })),
            achievement: achievements.map((a) => ({
              key: makeKey('achievement', a.id),
              type: 'achievement',
              id: a.id,
              title: a.title,
              subtitle: [a.category.replace(/_/g, ' '), a.organization, a.date]
                .filter(Boolean)
                .join(' · '),
              searchText: `${a.title} ${a.organization || ''} ${a.category}`.toLowerCase(),
            })),
            resume: resumes.map((r) => ({
              key: makeKey('resume', r.id),
              type: 'resume',
              id: r.id,
              title: r.title,
              subtitle: [r.target_role, r.status].filter(Boolean).join(' · '),
              searchText: `${r.title} ${r.target_role || ''}`.toLowerCase(),
            })),
          };

          setItemsByCategory(mapped);
          const firstNonEmpty = CATEGORY_CONFIGS.find(
            (cfg) => mapped[cfg.type].length > 0,
          );
          if (firstNonEmpty) {
            setActiveTab(firstNonEmpty.type);
          }
        },
      )
      .finally(() => {
        if (!cancelled) setLoadingItems(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  const allEntries = useMemo(
    () => CATEGORY_CONFIGS.flatMap((cfg) => itemsByCategory[cfg.type]),
    [itemsByCategory],
  );

  const selectableEntries = useMemo(
    () => allEntries.filter((entry) => !entry.disabled),
    [allEntries],
  );

  const selectedCountByType = useMemo(() => {
    const counts: Record<PickerCategory, number> = {
      project: 0,
      document: 0,
      education: 0,
      experience: 0,
      certificate: 0,
      skill: 0,
      achievement: 0,
      resume: 0,
    };
    for (const key of selectedKeys) {
      const type = key.split(':', 1)[0] as PickerCategory;
      if (type in counts) counts[type] += 1;
    }
    return counts;
  }, [selectedKeys]);

  const hasSelectedDocuments = selectedCountByType.document > 0;

  const activeConfig = useMemo(
    () => CATEGORY_CONFIGS.find((c) => c.type === activeTab) ?? CATEGORY_CONFIGS[0],
    [activeTab],
  );

  const visibleEntries = useMemo(() => {
    const entries = itemsByCategory[activeTab];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.searchText.includes(q));
  }, [itemsByCategory, activeTab, searchQuery]);

  const visibleSelectableKeys = useMemo(
    () => visibleEntries.filter((e) => !e.disabled).map((e) => e.key),
    [visibleEntries],
  );

  const allVisibleSelected =
    visibleSelectableKeys.length > 0 &&
    visibleSelectableKeys.every((key) => selectedSet.has(key));

  const toggleItem = (key: string, disabled?: boolean) => {
    if (disabled) return;
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const toggleAllVisibleInTab = () => {
    if (visibleSelectableKeys.length === 0) return;
    if (allVisibleSelected) {
      const toRemove = new Set(visibleSelectableKeys);
      setSelectedKeys((prev) => prev.filter((k) => !toRemove.has(k)));
    } else {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const key of visibleSelectableKeys) next.add(key);
        return Array.from(next);
      });
    }
  };

  const selectAllItems = () => {
    setSelectedKeys(selectableEntries.map((entry) => entry.key));
  };

  const clearAllItems = () => {
    setSelectedKeys([]);
  };

  const selectionSummaryText = useMemo(() => {
    if (selectedKeys.length === 0) {
      return 'Select at least one item to share.';
    }
    const parts = CATEGORY_CONFIGS.filter(
      (cfg) => selectedCountByType[cfg.type] > 0,
    ).map((cfg) => {
      const count = selectedCountByType[cfg.type];
      return `${count} ${count === 1 ? cfg.singular : cfg.label}`;
    });
    return `${selectedKeys.length} selected · ${parts.join(', ')}`;
  }, [selectedCountByType, selectedKeys.length]);

  const handleClose = () => {
    if (submitting) return;
    setSubmitError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !label.trim() || selectedKeys.length === 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const expiresAt = new Date(Date.now() + days * 86400_000).toISOString();
      const items = selectedKeys.map((key) => {
        const sepIdx = key.indexOf(':');
        return {
          type: key.slice(0, sepIdx) as ShareItemType,
          id: key.slice(sepIdx + 1),
        };
      });
      const created = await sharingService.createLink({
        label: label.trim(),
        items,
        expires_at: expiresAt,
        allow_download: hasSelectedDocuments ? allowDownload : false,
      });
      setLabel('');
      setDays(7);
      setAllowDownload(false);
      setSearchQuery('');
      setSelectedKeys([]);
      onCreated(created);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to create private share link.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-share-link-title"
    >
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-main)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 px-6 py-5">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--accent)]">
              PRIVATE SHARE BUNDLE
            </p>
            <h2
              id="create-share-link-title"
              className="mt-1 font-serif text-2xl text-[var(--text-primary)]"
            >
              Create Private Share Link
            </h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Choose exactly what this link reveals. Everything you leave unchecked stays completely hidden.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {submitError && (
            <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-2.5 text-xs text-[var(--danger-text)]">
              {submitError}
            </div>
          )}

          {/* Label + Expiry */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="share-link-label"
                className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]"
              >
                Link Name
              </label>
              <input
                id="share-link-label"
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g., Acme Corp Engineering Review"
                className="mt-1.5 h-10 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="share-link-expiry"
                className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]"
              >
                Expires In
              </label>
              <select
                id="share-link-expiry"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className="mt-1.5 h-10 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value={1}>24 hours</option>
                <option value={7}>7 days</option>
                <option value={14}>14 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
              </select>
            </div>
          </div>

          {/* Picker Header + Search */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                Select Items to Share
              </span>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  disabled={selectableEntries.length === 0}
                  onClick={selectAllItems}
                  className="font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Select All ({selectableEntries.length})
                </button>
                <span className="text-[var(--border-medium)]">·</span>
                <button
                  type="button"
                  disabled={selectedKeys.length === 0}
                  onClick={clearAllItems}
                  className="font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Clear All
                </button>
              </div>
            </div>

            {/* Category Tabs */}
            <div className="mt-2.5 flex flex-wrap gap-1.5" role="tablist" aria-label="Shareable categories">
              {CATEGORY_CONFIGS.map((cfg) => {
                const Icon = cfg.icon;
                const totalCount = itemsByCategory[cfg.type].length;
                const pickedCount = selectedCountByType[cfg.type];
                const isActive = activeTab === cfg.type;

                return (
                  <button
                    key={cfg.type}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(cfg.type)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                      isActive
                        ? 'border-[var(--btn-primary-bg)] bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
                        : pickedCount > 0
                          ? 'border-[var(--border-accent)] bg-[var(--accent)]/10 text-[var(--text-primary)] hover:border-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 text-[var(--text-secondary)] hover:border-[var(--border-medium)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{cfg.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                        isActive
                          ? 'bg-black/15 text-current dark:bg-black/20'
                          : pickedCount > 0
                            ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                            : 'bg-[var(--bg-main)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {pickedCount > 0 ? `${pickedCount}/${totalCount}` : totalCount}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Search & Tab Panel */}
            <div className="mt-3 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/25">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]/60 px-3 py-2">
                <div className="relative min-w-[180px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={`Filter ${activeConfig.label.toLowerCase()}...`}
                    className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                {visibleSelectableKeys.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleAllVisibleInTab}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-medium)]"
                  >
                    {allVisibleSelected
                      ? `Unselect ${activeConfig.label}`
                      : `Select all ${activeConfig.label}`}
                  </button>
                )}
              </div>

              <div className="max-h-[240px] overflow-y-auto p-3">
                {loadingItems ? (
                  <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
                    Loading your portfolio items...
                  </p>
                ) : visibleEntries.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
                    {itemsByCategory[activeTab].length === 0
                      ? activeConfig.emptyHint
                      : `No ${activeConfig.label.toLowerCase()} match "${searchQuery}".`}
                  </p>
                ) : activeTab === 'skill' ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {visibleEntries.map((entry) => {
                      const checked = selectedSet.has(entry.key);
                      return (
                        <label
                          key={entry.key}
                          className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
                            checked
                              ? 'border-[var(--border-accent)] bg-[var(--accent)]/10 text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-main)] text-[var(--text-primary)] hover:border-[var(--border-medium)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(entry.key)}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{entry.title}</p>
                            {entry.subtitle && (
                              <p className="truncate text-[11px] capitalize text-[var(--text-secondary)]">
                                {entry.subtitle}
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {visibleEntries.map((entry) => {
                      const checked = selectedSet.has(entry.key);
                      return (
                        <label
                          key={entry.key}
                          className={`flex items-start gap-3 rounded-lg border px-3.5 py-2.5 text-xs transition-colors ${
                            entry.disabled
                              ? 'cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-main)]/50 opacity-60'
                              : checked
                                ? 'cursor-pointer border-[var(--border-accent)] bg-[var(--accent)]/10'
                                : 'cursor-pointer border-[var(--border-subtle)] bg-[var(--bg-main)] hover:border-[var(--border-medium)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            disabled={entry.disabled}
                            checked={checked}
                            onChange={() => toggleItem(entry.key, entry.disabled)}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                                {entry.title}
                              </span>
                              {entry.disabledReason ? (
                                <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                                  {entry.disabledReason}
                                </span>
                              ) : checked ? (
                                <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                              ) : null}
                            </div>
                            {entry.subtitle && (
                              <p className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                                {entry.subtitle}
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Document download option */}
          {hasSelectedDocuments && (
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-accent)] bg-[var(--accent)]/10 px-4 py-3 text-xs">
              <div>
                <p className="font-medium text-[var(--text-primary)]">
                  Allow recipients to download shared documents
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  When unchecked, recipients can preview documents in-browser without a download button.
                </p>
              </div>
              <input
                type="checkbox"
                checked={allowDownload}
                onChange={(e) => setAllowDownload(e.target.checked)}
              />
            </label>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 px-6 py-4">
          <p className="min-w-0 flex-1 text-xs text-[var(--text-secondary)]">
            {selectionSummaryText}
          </p>
          <div className="flex items-center gap-2">
            <PillButton
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={handleClose}
            >
              Cancel
            </PillButton>
            <PillButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting || !label.trim() || selectedKeys.length === 0}
            >
              {submitting ? 'Creating...' : 'Create Link'}
            </PillButton>
          </div>
        </div>
      </form>
    </div>
  );
};
