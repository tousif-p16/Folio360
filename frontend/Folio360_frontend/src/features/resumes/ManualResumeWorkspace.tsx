import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Redo2,
  Save,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import type { Resume, ResumeTemplate } from '@/types/api';
import { DocumentEditingToolbar } from './DocumentEditingToolbar';
import { type ActiveEditableTarget } from './InlineEditableText';
import { ResumePreviewCanvas, scrollResumeToPage } from './ResumePreviewCanvas';

interface ManualResumeWorkspaceProps {
  draft: Resume;
  templates: ResumeTemplate[];
  previewRef: React.RefObject<HTMLDivElement | null>;
  saveState: 'saved' | 'saving' | 'dirty' | 'error';
  lastSavedAt: string;
  saveError: string | null;
  validationNotice: string | null;
  exportingPdf: boolean;
  canUndo: boolean;
  canRedo: boolean;
  activeTarget: ActiveEditableTarget | null;
  selectedDocText: string;
  selectionTarget: ActiveEditableTarget | null;
  deletedBanner: { label: string; snapshot: Resume } | null;
  onDismissError: () => void;
  onDismissNotice: () => void;
  onDismissDeletedBanner: () => void;
  onRestoreDeletedSnapshot: (snapshot: Resume) => void;
  onBackToStudio: () => void;
  onSaveNow: () => Promise<void>;
  onExportPdf: () => Promise<void>;
  onUndo: () => void;
  onRedo: () => void;
  onChangeResume: (updater: (prev: Resume) => Resume) => void;
  onDeleteEntry: (
    secKey:
      | 'education'
      | 'projects'
      | 'experience'
      | 'certificates'
      | 'achievements'
      | 'leadership'
      | 'publications',
    entryId: string,
    label: string,
  ) => void;
  onFocusEditable: (target: ActiveEditableTarget | null) => void;
  onTextSelectionChange: (selected: string, target: ActiveEditableTarget) => void;
  onValidationWarning: (msg: string) => void;
  onClearSelection: () => void;
}

export const ManualResumeWorkspace: React.FC<ManualResumeWorkspaceProps> = ({
  draft,
  templates,
  previewRef,
  saveState,
  lastSavedAt,
  saveError,
  validationNotice,
  exportingPdf,
  canUndo,
  canRedo,
  activeTarget,
  selectedDocText,
  selectionTarget,
  deletedBanner,
  onDismissError,
  onDismissNotice,
  onDismissDeletedBanner,
  onRestoreDeletedSnapshot,
  onBackToStudio,
  onSaveNow,
  onExportPdf,
  onUndo,
  onRedo,
  onChangeResume,
  onDeleteEntry,
  onFocusEditable,
  onTextSelectionChange,
  onValidationWarning,
  onClearSelection,
}) => {
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<number>(95);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const handleToggleBrowserFullscreen = async () => {
    try {
      if (!document.fullscreenElement && workspaceRef.current?.requestFullscreen) {
        await workspaceRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
        setIsFullscreen(false);
      } else {
        setIsFullscreen((prev) => !prev);
      }
    } catch {
      setIsFullscreen((prev) => !prev);
    }
  };

  const goToPage = (targetPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, targetPage));
    setCurrentPage(clamped);
    scrollResumeToPage(canvasScrollRef.current, clamped);
  };

  const showContextualFormatting = Boolean(activeTarget || selectedDocText.trim());

  return (
    <div
      ref={workspaceRef}
      onKeyDown={(e) => {
        if (e.altKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
          e.preventDefault();
          goToPage(currentPage + (e.key === 'PageDown' ? 1 : -1));
        }
      }}
      className="flex min-h-[calc(100vh-72px)] flex-col bg-[var(--bg-main)] transition-opacity duration-200 motion-reduce:transition-none"
    >
      {/* Dedicated Top Document Toolbar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)]/95 px-4 py-2.5 backdrop-blur-xs md:px-6">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
          {/* Left: Back to Resume Studio + Title + Save Status */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
            <PillButton variant="ghost" size="sm" onClick={onBackToStudio}>
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Resume Studio
            </PillButton>

            <div className="min-w-[180px] flex-1 max-w-sm">
              <input
                type="text"
                aria-label="Resume document title"
                value={draft.title}
                maxLength={160}
                onChange={(e) =>
                  onChangeResume((prev) => ({ ...prev, title: e.target.value }))
                }
                className="h-8 w-full rounded-lg border border-transparent bg-transparent px-2 font-serif text-lg text-[var(--text-primary)] hover:border-[var(--border-subtle)] focus:border-[var(--border-medium)] focus:bg-[var(--bg-main)] focus:outline-none"
              />
            </div>

            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--text-secondary)]">
              {saveState === 'saving' && (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Saving...
                </>
              )}
              {saveState === 'saved' && (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  Saved{' '}
                  {new Date(lastSavedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </>
              )}
              {saveState === 'dirty' && 'Unsaved changes'}
              {saveState === 'error' && (
                <span className="text-red-600">Attention needed</span>
              )}
            </span>
          </div>

          {/* Right: Undo/Redo, Page Navigation, Zoom, Template, Fullscreen, Save & PDF */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Undo / Redo */}
            <div className="flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-0.5">
              <button
                type="button"
                disabled={!canUndo}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onUndo();
                }}
                title="Undo (Ctrl/Cmd+Z)"
                aria-label="Undo document edit"
                className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onRedo();
                }}
                title="Redo (Ctrl/Cmd+Shift+Z)"
                aria-label="Redo document edit"
                className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Real Multi-Page Navigation */}
            <div className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-1.5 py-0.5">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => goToPage(currentPage - 1)}
                aria-label="Previous document page"
                title="Previous page (Alt+PageUp)"
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[44px] text-center font-mono text-xs text-[var(--text-primary)]">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => goToPage(currentPage + 1)}
                aria-label="Next document page"
                title="Next page (Alt+PageDown)"
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Zoom Controls */}
            <div className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-1.5 py-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(55, z - 10))}
                aria-label="Zoom out"
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] cursor-pointer"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="w-10 text-center font-mono text-xs text-[var(--text-primary)]">
                {zoom}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(130, z + 10))}
                aria-label="Zoom in"
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] cursor-pointer"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleToggleBrowserFullscreen()}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>

            <PillButton
              variant="secondary"
              size="sm"
              onClick={() => void onSaveNow()}
              disabled={saveState === 'saving'}
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </PillButton>

            <PillButton
              variant="primary"
              size="sm"
              onClick={() => void onExportPdf()}
              disabled={exportingPdf}
            >
              <Download className="h-3.5 w-3.5" />
              {exportingPdf ? 'Exporting...' : 'Download PDF'}
            </PillButton>
          </div>
        </div>

        {/* Optional Contextual Formatting Bar: visible cleanly when user focuses or selects text */}
        {showContextualFormatting && (
          <div className="mx-auto mt-2 max-w-[920px] transition-all duration-150 motion-reduce:transition-none">
            <DocumentEditingToolbar
              resume={draft}
              activeTarget={activeTarget}
              selectedText={selectedDocText}
              selectionTarget={selectionTarget}
              canUndo={canUndo}
              canRedo={canRedo}
              showHistoryControls={false}
              onUndo={onUndo}
              onRedo={onRedo}
              onUpdateResume={onChangeResume}
              onClearSelection={onClearSelection}
            />
          </div>
        )}
      </header>

      {/* Clean User-Friendly Validation & Undo Banners */}
      {(saveError || validationNotice || deletedBanner) && (
        <div className="mx-auto mt-3 w-full max-w-[840px] px-4 space-y-2">
          {(saveError || validationNotice) && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-300">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{validationNotice || saveError}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onDismissError();
                  onDismissNotice();
                }}
                aria-label="Dismiss notice"
                className="rounded p-0.5 hover:bg-amber-500/20 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {deletedBanner && (
            <div className="flex items-center justify-between rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] px-3.5 py-2 text-xs text-[var(--text-primary)] shadow-2xs">
              <span>Removed &ldquo;{deletedBanner.label}&rdquo;</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onRestoreDeletedSnapshot(deletedBanner.snapshot)}
                  className="font-semibold underline cursor-pointer"
                >
                  Undo
                </button>
                <button
                  type="button"
                  onClick={onDismissDeletedBanner}
                  className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Subtle Scrollable Multi-Page A4 Document Canvas */}
      <div
        ref={canvasScrollRef}
        className="flex-1 overflow-y-auto overflow-x-hidden bg-[#e5e7eb]/50 dark:bg-black/30 px-3 py-6 sm:px-6 md:py-8 scroll-smooth motion-reduce:scroll-auto"
      >
        <div className="mx-auto max-w-[1060px] transition-opacity duration-200 motion-reduce:transition-none">
          <ResumePreviewCanvas
            resume={draft}
            templates={templates}
            previewRef={previewRef}
            scrollContainerRef={canvasScrollRef}
            zoom={zoom}
            currentPage={currentPage}
            editable
            onPageCountChange={(pages) => {
              setTotalPages(pages);
              if (currentPage > pages) setCurrentPage(pages);
            }}
            onScrollPageChange={(page) => setCurrentPage(page)}
            onChangeResume={onChangeResume}
            onDeleteEntry={onDeleteEntry}
            onFocusEditable={onFocusEditable}
            onTextSelectionChange={onTextSelectionChange}
            onValidationWarning={onValidationWarning}
            onUndoShortcut={onUndo}
            onRedoShortcut={onRedo}
          />
        </div>
      </div>
    </div>
  );
};
