import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Copy,
  Download,
  Edit3,
  FileText,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { ErrorState, LoadingState } from '@/design/components/EditorialStates';
import { PillButton } from '@/design/components/PillButton';
import { CategoryDocumentsSection } from '@/features/documents/CategoryDocumentsSection';
import { useNotifications } from '@/features/notifications/NotificationContext';
import {
  achievementsService,
  certificatesService,
  documentsService,
  educationService,
  experienceService,
  profileService,
  projectsService,
  resumesService,
  skillsService,
} from '@/services/api';
import type { ApiClientError } from '@/services/http';
import type { Resume, ResumeSummary, ResumeTemplate, UUID } from '@/types/api';
import { ResumeThumbnailMini } from './ResumeThumbnailMini';

const ResumeEditor = lazy(() =>
  import('./ResumeEditor').then((m) => ({ default: m.ResumeEditor })),
);
import {
  BUILTIN_RESUME_TEMPLATES,
  type ResumePortfolioData,
  buildContentFromPortfolio,
  buildDefaultSections,
  resolveTemplateKey,
} from './resumeTemplates';

export const ResumesPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const routeResumeId = searchParams.get('resume');
  const routeManualMode = searchParams.get('mode') === 'manual';

  const [resumes, setResumes] = useState<ResumeSummary[]>([]);
  const [templates, setTemplates] = useState<ResumeTemplate[]>(BUILTIN_RESUME_TEMPLATES);
  const [portfolioData, setPortfolioData] = useState<ResumePortfolioData>({
    profile: null,
    education: [],
    projects: [],
    skills: [],
    experience: [],
    certificates: [],
    achievements: [],
  });
  const [activeResume, setActiveResume] = useState<Resume | null>(null);
  const [editorInitialTab, setEditorInitialTab] = useState<'editor' | 'ai'>('editor');
  const [pendingCreateTab, setPendingCreateTab] = useState<'editor' | 'ai'>('editor');
  const { hasHost, notifySuccess, notifyError } = useNotifications();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [actionError, setActionErrorState] = useState<string | null>(null);

  const setActionError = useCallback(
    (msg: string | null) => {
      if (hasHost) {
        if (msg) notifyError(msg, 'Resume Studio');
      } else {
        setActionErrorState(msg);
      }
    },
    [hasHost, notifyError],
  );

  // Create modal state (Title & Target Role prompt before opening Studio)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTargetRole, setNewTargetRole] = useState('');
  const [defaultTemplateId, setDefaultTemplateId] = useState<UUID>(
    BUILTIN_RESUME_TEMPLATES[0].id,
  );

  // Rename & delete confirmation state
  const [renamingId, setRenamingId] = useState<UUID | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<ResumeSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        resumesRes,
        templatesRes,
        profile,
        eduRes,
        projRes,
        skillRes,
        expRes,
        certRes,
        achRes,
        docsRes,
      ] = await Promise.all([
        resumesService.list(),
        resumesService.listTemplates().catch(() => ({ items: BUILTIN_RESUME_TEMPLATES })),
        profileService.getMe().catch(() => null),
        educationService.list().catch(() => ({ items: [] })),
        projectsService.list().catch(() => ({ items: [] })),
        skillsService.listMySkills().catch(() => ({ items: [] })),
        experienceService.list().catch(() => ({ items: [] })),
        certificatesService.list().catch(() => ({ items: [] })),
        achievementsService.list().catch(() => ({ items: [] })),
        documentsService.list({ page: 1, page_size: 100 }).catch(() => ({ items: [] })),
      ]);
      setResumes(resumesRes.items);
      if (templatesRes.items.length > 0) {
        setTemplates(templatesRes.items);
        setDefaultTemplateId(templatesRes.items[0].id);
      }
      setPortfolioData({
        profile,
        education: eduRes.items,
        projects: projRes.items,
        skills: skillRes.items,
        experience: expRes.items,
        certificates: certRes.items,
        achievements: achRes.items,
        documents: docsRes.items.filter((d) => d.processing_status === 'ready'),
      });
    } catch (err) {
      setError(err as ApiClientError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Synchronize URL search parameters (?resume=<id>&mode=manual) with active editor view
  // so browser Back/Forward works predictably without leaving Resume Studio unexpectedly.
  useEffect(() => {
    if (!routeResumeId) {
      if (activeResume) {
        setActiveResume(null);
      }
      return;
    }
    if (activeResume && activeResume.id === routeResumeId) {
      return;
    }
    let cancelled = false;
    void resumesService
      .get(routeResumeId)
      .then((full) => {
        if (!cancelled) {
          setActiveResume(full);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSearchParams({}, { replace: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [routeResumeId, activeResume, setSearchParams]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    try {
      const prof = portfolioData.profile;
      const created = await resumesService.create({
        title: newTitle.trim() || 'Untitled Resume',
        target_role: newTargetRole.trim() || null,
        status: 'draft',
        template_id: defaultTemplateId,
        mode: 'standard',
        personal: {
          show_email: true,
          show_phone: true,
          show_location: true,
          show_links: ['linkedin', 'github', 'website'],
          full_name: prof?.full_name ?? '',
          headline: prof?.headline ?? '',
          email: prof?.contact_email ?? '',
          phone: prof?.phone ?? '',
          location: prof?.location ?? '',
          linkedin: prof?.links?.linkedin ?? '',
          github: prof?.links?.github ?? '',
          website: prof?.website ?? '',
        },
        summary: prof?.bio ?? '',
        sections: buildDefaultSections(),
        custom_sections: [],
        overrides: {},
        content: buildContentFromPortfolio(portfolioData),
      });
      setShowCreateModal(false);
      setNewTitle('');
      setNewTargetRole('');
      setEditorInitialTab(pendingCreateTab);
      setPendingCreateTab('editor');
      setResumes((prev) => [created, ...prev]);
      setActiveResume(created);
      setSearchParams({ resume: created.id });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to create resume.');
    } finally {
      setCreating(false);
    }
  };

  const handleOpenEditor = async (resumeId: UUID, tab: 'editor' | 'ai' = 'editor') => {
    setActionError(null);
    try {
      const full = await resumesService.get(resumeId);
      setEditorInitialTab(tab);
      setActiveResume(full);
      setSearchParams({ resume: full.id });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to open resume.');
    }
  };

  const handleDuplicate = async (resumeId: UUID) => {
    setActionError(null);
    try {
      const copy = await resumesService.duplicate(resumeId);
      setResumes((prev) => [copy, ...prev]);
      notifySuccess(`Duplicated "${copy.title}".`, 'Resume Studio');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to duplicate resume.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteItem || deleting) return;
    setDeleting(true);
    setActionError(null);
    try {
      await resumesService.remove(confirmDeleteItem.id);
      const removedTitle = confirmDeleteItem.title;
      setResumes((prev) => prev.filter((r) => r.id !== confirmDeleteItem.id));
      setConfirmDeleteItem(null);
      notifySuccess(`Deleted "${removedTitle}".`, 'Resume Studio');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete resume.');
    } finally {
      setDeleting(false);
    }
  };

  const handleRenameSubmit = async (resumeId: UUID) => {
    const cleaned = renameValue.trim();
    if (!cleaned) {
      setRenamingId(null);
      return;
    }
    setActionError(null);
    try {
      const updated = await resumesService.update(resumeId, { title: cleaned });
      setResumes((prev) => prev.map((r) => (r.id === resumeId ? updated : r)));
      setRenamingId(null);
      notifySuccess(`Renamed resume to "${cleaned}".`, 'Resume Studio');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to rename resume.');
    }
  };

  if (activeResume) {
    return (
      <Suspense fallback={<LoadingState label="Loading resume editor" />}>
        <ResumeEditor
          initialResume={activeResume}
          templates={templates}
          portfolioData={portfolioData}
          initialTab={editorInitialTab}
          manualMode={routeManualMode}
          onEnterManualMode={() => {
            setSearchParams({ resume: activeResume.id, mode: 'manual' });
          }}
          onExitManualMode={() => {
            setSearchParams({ resume: activeResume.id });
          }}
          onBack={() => {
            setActiveResume(null);
            setSearchParams({});
            void loadAll();
          }}
          onUpdated={(updated) => {
            setActiveResume(updated);
            setResumes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="mx-auto max-w-[1180px] px-6 py-10 md:px-10 md:py-12">
      {/* Studio Dashboard Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-6">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[var(--text-secondary)]">
              RESUME STUDIO
            </p>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="h-3 w-3" />
              ATS Friendly · Powered by Folio360
            </span>
          </div>
          <h1 className="mt-2 font-serif text-4xl text-[var(--text-primary)]">
            Resume Studio
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-[var(--text-secondary)]">
            Create. Customize. Stand out. Build and refine ATS-ready resumes directly from your
            Folio360 portfolio with full manual control and in-editor AI assistance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <PillButton
            variant="primary"
            size="md"
            onClick={() => {
              setPendingCreateTab('editor');
              setShowCreateModal(true);
            }}
          >
            <Plus className="h-4 w-4" />
            Create New Resume
          </PillButton>
        </div>
      </div>

      {/* Mode Cards: Manual Edit & AI Assist Existing */}
      <div className="mt-6 grid grid-cols-1 gap-3.5 md:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            setPendingCreateTab('editor');
            setShowCreateModal(true);
          }}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4 text-left transition-all hover:border-[var(--border-medium)] cursor-pointer"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Plus className="h-4 w-4 text-[var(--text-secondary)]" />
            Manual Edit
          </div>
          <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
            Create and edit every section manually — enter your title and target role, switch
            templates anytime, and customize links, text, and exports.
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            if (resumes.length > 0) {
              void handleOpenEditor(resumes[0].id, 'ai');
            } else {
              setPendingCreateTab('ai');
              setShowCreateModal(true);
            }
          }}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4 text-left transition-all hover:border-[var(--border-medium)] cursor-pointer"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <FileText className="h-4 w-4 text-[var(--text-secondary)]" />
            AI Assist Existing Resume
          </div>
          <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
            {resumes.length > 0
              ? `Open "${resumes[0].title}" in AI Resume Assistant to refine summaries, bullets, skills, and job alignment.`
              : 'Create your first resume to open it in the AI Resume Assistant.'}
          </p>
        </button>
      </div>

      {!hasHost && actionError && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <LoadingState label="Loading Resume Studio" />
      ) : error ? (
        <div className="mt-6">
          <ErrorState error={error} onRetry={loadAll} />
        </div>
      ) : resumes.length === 0 ? (
        <div className="mt-10 rounded-2xl border border-dashed border-[var(--border-medium)] bg-[var(--surface-elevated)] p-12 text-center">
          <FileText className="mx-auto h-9 w-9 text-[var(--accent)]" />
          <h2 className="mt-4 font-serif text-2xl text-[var(--text-primary)]">
            Build your first Folio360 resume
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-[var(--text-secondary)]">
            Start with our ATS Standard template and selectively import your Education, Projects,
            Skills, Experience, and Certifications.
          </p>
          <div className="mt-6">
            <PillButton variant="primary" onClick={() => setShowCreateModal(true)}>
              <Plus className="h-4 w-4" />
              Create New Resume
            </PillButton>
          </div>
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {resumes.map((res) => {
            const tplKey = resolveTemplateKey(res.template_id, templates);
            const tplName =
              templates.find((t) => t.id === res.template_id)?.name ?? 'ATS Standard';
            const statusLabel = res.last_pdf_at
              ? 'PDF Ready'
              : res.status === 'ready'
                ? 'Ready'
                : 'Draft';
            return (
              <article
                key={res.id}
                className="group flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-5 transition-colors hover:border-[var(--border-medium)]"
              >
                <div>
                  <div
                    onClick={() => void handleOpenEditor(res.id)}
                    className="cursor-pointer transition-transform duration-200 group-hover:scale-[1.01]"
                  >
                    <ResumeThumbnailMini
                      title={res.title}
                      targetRole={res.target_role}
                      templateKey={tplKey}
                    />
                  </div>

                  <div className="mt-4 flex items-start justify-between gap-2">
                    {renamingId === res.id ? (
                      <form
                        className="flex-1"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameSubmit(res.id);
                        }}
                      >
                        <input
                          type="text"
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => void handleRenameSubmit(res.id)}
                          className="h-8 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-2 text-sm text-[var(--text-primary)]"
                        />
                      </form>
                    ) : (
                      <h3 className="font-serif text-xl leading-snug text-[var(--text-primary)]">
                        {res.title}
                      </h3>
                    )}
                    <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-2.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-primary)]">
                      {statusLabel}
                    </span>
                  </div>

                  {res.target_role && (
                    <p className="mt-1 text-xs font-medium text-[var(--text-secondary)]">
                      Target: {res.target_role}
                    </p>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--text-secondary)]">
                    <span>{tplName}</span>
                    <span>·</span>
                    <span>Updated {new Date(res.updated_at).toLocaleDateString()}</span>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3.5">
                  <div className="flex items-center gap-1.5">
                    <PillButton
                      variant="primary"
                      size="sm"
                      onClick={() => void handleOpenEditor(res.id)}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Continue Editing
                    </PillButton>
                    <button
                      type="button"
                      title="Open & Export PDF"
                      onClick={() => void handleOpenEditor(res.id)}
                      className="rounded-full border border-[var(--border-subtle)] p-2 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      title="Rename"
                      onClick={() => {
                        setRenamingId(res.id);
                        setRenameValue(res.title);
                      }}
                      className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Duplicate"
                      onClick={() => void handleDuplicate(res.id)}
                      className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Delete"
                      onClick={() => setConfirmDeleteItem(res)}
                      className="rounded-lg p-1.5 text-red-600 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <CategoryDocumentsSection
        category="resume"
        title="Uploaded Resume Files"
        description="Resume files uploaded to your Document Vault appear here automatically alongside your Resume Studio drafts."
        emptyMessage="No resume files uploaded yet. Upload a document with category Resume to see it here and in Documents."
      />

      {/* Create New Resume Prompt Modal: Title & Target Role only, then open Studio directly */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-md rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-main)] p-6 shadow-2xl"
          >
            <h2 className="font-serif text-2xl text-[var(--text-primary)]">Create New Resume</h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Enter a resume title and optional target role to open Resume Studio directly. You can
              pick or switch templates inside the editor.
            </p>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Resume Title
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Backend SWE — 2027"
                  className="mt-1.5 h-10 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Target Role (Optional)
                </label>
                <input
                  type="text"
                  value={newTargetRole}
                  onChange={(e) => setNewTargetRole(e.target.value)}
                  placeholder="e.g., Software Engineer"
                  className="mt-1.5 h-10 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <PillButton
                type="button"
                variant="ghost"
                onClick={() => {
                  setShowCreateModal(false);
                  setPendingCreateTab('editor');
                }}
              >
                Cancel
              </PillButton>
              <PillButton type="submit" variant="primary" disabled={creating}>
                {creating ? 'Opening Studio...' : 'Continue to Studio'}
              </PillButton>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-main)] p-6 shadow-2xl">
            <h2 className="font-serif text-2xl text-[var(--text-primary)]">Delete Resume?</h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              Are you sure you want to permanently delete{' '}
              <span className="font-semibold text-[var(--text-primary)]">
                {confirmDeleteItem.title}
              </span>
              ? This action cannot be undone.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <PillButton
                type="button"
                variant="ghost"
                onClick={() => setConfirmDeleteItem(null)}
              >
                Cancel
              </PillButton>
              <PillButton
                type="button"
                variant="primary"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? 'Deleting...' : 'Delete Resume'}
              </PillButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
