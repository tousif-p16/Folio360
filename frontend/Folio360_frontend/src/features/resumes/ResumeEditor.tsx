import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Award,
  BookOpen,
  Briefcase,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileDown,
  FolderGit2,
  GraduationCap,
  Import,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  User,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import { resumesService } from '@/services/api/resumes.service';
import type {
  Resume,
  ResumeCustomSection,
  ResumeEntryItem,
  ResumeSection,
  ResumeSectionType,
  ResumeTemplate,
} from '@/types/api';
import { DocumentEditingToolbar } from './DocumentEditingToolbar';
import { Folio360ImportModal } from './Folio360ImportModal';
import { type ActiveEditableTarget } from './InlineEditableText';
import { ManualResumeWorkspace } from './ManualResumeWorkspace';
import { ResumePreviewCanvas, scrollResumeToPage } from './ResumePreviewCanvas';
import { ResumeToolsPanel } from './ResumeToolsPanel';
import { TemplateSelectorPanel } from './TemplateSelectorPanel';
import {
  MAX_SECTION_HEADING_LENGTH,
  clampSectionHeading,
  formatResumeSaveError,
} from './resumeErrors';
import { exportResumeToDocx, exportResumeToPdf } from './resumeExport';
import { evaluateResumeQuality } from './resumeQuality';
import {
  type ResumePortfolioData,
  SECTION_LABELS,
  createEmptyContent,
  makeUuid,
  normalizeResumeRecord,
} from './resumeTemplates';

interface ResumeEditorProps {
  initialResume: Resume;
  templates: ResumeTemplate[];
  portfolioData: ResumePortfolioData;
  initialTab?: LeftTab;
  manualMode?: boolean;
  onEnterManualMode?: () => void;
  onExitManualMode?: () => void;
  onBack: () => void;
  onUpdated: (resume: Resume) => void;
}

type LeftTab = 'editor' | 'ai' | 'job' | 'quality';
type MobilePane = 'editor' | 'preview' | 'templates';

const INPUT_CLASS =
  'h-9 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--text-primary)] focus:outline-none';

const SECTION_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  summary: Sparkles,
  education: GraduationCap,
  skills: Code2,
  projects: FolderGit2,
  experience: Briefcase,
  certificates: Award,
  achievements: Award,
  leadership: Users,
  publications: BookOpen,
};

export const ResumeEditor: React.FC<ResumeEditorProps> = ({
  initialResume,
  templates,
  portfolioData,
  initialTab = 'editor',
  manualMode = false,
  onEnterManualMode,
  onExitManualMode,
  onBack,
  onUpdated,
}) => {
  const [draft, setDraft] = useState<Resume>(() =>
    normalizeResumeRecord(initialResume, portfolioData.profile),
  );
  const [leftTab, setLeftTab] = useState<LeftTab>(initialTab);
  const [mobilePane, setMobilePane] = useState<MobilePane>('editor');
  const [expandedAccordion, setExpandedAccordion] = useState<string | null>('personal');
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<string>(initialResume.updated_at);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [validationNotice, setValidationNotice] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(80);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [jobDescription, setJobDescription] = useState('');
  const [newSkillName, setNewSkillName] = useState('');
  const [exportingPdf, setExportingPdf] = useState(false);

  // Direct preview editing state: single source of truth + undo/redo + selection
  const [historyPast, setHistoryPast] = useState<Resume[]>([]);
  const [historyFuture, setHistoryFuture] = useState<Resume[]>([]);
  const [activeTarget, setActiveTarget] = useState<ActiveEditableTarget | null>(null);
  const [selectedDocText, setSelectedDocText] = useState('');
  const [selectionTarget, setSelectionTarget] = useState<ActiveEditableTarget | null>(null);
  const [deletedBanner, setDeletedBanner] = useState<{ label: string; snapshot: Resume } | null>(
    null,
  );
  const lastHistoryPushRef = useRef<number>(0);

  const workspaceRootRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const isFirstRender = useRef(true);
  const latestDraftRef = useRef(draft);
  latestDraftRef.current = draft;

  const updateDraftWithHistory = (
    updater: (prev: Resume) => Resume,
    recordHistory = true,
  ) => {
    setDraft((prev) => {
      const next = updater(prev);
      if (next === prev) return prev;
      if (recordHistory) {
        const now = Date.now();
        // Coalesce rapid keystroke history snapshots (550ms) so Undo reverses whole phrases cleanly
        if (now - lastHistoryPushRef.current > 550) {
          const snap = JSON.parse(JSON.stringify(prev)) as Resume;
          setHistoryPast((past) => [...past.slice(-39), snap]);
          lastHistoryPushRef.current = now;
        }
        setHistoryFuture([]);
      }
      return next;
    });
  };

  const handleUndo = () => {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    const currentSnap = JSON.parse(JSON.stringify(latestDraftRef.current)) as Resume;
    setHistoryPast((past) => past.slice(0, -1));
    setHistoryFuture((future) => [currentSnap, ...future.slice(0, 39)]);
    setDraft(previous);
    setDeletedBanner(null);
  };

  const handleRedo = () => {
    if (historyFuture.length === 0) return;
    const nextState = historyFuture[0];
    const currentSnap = JSON.parse(JSON.stringify(latestDraftRef.current)) as Resume;
    setHistoryFuture((future) => future.slice(1));
    setHistoryPast((past) => [...past.slice(-39), currentSnap]);
    setDraft(nextState);
  };

  // Workspace-scoped Undo/Redo shortcuts (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const root = workspaceRootRef.current;
      const activeEl = document.activeElement as HTMLElement | null;
      if (root && activeEl && !root.contains(activeEl)) return;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT')
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const qualityReport = useMemo(
    () => evaluateResumeQuality(draft, jobDescription),
    [draft, jobDescription],
  );

  const persistDraft = async (target: Resume) => {
    setSaveState('saving');
    setSaveError(null);
    const sanitizedSections = target.sections.map((s) => ({
      ...s,
      title_override: s.title_override
        ? clampSectionHeading(s.title_override.trim()).value || null
        : null,
    }));
    try {
      const updated = await resumesService.update(target.id, {
        title: target.title.trim() || 'Untitled Resume',
        target_role: target.target_role ?? null,
        status: target.status ?? 'draft',
        template_id: target.template_id,
        mode: target.mode,
        personal: target.personal,
        summary: target.summary ?? null,
        sections: sanitizedSections,
        custom_sections: target.custom_sections ?? [],
        overrides: target.overrides ?? {},
        content: target.content ?? createEmptyContent(),
      });
      setSaveState('saved');
      setLastSavedAt(updated.updated_at);
      onUpdated(updated);
    } catch (err) {
      setSaveState('error');
      setSaveError(formatResumeSaveError(err));
    }
  };

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    setSaveState('dirty');
    const timer = window.setTimeout(() => {
      void persistDraft(latestDraftRef.current);
    }, 1000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draft.title,
    draft.target_role,
    draft.status,
    draft.template_id,
    draft.personal,
    draft.summary,
    draft.sections,
    draft.custom_sections,
    draft.overrides,
    draft.content,
  ]);

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      exportResumeToPdf(previewRef.current, draft.title);
      const res = await resumesService.generatePdf(draft.id, false);
      const updated: Resume = {
        ...draft,
        last_pdf_at: res.generated_at,
        status: 'ready',
      };
      setDraft(updated);
      onUpdated(updated);
    } finally {
      setExportingPdf(false);
    }
  };

  const moveSection = (index: number, delta: -1 | 1) => {
    setDraft((prev) => {
      const sorted = [...prev.sections].sort((a, b) => a.order - b.order);
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= sorted.length) return prev;
      const swapped = [...sorted];
      [swapped[index], swapped[nextIdx]] = [swapped[nextIdx], swapped[index]];
      return {
        ...prev,
        sections: swapped.map((s, idx) => ({ ...s, order: idx })),
      };
    });
  };

  const updateSectionMeta = (
    type: ResumeSectionType,
    updater: (s: ResumeSection) => ResumeSection,
  ) => {
    setDraft((prev) => ({
      ...prev,
      sections: prev.sections.map((s) => (s.type === type ? updater(s) : s)),
    }));
  };

  type ArrayContentKey =
    | 'education'
    | 'projects'
    | 'experience'
    | 'certificates'
    | 'achievements'
    | 'leadership'
    | 'publications';

  const getEntries = (key: ArrayContentKey): ResumeEntryItem[] =>
    draft.content?.[key] ?? [];

  const setEntries = (key: ArrayContentKey, items: ResumeEntryItem[]) => {
    setDraft((prev) => ({
      ...prev,
      content: {
        ...(prev.content ?? createEmptyContent()),
        [key]: items,
      },
    }));
  };

  const addEntry = (key: ArrayContentKey) => {
    const defaults: Record<ArrayContentKey, Partial<ResumeEntryItem>> = {
      education: { title: 'Degree / Program', subtitle: 'Institution Name' },
      projects: { title: 'Project Title', subtitle: 'Role or Category' },
      experience: { title: 'Role Title', subtitle: 'Company Name' },
      certificates: { title: 'Certificate Name', subtitle: 'Issuing Organization' },
      achievements: { title: 'Achievement Title', subtitle: 'Organization / Event' },
      leadership: { title: 'Leadership Role', subtitle: 'Club / Organization' },
      publications: { title: 'Publication Title', subtitle: 'Journal / Conference' },
    };
    const nextItem: ResumeEntryItem = {
      id: makeUuid(),
      title: defaults[key].title ?? 'New Entry',
      subtitle: defaults[key].subtitle ?? '',
      location: '',
      start_date: '',
      end_date: '',
      is_current: false,
      grade_or_score: '',
      url: '',
      tags: [],
      description: '',
      bullets: [],
    };
    setEntries(key, [...getEntries(key), nextItem]);
  };

  const updateEntry = (
    key: ArrayContentKey,
    id: string,
    patch: Partial<ResumeEntryItem>,
  ) => {
    setEntries(
      key,
      getEntries(key).map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  const moveEntry = (key: ArrayContentKey, idx: number, delta: -1 | 1) => {
    const list = [...getEntries(key)];
    const target = idx + delta;
    if (target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    setEntries(key, list);
  };

  const removeEntry = (key: ArrayContentKey, id: string) => {
    setEntries(
      key,
      getEntries(key).filter((item) => item.id !== id),
    );
  };

  const handleAddSkill = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newSkillName.trim();
    if (!cleaned) return;
    const currentSkills = draft.content?.skills ?? [];
    if (currentSkills.some((s) => s.name.toLowerCase() === cleaned.toLowerCase())) {
      setNewSkillName('');
      return;
    }
    setDraft((prev) => ({
      ...prev,
      content: {
        ...(prev.content ?? createEmptyContent()),
        skills: [...currentSkills, { id: makeUuid(), name: cleaned, category: 'technical' }],
      },
    }));
    setNewSkillName('');
  };

  const addCustomSection = () => {
    const nextSec: ResumeCustomSection = {
      id: makeUuid(),
      title: 'Custom Section',
      enabled: true,
      order: 10 + (draft.custom_sections?.length ?? 0),
      items: [
        {
          id: makeUuid(),
          title: 'Entry Title',
          subtitle: '',
          date: '',
          description: '',
          bullets: [],
        },
      ],
    };
    setDraft((prev) => ({
      ...prev,
      custom_sections: [...(prev.custom_sections ?? []), nextSec],
    }));
    setExpandedAccordion(`custom-${nextSec.id}`);
  };

  const sortedSections = [...draft.sections].sort((a, b) => a.order - b.order);

  const renderEntryEditor = (key: ArrayContentKey, item: ResumeEntryItem, idx: number, total: number) => (
    <div
      key={item.id}
      className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
          Entry {idx + 1}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={idx === 0}
            onClick={() => moveEntry(key, idx, -1)}
            aria-label="Move entry up"
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-main)] disabled:opacity-30"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={idx === total - 1}
            onClick={() => moveEntry(key, idx, 1)}
            aria-label="Move entry down"
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-main)] disabled:opacity-30"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => removeEntry(key, item.id)}
            aria-label="Delete entry"
            className="rounded p-1 text-red-600 hover:bg-red-500/10"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      <input
        type="text"
        value={item.title}
        placeholder="Title / Degree / Role"
        onChange={(e) => updateEntry(key, item.id, { title: e.target.value })}
        className={INPUT_CLASS}
      />
      <input
        type="text"
        value={item.subtitle ?? ''}
        placeholder="Institution / Organization / Subtitle"
        onChange={(e) => updateEntry(key, item.id, { subtitle: e.target.value })}
        className={INPUT_CLASS}
      />
      <div className="grid grid-cols-2 gap-2">
        <input
          type="text"
          value={item.start_date ?? ''}
          placeholder="Start (e.g. 2023)"
          onChange={(e) => updateEntry(key, item.id, { start_date: e.target.value })}
          className={INPUT_CLASS}
        />
        <input
          type="text"
          value={item.is_current ? 'Present' : (item.end_date ?? '')}
          disabled={item.is_current}
          placeholder="End (e.g. 2027)"
          onChange={(e) => updateEntry(key, item.id, { end_date: e.target.value })}
          className={INPUT_CLASS}
        />
      </div>
      {(key === 'education' || key === 'experience') && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={Boolean(item.is_current)}
              onChange={(e) => updateEntry(key, item.id, { is_current: e.target.checked })}
            />
            Currently active
          </label>
          {key === 'education' && (
            <input
              type="text"
              value={item.grade_or_score ?? ''}
              placeholder="Honors / coursework (optional)"
              onChange={(e) => updateEntry(key, item.id, { grade_or_score: e.target.value })}
              className="h-8 w-44 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 text-xs text-[var(--text-primary)]"
            />
          )}
        </div>
      )}
      {(key === 'projects' || key === 'certificates' || key === 'publications') && (
        <input
          type="text"
          value={item.url ?? ''}
          placeholder="Link URL (GitHub, Demo, Verification, DOI)"
          onChange={(e) => updateEntry(key, item.id, { url: e.target.value })}
          className={INPUT_CLASS}
        />
      )}
      {key === 'projects' && (
        <input
          type="text"
          value={(item.tags ?? []).join(', ')}
          placeholder="Tech stack (comma-separated, e.g. Python, FastAPI, React)"
          onChange={(e) =>
            updateEntry(key, item.id, {
              tags: e.target.value
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean),
            })
          }
          className={INPUT_CLASS}
        />
      )}
      <textarea
        rows={2}
        value={item.description ?? ''}
        placeholder="Short description..."
        onChange={(e) => updateEntry(key, item.id, { description: e.target.value })}
        className="w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2 text-xs text-[var(--text-primary)]"
      />
      <div>
        <label className="block font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
          Bullet Points (one per line)
        </label>
        <textarea
          rows={3}
          value={(item.bullets ?? []).join('\n')}
          placeholder="• Built REST API endpoints..."
          onChange={(e) =>
            updateEntry(key, item.id, {
              bullets: e.target.value.split('\n'),
            })
          }
          className="mt-1 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2 text-xs text-[var(--text-primary)]"
        />
      </div>
    </div>
  );

  const handleDeleteEntryWithUndo = (
    secKey: ArrayContentKey,
    entryId: string,
    label: string,
  ) => {
    const snap = JSON.parse(JSON.stringify(latestDraftRef.current)) as Resume;
    updateDraftWithHistory((prev) => {
      const curr = prev.content ?? createEmptyContent();
      return {
        ...prev,
        content: {
          ...curr,
          [secKey]: (curr[secKey] ?? []).filter((e) => e.id !== entryId),
        },
      };
    }, true);
    setDeletedBanner({ label, snapshot: snap });
    window.setTimeout(() => {
      setDeletedBanner((cur) => (cur?.snapshot === snap ? null : cur));
    }, 5000);
  };

  if (manualMode) {
    return (
      <div ref={workspaceRootRef}>
        <ManualResumeWorkspace
          draft={draft}
          templates={templates}
          previewRef={previewRef}
          saveState={saveState}
          lastSavedAt={lastSavedAt}
          saveError={saveError}
          validationNotice={validationNotice}
          exportingPdf={exportingPdf}
          canUndo={historyPast.length > 0}
          canRedo={historyFuture.length > 0}
          activeTarget={activeTarget}
          selectedDocText={selectedDocText}
          selectionTarget={selectionTarget}
          deletedBanner={deletedBanner}
          onDismissError={() => setSaveError(null)}
          onDismissNotice={() => setValidationNotice(null)}
          onDismissDeletedBanner={() => setDeletedBanner(null)}
          onRestoreDeletedSnapshot={(snap) => {
            setDraft(snap);
            setDeletedBanner(null);
          }}
          onBackToStudio={() => {
            onExitManualMode?.();
          }}
          onSaveNow={() => persistDraft(latestDraftRef.current)}
          onExportPdf={handleExportPdf}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onChangeResume={(updater) => updateDraftWithHistory(updater, true)}
          onDeleteEntry={handleDeleteEntryWithUndo}
          onFocusEditable={(target) => setActiveTarget(target)}
          onTextSelectionChange={(selected, target) => {
            setSelectedDocText(selected);
            setSelectionTarget(selected ? target : null);
          }}
          onValidationWarning={(msg) => setValidationNotice(msg)}
          onClearSelection={() => {
            setSelectedDocText('');
            setSelectionTarget(null);
          }}
        />
      </div>
    );
  }

  return (
    <div ref={workspaceRootRef} className="mx-auto max-w-[1600px] px-4 py-5 md:px-6">
      {/* Studio Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          <PillButton variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" />
            Dashboard
          </PillButton>
          <div className="min-w-[200px] flex-1 max-w-md">
            <input
              type="text"
              aria-label="Resume title"
              value={draft.title}
              onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
              className="h-8 w-full rounded-lg border border-transparent bg-transparent px-2 font-serif text-xl text-[var(--text-primary)] hover:border-[var(--border-subtle)] focus:border-[var(--border-medium)] focus:bg-[var(--bg-main)] focus:outline-none"
            />
            <div className="mt-0.5 flex flex-wrap items-center gap-2 px-2">
              <input
                type="text"
                aria-label="Target role"
                value={draft.target_role ?? ''}
                placeholder="Target Role (e.g., Backend Engineer)"
                onChange={(e) => setDraft((prev) => ({ ...prev, target_role: e.target.value }))}
                className="h-6 w-52 rounded border border-transparent bg-transparent text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-subtle)] focus:border-[var(--border-medium)] focus:bg-[var(--bg-main)] focus:px-1.5 focus:outline-none"
              />
              <span className="text-[11px] text-[var(--text-secondary)]">·</span>
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--text-secondary)]">
                {saveState === 'saving' && (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" /> Saving...
                  </>
                )}
                {saveState === 'saved' && (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" />
                    Saved {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </>
                )}
                {saveState === 'dirty' && 'Unsaved changes'}
                {saveState === 'error' && (
                  <span className="text-red-600">Attention needed — check notice below</span>
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Resume status"
            value={draft.status ?? 'draft'}
            onChange={(e) =>
              setDraft((p) => ({ ...p, status: e.target.value as 'draft' | 'ready' }))
            }
            className="h-8 rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)]"
          >
            <option value="draft">Draft</option>
            <option value="ready">Ready</option>
          </select>

          <PillButton variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
            <Import className="h-3.5 w-3.5" />
            Import from Folio360
          </PillButton>

          <PillButton
            variant="secondary"
            size="sm"
            onClick={() => void persistDraft(draft)}
            disabled={saveState === 'saving'}
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </PillButton>

          <PillButton
            variant="secondary"
            size="sm"
            onClick={() => exportResumeToDocx(draft)}
          >
            <FileDown className="h-3.5 w-3.5" />
            DOCX
          </PillButton>

          <PillButton
            variant="primary"
            size="sm"
            onClick={() => void handleExportPdf()}
            disabled={exportingPdf}
          >
            <Download className="h-3.5 w-3.5" />
            {exportingPdf ? 'Preparing...' : 'Download PDF'}
          </PillButton>
        </div>
      </div>

      {/* Responsive Mobile/Tablet Pane Switcher */}
      <div className="mt-4 flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50 p-1 lg:hidden">
        {(
          [
            ['editor', 'Content & Tools'],
            ['preview', 'Live Preview'],
            ['templates', 'Templates & Health'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setMobilePane(key)}
            className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition-colors ${
              mobilePane === key
                ? 'bg-[var(--text-primary)] text-[var(--bg-main)]'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 3-Panel Resume Studio Workspace */}
      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* LEFT PANEL: Editor + AI + Job + Quality Tabs */}
        <div
          className={`lg:col-span-4 space-y-4 ${
            mobilePane !== 'editor' ? 'hidden lg:block' : ''
          }`}
        >
          {/* Mode Tabs */}
          <div className="grid grid-cols-4 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-1">
            {(
              [
                ['editor', 'Editor', User],
                ['ai', 'AI Assist', Sparkles],
                ['job', 'Job Match', Target],
                ['quality', 'Quality', ShieldCheck],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setLeftTab(key)}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[11px] font-medium transition-colors cursor-pointer ${
                  leftTab === key
                    ? 'bg-[var(--nav-active-bg)] text-[var(--text-primary)] border border-[var(--border-accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          {leftTab !== 'editor' ? (
            <ResumeToolsPanel
              mode={leftTab}
              resume={draft}
              jobDescription={jobDescription}
              onJobDescriptionChange={setJobDescription}
              onApplyResumeUpdate={(updater) => updateDraftWithHistory(updater, true)}
            />
          ) : (
            <div className="space-y-2.5 max-h-[calc(100vh-230px)] overflow-y-auto pr-1">
              {/* Personal Information Accordion */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedAccordion(expandedAccordion === 'personal' ? null : 'personal')
                  }
                  className="flex w-full items-center justify-between px-4 py-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <User className="h-4 w-4 text-[var(--accent)]" />
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        Personal Information
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        {draft.personal.full_name || 'Add name, email & links'}
                      </div>
                    </div>
                  </div>
                  {expandedAccordion === 'personal' ? (
                    <ChevronUp className="h-4 w-4 text-[var(--text-secondary)]" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-[var(--text-secondary)]" />
                  )}
                </button>
                {expandedAccordion === 'personal' && (
                  <div className="space-y-2.5 border-t border-[var(--border-subtle)] p-4">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="Full Name"
                        value={draft.personal.full_name ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, full_name: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="text"
                        placeholder="Headline"
                        value={draft.personal.headline ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, headline: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="email"
                        placeholder="Email"
                        value={draft.personal.email ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, email: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="text"
                        placeholder="Phone"
                        value={draft.personal.phone ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, phone: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="text"
                        placeholder="Location"
                        value={draft.personal.location ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, location: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="text"
                        placeholder="LinkedIn URL"
                        value={draft.personal.linkedin ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, linkedin: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="text"
                        placeholder="GitHub URL"
                        value={draft.personal.github ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, github: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                      <input
                        type="text"
                        placeholder="Portfolio / Website"
                        value={draft.personal.website ?? ''}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            personal: { ...p.personal, website: e.target.value },
                          }))
                        }
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-[var(--text-secondary)]">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={draft.personal.show_email}
                          onChange={(e) =>
                            setDraft((p) => ({
                              ...p,
                              personal: { ...p.personal, show_email: e.target.checked },
                            }))
                          }
                        />
                        Email
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={draft.personal.show_phone}
                          onChange={(e) =>
                            setDraft((p) => ({
                              ...p,
                              personal: { ...p.personal, show_phone: e.target.checked },
                            }))
                          }
                        />
                        Phone
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={draft.personal.show_location}
                          onChange={(e) =>
                            setDraft((p) => ({
                              ...p,
                              personal: { ...p.personal, show_location: e.target.checked },
                            }))
                          }
                        />
                        Location
                      </label>
                      {(['linkedin', 'github', 'website'] as const).map((linkKey) => (
                        <label key={linkKey} className="flex items-center gap-1.5 capitalize">
                          <input
                            type="checkbox"
                            checked={draft.personal.show_links.includes(linkKey)}
                            onChange={(e) =>
                              setDraft((p) => ({
                                ...p,
                                personal: {
                                  ...p.personal,
                                  show_links: e.target.checked
                                    ? [...p.personal.show_links, linkKey]
                                    : p.personal.show_links.filter((k) => k !== linkKey),
                                },
                              }))
                            }
                          />
                          {linkKey}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Ordered Built-in Sections */}
              {sortedSections.map((sec, idx) => {
                if (sec.type === 'academics') return null;
                const Icon = SECTION_ICONS[sec.type] ?? Sparkles;
                const isOpen = expandedAccordion === sec.type;
                const heading = sec.title_override?.trim() || SECTION_LABELS[sec.type];
                const isArraySection =
                  sec.type !== 'summary' && sec.type !== 'skills';
                const entryCount =
                  sec.type === 'skills'
                    ? (draft.content?.skills.length ?? 0)
                    : isArraySection
                      ? getEntries(sec.type as ArrayContentKey).length
                      : 0;

                return (
                  <div
                    key={sec.type}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
                  >
                    <div className="flex items-center justify-between gap-2 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setExpandedAccordion(isOpen ? null : sec.type)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                      >
                        <Icon className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                            {heading}
                            {sec.type !== 'summary' && (
                              <span className="ml-1.5 font-mono text-[10px] font-normal text-[var(--text-secondary)]">
                                ({entryCount})
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveSection(idx, -1)}
                          aria-label={`Move ${sec.type} up`}
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === sortedSections.length - 1}
                          onClick={() => moveSection(idx, 1)}
                          aria-label={`Move ${sec.type} down`}
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateSectionMeta(sec.type, (s) => ({ ...s, enabled: !s.enabled }))
                          }
                          aria-label={`Toggle ${sec.type} visibility`}
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                        >
                          {sec.enabled ? (
                            <Eye className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <EyeOff className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedAccordion(isOpen ? null : sec.type)}
                          aria-label={`Expand ${sec.type}`}
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                        >
                          {isOpen ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="space-y-3 border-t border-[var(--border-subtle)] p-4">
                        <input
                          type="text"
                          maxLength={MAX_SECTION_HEADING_LENGTH}
                          placeholder={`Section Heading (default: ${SECTION_LABELS[sec.type]})`}
                          value={sec.title_override ?? ''}
                          onChange={(e) => {
                            const { value, truncated } = clampSectionHeading(e.target.value);
                            if (truncated) {
                              setValidationNotice(
                                `Section headings can be at most ${MAX_SECTION_HEADING_LENGTH} characters.`,
                              );
                            }
                            updateSectionMeta(sec.type, (s) => ({
                              ...s,
                              title_override: value || null,
                            }));
                          }}
                          className={INPUT_CLASS}
                        />

                        {sec.type === 'summary' && (
                          <div className="space-y-2">
                            <textarea
                              rows={4}
                              value={draft.summary ?? ''}
                              placeholder="Write a concise 2–3 sentence summary..."
                              onChange={(e) =>
                                setDraft((p) => ({ ...p, summary: e.target.value }))
                              }
                              className="w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2.5 text-xs text-[var(--text-primary)]"
                            />
                            <button
                              type="button"
                              onClick={() => setLeftTab('ai')}
                              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              <Sparkles className="h-3 w-3" />
                              Refine or Regenerate Summary with AI
                            </button>
                          </div>
                        )}

                        {sec.type === 'skills' && (
                          <div className="space-y-2.5">
                            <form onSubmit={handleAddSkill} className="flex gap-2">
                              <input
                                type="text"
                                value={newSkillName}
                                placeholder="Add a skill (e.g. FastAPI)"
                                onChange={(e) => setNewSkillName(e.target.value)}
                                className={INPUT_CLASS}
                              />
                              <PillButton type="submit" variant="secondary" size="sm">
                                Add
                              </PillButton>
                            </form>
                            <div className="flex flex-wrap gap-1.5">
                              {(draft.content?.skills ?? []).map((s) => (
                                <span
                                  key={s.id}
                                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 py-0.5 text-xs text-[var(--text-primary)]"
                                >
                                  {s.name}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDraft((p) => ({
                                        ...p,
                                        content: {
                                          ...(p.content ?? createEmptyContent()),
                                          skills: (p.content?.skills ?? []).filter(
                                            (sk) => sk.id !== s.id,
                                          ),
                                        },
                                      }))
                                    }
                                    aria-label={`Remove ${s.name}`}
                                    className="text-[var(--text-secondary)] hover:text-red-600"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {isArraySection && (
                          <div className="space-y-2.5">
                            {getEntries(sec.type as ArrayContentKey).map((item, itemIdx, arr) =>
                              renderEntryEditor(
                                sec.type as ArrayContentKey,
                                item,
                                itemIdx,
                                arr.length,
                              ),
                            )}
                            <PillButton
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => addEntry(sec.type as ArrayContentKey)}
                              className="w-full justify-center"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              Add {SECTION_LABELS[sec.type]} Entry
                            </PillButton>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Custom Sections */}
              {(draft.custom_sections ?? []).map((csec) => {
                const isExp = expandedAccordion === `custom-${csec.id}`;
                return (
                  <div
                    key={csec.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
                  >
                    <div className="flex items-center justify-between gap-2 px-4 py-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedAccordion(isExp ? null : `custom-${csec.id}`)
                        }
                        className="flex-1 text-left text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
                      >
                        {csec.title} ({csec.items.length})
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((p) => ({
                              ...p,
                              custom_sections: (p.custom_sections ?? []).map((c) =>
                                c.id === csec.id ? { ...c, enabled: !c.enabled } : c,
                              ),
                            }))
                          }
                          className="rounded p-1 text-[var(--text-secondary)]"
                        >
                          {csec.enabled ? (
                            <Eye className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <EyeOff className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((p) => ({
                              ...p,
                              custom_sections: (p.custom_sections ?? []).filter(
                                (c) => c.id !== csec.id,
                              ),
                            }))
                          }
                          className="rounded p-1 text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {isExp && (
                      <div className="space-y-2.5 border-t border-[var(--border-subtle)] p-4">
                        <input
                          type="text"
                          value={csec.title}
                          onChange={(e) =>
                            setDraft((p) => ({
                              ...p,
                              custom_sections: (p.custom_sections ?? []).map((c) =>
                                c.id === csec.id ? { ...c, title: e.target.value } : c,
                              ),
                            }))
                          }
                          className={INPUT_CLASS}
                        />
                        {csec.items.map((item) => (
                          <div key={item.id} className="space-y-2 rounded-lg border border-[var(--border-subtle)] p-2.5">
                            <input
                              type="text"
                              value={item.title}
                              placeholder="Item Title"
                              onChange={(e) =>
                                setDraft((p) => ({
                                  ...p,
                                  custom_sections: (p.custom_sections ?? []).map((c) =>
                                    c.id === csec.id
                                      ? {
                                          ...c,
                                          items: c.items.map((it) =>
                                            it.id === item.id ? { ...it, title: e.target.value } : it,
                                          ),
                                        }
                                      : c,
                                  ),
                                }))
                              }
                              className={INPUT_CLASS}
                            />
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="text"
                                value={item.subtitle ?? ''}
                                placeholder="Subtitle"
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    custom_sections: (p.custom_sections ?? []).map((c) =>
                                      c.id === csec.id
                                        ? {
                                            ...c,
                                            items: c.items.map((it) =>
                                              it.id === item.id
                                                ? { ...it, subtitle: e.target.value }
                                                : it,
                                            ),
                                          }
                                        : c,
                                    ),
                                  }))
                                }
                                className={INPUT_CLASS}
                              />
                              <input
                                type="text"
                                value={item.date ?? ''}
                                placeholder="Date"
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    custom_sections: (p.custom_sections ?? []).map((c) =>
                                      c.id === csec.id
                                        ? {
                                            ...c,
                                            items: c.items.map((it) =>
                                              it.id === item.id ? { ...it, date: e.target.value } : it,
                                            ),
                                          }
                                        : c,
                                    ),
                                  }))
                                }
                                className={INPUT_CLASS}
                              />
                            </div>
                            <textarea
                              rows={2}
                              value={item.description ?? ''}
                              placeholder="Description"
                              onChange={(e) =>
                                setDraft((p) => ({
                                  ...p,
                                  custom_sections: (p.custom_sections ?? []).map((c) =>
                                    c.id === csec.id
                                      ? {
                                          ...c,
                                          items: c.items.map((it) =>
                                            it.id === item.id
                                              ? { ...it, description: e.target.value }
                                              : it,
                                          ),
                                        }
                                      : c,
                                  ),
                                }))
                              }
                              className="w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2 text-xs text-[var(--text-primary)]"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={addCustomSection}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-medium)] py-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]/50 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Custom Section
              </button>
            </div>
          )}
        </div>

        {/* CENTER PANEL: Live A4 Preview */}
        <div
          className={`lg:col-span-5 ${
            mobilePane !== 'preview' ? 'hidden lg:block' : ''
          }`}
        >
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3">
            {/* Preview Control Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 mb-3">
              <select
                aria-label="Preview template"
                value={draft.template_id}
                onChange={(e) => setDraft((p) => ({ ...p, template_id: e.target.value }))}
                className="h-8 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 text-xs text-[var(--text-primary)]"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onEnterManualMode?.();
                  }}
                  title="Open Dedicated Full-Page Manual Document Editor"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] cursor-pointer"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  Manual Edit
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => setZoom((z) => Math.max(50, z - 10))}
                  className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-11 text-center font-mono text-xs text-[var(--text-primary)]">
                  {zoom}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => setZoom((z) => Math.min(130, z + 10))}
                  className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Fullscreen preview"
                  onClick={() => setFullscreen(true)}
                  className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Compact Direct Document Formatting & AI Selection Toolbar */}
            <DocumentEditingToolbar
              resume={draft}
              activeTarget={activeTarget}
              selectedText={selectedDocText}
              selectionTarget={selectionTarget}
              canUndo={historyPast.length > 0}
              canRedo={historyFuture.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onUpdateResume={(updater) => updateDraftWithHistory(updater, true)}
              onClearSelection={() => {
                setSelectedDocText('');
                setSelectionTarget(null);
              }}
            />

            {deletedBanner && (
              <div className="mb-2 flex items-center justify-between rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 py-1.5 text-xs text-[var(--text-primary)]">
                <span>Removed &ldquo;{deletedBanner.label}&rdquo;</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(deletedBanner.snapshot);
                      setDeletedBanner(null);
                    }}
                    className="font-semibold underline cursor-pointer"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletedBanner(null)}
                    className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {(saveError || validationNotice) && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
                <span>{validationNotice || saveError}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSaveError(null);
                    setValidationNotice(null);
                  }}
                  className="rounded p-0.5 hover:bg-amber-500/20 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* A4 Sheet Viewport (Directly Editable Document) */}
            <div
              ref={previewScrollRef}
              className="max-h-[calc(100vh-300px)] overflow-y-auto overflow-x-hidden rounded-lg bg-[#e5e7eb]/50 dark:bg-black/30 p-3 scroll-smooth motion-reduce:scroll-auto"
            >
              <ResumePreviewCanvas
                resume={draft}
                templates={templates}
                previewRef={previewRef}
                scrollContainerRef={previewScrollRef}
                zoom={zoom}
                currentPage={currentPage}
                editable
                onPageCountChange={(pages) => {
                  setTotalPages(pages);
                  if (currentPage > pages) setCurrentPage(pages);
                }}
                onScrollPageChange={(page) => setCurrentPage(page)}
                onChangeResume={(updater) => updateDraftWithHistory(updater, true)}
                onDeleteEntry={handleDeleteEntryWithUndo}
                onFocusEditable={(target) => setActiveTarget(target)}
                onTextSelectionChange={(selected, target) => {
                  setSelectedDocText(selected);
                  setSelectionTarget(selected ? target : null);
                }}
                onValidationWarning={(msg) => setValidationNotice(msg)}
                onUndoShortcut={handleUndo}
                onRedoShortcut={handleRedo}
                onSelectSection={(secKey) => {
                  setLeftTab('editor');
                  setExpandedAccordion(secKey);
                  setMobilePane('editor');
                }}
              />
            </div>

            {/* Page Navigation */}
            <div className="mt-3 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => {
                  const target = Math.max(1, currentPage - 1);
                  setCurrentPage(target);
                  scrollResumeToPage(previewScrollRef.current, target);
                }}
                aria-label="Previous page"
                className="rounded-full border border-[var(--border-subtle)] p-1 text-[var(--text-secondary)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="font-mono text-xs text-[var(--text-primary)]">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => {
                  const target = Math.min(totalPages, currentPage + 1);
                  setCurrentPage(target);
                  scrollResumeToPage(previewScrollRef.current, target);
                }}
                aria-label="Next page"
                className="rounded-full border border-[var(--border-subtle)] p-1 text-[var(--text-secondary)] disabled:opacity-35 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT PANEL: 6 Templates + Resume Health */}
        <div
          className={`lg:col-span-3 ${
            mobilePane !== 'templates' ? 'hidden lg:block' : ''
          }`}
        >
          <TemplateSelectorPanel
            templates={templates}
            selectedTemplateId={draft.template_id}
            onSelectTemplate={(tplId) =>
              setDraft((prev) => ({ ...prev, template_id: tplId }))
            }
            qualityReport={qualityReport}
            onOpenQualityTab={() => {
              setLeftTab('quality');
              setMobilePane('editor');
            }}
          />
        </div>
      </div>

      {/* Fullscreen Preview Modal */}
      {fullscreen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/75 p-4 backdrop-blur-xs">
          <div className="mx-auto mb-3 flex w-full max-w-4xl items-center justify-between rounded-xl bg-[var(--bg-main)] px-4 py-2.5">
            <span className="font-serif text-lg text-[var(--text-primary)]">
              {draft.title} — Fullscreen A4 Preview
            </span>
            <div className="flex items-center gap-2">
              <PillButton variant="primary" size="sm" onClick={() => void handleExportPdf()}>
                <Download className="h-3.5 w-3.5" />
                Download PDF
              </PillButton>
              <button
                type="button"
                onClick={() => setFullscreen(false)}
                aria-label="Exit fullscreen"
                className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-primary)]"
              >
                <Minimize2 className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto pb-8">
            <ResumePreviewCanvas
              resume={draft}
              templates={templates}
              zoom={100}
              currentPage={1}
            />
          </div>
        </div>
      )}

      {/* Import from Folio360 Modal */}
      <Folio360ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        portfolioData={portfolioData}
        currentResume={draft}
        onImport={(updater) => setDraft(updater)}
      />
    </div>
  );
};
