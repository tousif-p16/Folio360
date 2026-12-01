import React, { useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Redo2,
  Sparkles,
  Underline,
  Undo2,
  X,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import { resumesService } from '@/services/api/resumes.service';
import type { Resume, ResumeAiAction } from '@/types/api';
import type { ActiveEditableTarget } from './InlineEditableText';

interface DocumentEditingToolbarProps {
  resume: Resume;
  activeTarget: ActiveEditableTarget | null;
  selectedText: string;
  selectionTarget: ActiveEditableTarget | null;
  canUndo: boolean;
  canRedo: boolean;
  showHistoryControls?: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onUpdateResume: (updater: (prev: Resume) => Resume) => void;
  onClearSelection: () => void;
}

const QUICK_AI_ACTIONS: { key: ResumeAiAction; label: string }[] = [
  { key: 'improve_writing', label: 'Improve Writing' },
  { key: 'rewrite_professionally', label: 'Rewrite Professionally' },
  { key: 'make_concise', label: 'Make Concise' },
  { key: 'convert_to_bullets', label: 'Convert to Bullets' },
  { key: 'improve_impact', label: 'Improve Impact' },
];

export const DocumentEditingToolbar: React.FC<DocumentEditingToolbarProps> = ({
  resume,
  activeTarget,
  selectedText,
  selectionTarget,
  canUndo,
  canRedo,
  showHistoryControls = true,
  onUndo,
  onRedo,
  onUpdateResume,
  onClearSelection,
}) => {
  const [aiAction, setAiAction] = useState<ResumeAiAction>('improve_writing');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSuggestion, setAiSuggestion] = useState<{
    original: string;
    suggested: string;
    target: ActiveEditableTarget;
    isPartialSelection: boolean;
    disclaimer: string;
  } | null>(null);

  const effectiveTarget = selectionTarget ?? activeTarget;
  const activeSectionKey = effectiveTarget?.sectionKey ?? 'summary';

  const isShortStructuralField = Boolean(
    effectiveTarget &&
      (effectiveTarget.fieldKey.endsWith(':heading') ||
        effectiveTarget.fieldKey.startsWith('personal:') ||
        effectiveTarget.fieldKey.endsWith(':start_date') ||
        effectiveTarget.fieldKey.endsWith(':end_date') ||
        effectiveTarget.fieldKey.endsWith(':date') ||
        effectiveTarget.fieldKey.endsWith(':grade') ||
        effectiveTarget.fieldKey.endsWith(':tags') ||
        effectiveTarget.fieldKey.endsWith(':url') ||
        effectiveTarget.fieldKey.startsWith('skills:')),
  );

  const activeSection = resume.sections.find((s) => s.type === activeSectionKey);

  const currentAlign =
    (activeSectionKey === 'personal'
      ? resume.personal.text_align
      : activeSection?.text_align) ?? 'left';

  const currentListStyle = activeSection?.list_style ?? 'disc';

  const setAlignment = (align: 'left' | 'center' | 'right') => {
    onUpdateResume((prev) => {
      if (activeSectionKey === 'personal') {
        return {
          ...prev,
          personal: {
            ...prev.personal,
            text_align: align,
          },
        };
      }
      return {
        ...prev,
        sections: prev.sections.map((s) =>
          s.type === activeSectionKey ? { ...s, text_align: align } : s,
        ),
      };
    });
  };

  const setListStyle = (style: 'disc' | 'decimal') => {
    onUpdateResume((prev) => ({
      ...prev,
      sections: prev.sections.map((s) =>
        s.type === activeSectionKey ? { ...s, list_style: style } : s,
      ),
    }));
  };

  const handleAiImproveSelection = async () => {
    const target = selectionTarget ?? activeTarget;
    const rawSource = selectedText.trim() || target?.getCurrentText().trim() || '';
    if (!target || !rawSource) return;

    setAiLoading(true);
    setAiError(null);
    try {
      const contextItems = [
        ...(resume.content?.skills.map((s) => s.name) ?? []),
        ...(resume.content?.projects.map((p) => `${p.title}: ${p.description ?? ''}`) ?? []),
      ].slice(0, 15);

      const resp = await resumesService.assistSection({
        action: aiAction,
        section_type: target.sectionKey.split(':')[0] || 'summary',
        text: rawSource,
        target_role: resume.target_role,
        context_items: contextItems,
      });
      const candidate =
        resp.suggested_bullets.length > 0
          ? resp.suggested_bullets.join('\n')
          : (resp.suggested_text ?? rawSource);

      setAiSuggestion({
        original: rawSource,
        suggested: candidate,
        target,
        isPartialSelection: Boolean(
          selectedText.trim() &&
            target.getCurrentText().includes(selectedText.trim()) &&
            selectedText.trim().length < target.getCurrentText().length,
        ),
        disclaimer: resp.disclaimer,
      });
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to generate AI suggestion.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleApplyAiSuggestion = () => {
    if (!aiSuggestion) return;
    const nextText = aiSuggestion.suggested.trim();
    if (!nextText) {
      setAiSuggestion(null);
      return;
    }

    if (aiSuggestion.isPartialSelection) {
      const fullCurrent = aiSuggestion.target.getCurrentText();
      const updated = fullCurrent.replace(aiSuggestion.original, nextText);
      aiSuggestion.target.replaceText(updated);
    } else {
      aiSuggestion.target.replaceText(nextText);
    }

    setAiSuggestion(null);
    onClearSelection();
  };

  const canFormatInline = Boolean(activeTarget?.allowFormatting);
  const hasAiSource = Boolean(
    !isShortStructuralField &&
      (selectedText.trim() || activeTarget?.getCurrentText().trim()),
  );

  return (
    <div className="mb-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {showHistoryControls && (
            <>
              {/* Undo / Redo */}
              <button
                type="button"
                disabled={!canUndo}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onUndo();
                }}
                title="Undo (Ctrl/Cmd+Z)"
                aria-label="Undo edit"
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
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
                aria-label="Redo edit"
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>

              <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
            </>
          )}

          {/* Inline Bold / Italic / Underline */}
          <button
            type="button"
            disabled={!canFormatInline}
            onMouseDown={(e) => {
              e.preventDefault();
              activeTarget?.applyFormat('bold');
            }}
            title="Bold (select text in summary, description, or bullet)"
            aria-label="Bold"
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canFormatInline}
            onMouseDown={(e) => {
              e.preventDefault();
              activeTarget?.applyFormat('italic');
            }}
            title="Italic"
            aria-label="Italic"
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canFormatInline}
            onMouseDown={(e) => {
              e.preventDefault();
              activeTarget?.applyFormat('underline');
            }}
            title="Underline"
            aria-label="Underline"
            className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
          >
            <Underline className="h-3.5 w-3.5" />
          </button>

          <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />

          {/* Bullet / Numbered List Style */}
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setListStyle('disc');
            }}
            title="Bullet List"
            aria-label="Bullet list"
            className={`rounded p-1 cursor-pointer ${
              currentListStyle === 'disc'
                ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]'
            }`}
          >
            <List className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setListStyle('decimal');
            }}
            title="Numbered List"
            aria-label="Numbered list"
            className={`rounded p-1 cursor-pointer ${
              currentListStyle === 'decimal'
                ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]'
            }`}
          >
            <ListOrdered className="h-3.5 w-3.5" />
          </button>

          <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />

          {/* Section Alignment */}
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setAlignment('left');
            }}
            title="Align Left"
            aria-label="Align left"
            className={`rounded p-1 cursor-pointer ${
              currentAlign === 'left'
                ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]'
            }`}
          >
            <AlignLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setAlignment('center');
            }}
            title="Align Center"
            aria-label="Align center"
            className={`rounded p-1 cursor-pointer ${
              currentAlign === 'center'
                ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]'
            }`}
          >
            <AlignCenter className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setAlignment('right');
            }}
            title="Align Right"
            aria-label="Align right"
            className={`rounded p-1 cursor-pointer ${
              currentAlign === 'right'
                ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]'
            }`}
          >
            <AlignRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* AI Improve Selected Text */}
        <div className="flex items-center gap-1.5">
          <select
            aria-label="AI improvement action"
            value={aiAction}
            onChange={(e) => setAiAction(e.target.value as ResumeAiAction)}
            className="h-7 rounded border border-[var(--border-subtle)] bg-[var(--bg-main)] px-1.5 text-[11px] text-[var(--text-secondary)]"
          >
            {QUICK_AI_ACTIONS.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!hasAiSource || aiLoading}
            onMouseDown={(e) => {
              e.preventDefault();
              void handleAiImproveSelection();
            }}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 ${
              selectedText.trim()
                ? 'border-[var(--accent)] bg-[var(--nav-active-bg)] text-[var(--text-primary)]'
                : 'border-[var(--border-medium)] bg-[var(--bg-main)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'
            }`}
          >
            {aiLoading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
            )}
            <span>{aiLoading ? 'Improving...' : 'AI Improve Selected Text'}</span>
          </button>
        </div>
      </div>

      {aiError && (
        <div className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-700 dark:text-red-300">
          <span>{aiError}</span>
          <button
            type="button"
            onClick={() => setAiError(null)}
            className="rounded p-0.5 hover:bg-red-500/20 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {aiSuggestion && (
        <div className="rounded-xl border border-[var(--border-accent)] bg-[var(--bg-main)] p-3.5 shadow-sm space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--accent)]">
              AI Suggestion — Review Before Applying
            </span>
            <button
              type="button"
              onClick={() => setAiSuggestion(null)}
              className="rounded p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <div className="font-mono text-[9px] uppercase text-[var(--text-secondary)]">
                Original Text
              </div>
              <div className="mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-2 text-[11px] text-[var(--text-secondary)] whitespace-pre-line">
                {aiSuggestion.original}
              </div>
            </div>
            <div>
              <div className="font-mono text-[9px] uppercase text-[var(--text-secondary)]">
                Suggested Text (Editable)
              </div>
              <textarea
                rows={3}
                value={aiSuggestion.suggested}
                onChange={(e) =>
                  setAiSuggestion((prev) =>
                    prev ? { ...prev, suggested: e.target.value } : null,
                  )
                }
                className="mt-1 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2 text-[11px] text-[var(--text-primary)] focus:outline-none"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--text-secondary)]">
              {aiSuggestion.disclaimer}
            </span>
            <div className="flex items-center gap-1.5">
              <PillButton variant="ghost" size="sm" onClick={() => setAiSuggestion(null)}>
                Cancel
              </PillButton>
              <PillButton variant="primary" size="sm" onClick={handleApplyAiSuggestion}>
                <Check className="h-3 w-3" />
                Apply
              </PillButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
