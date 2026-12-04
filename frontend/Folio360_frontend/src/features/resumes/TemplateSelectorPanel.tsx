import React from 'react';
import { AlertTriangle, Check, CheckCircle2, CircleDashed, LayoutGrid, ShieldCheck } from 'lucide-react';
import type { ResumeTemplate, UUID } from '@/types/api';
import type { ResumeQualityReport } from './resumeQuality';
import type { ResumeTemplateKey } from './resumeTemplates';

interface TemplateSelectorPanelProps {
  templates: ResumeTemplate[];
  selectedTemplateId: UUID;
  onSelectTemplate: (templateId: UUID) => void;
  qualityReport: ResumeQualityReport;
  onOpenQualityTab: () => void;
}

const TemplateMiniThumbnail: React.FC<{ templateKey: string }> = ({ templateKey }) => {
  const key = templateKey as ResumeTemplateKey;

  if (key === 'modern_split') {
    return (
      <div className="h-14 w-11 shrink-0 overflow-hidden rounded border border-black/15 bg-white p-1 shadow-2xs flex gap-1">
        <div className="w-[34%] rounded-xs bg-slate-800 p-0.5 space-y-1">
          <div className="h-1.5 w-full rounded-full bg-white/80" />
          <div className="h-0.5 w-4/5 bg-white/40" />
          <div className="h-0.5 w-full bg-white/40" />
          <div className="h-0.5 w-3/4 bg-white/40" />
        </div>
        <div className="flex-1 space-y-1 pt-0.5">
          <div className="h-1 w-full bg-slate-800" />
          <div className="h-0.5 w-5/6 bg-slate-300" />
          <div className="h-0.5 w-full bg-slate-200" />
          <div className="h-1 w-3/4 bg-slate-700 mt-1" />
          <div className="h-0.5 w-full bg-slate-200" />
        </div>
      </div>
    );
  }

  if (key === 'professional_classic') {
    return (
      <div className="h-14 w-11 shrink-0 overflow-hidden rounded border border-black/15 bg-white p-1.5 shadow-2xs space-y-1">
        <div className="mx-auto h-1.5 w-4/5 bg-stone-800" />
        <div className="mx-auto h-0.5 w-3/5 bg-stone-400" />
        <div className="border-t border-stone-400 pt-1 space-y-0.5">
          <div className="h-0.5 w-1/2 bg-stone-700" />
          <div className="h-0.5 w-full bg-stone-300" />
          <div className="h-0.5 w-5/6 bg-stone-300" />
        </div>
        <div className="border-t border-stone-300 pt-0.5 space-y-0.5">
          <div className="h-0.5 w-2/5 bg-stone-700" />
          <div className="h-0.5 w-full bg-stone-300" />
        </div>
      </div>
    );
  }

  if (key === 'tech_engineering') {
    return (
      <div className="h-14 w-11 shrink-0 overflow-hidden rounded border border-black/15 bg-white p-1.5 shadow-2xs space-y-1">
        <div className="border-l-2 border-emerald-600 pl-1 space-y-0.5">
          <div className="h-1.5 w-4/5 bg-zinc-900" />
          <div className="h-0.5 w-3/5 bg-emerald-600/70" />
        </div>
        <div className="flex gap-0.5">
          <div className="h-1 w-2.5 rounded-xs bg-zinc-200" />
          <div className="h-1 w-3 rounded-xs bg-zinc-200" />
          <div className="h-1 w-2.5 rounded-xs bg-zinc-200" />
        </div>
        <div className="space-y-0.5 pt-0.5">
          <div className="h-0.5 w-full bg-zinc-300" />
          <div className="h-0.5 w-4/5 bg-zinc-300" />
        </div>
      </div>
    );
  }

  if (key === 'student_fresher') {
    return (
      <div className="h-14 w-11 shrink-0 overflow-hidden rounded border border-black/15 bg-white p-1.5 shadow-2xs space-y-1">
        <div className="rounded-xs bg-slate-100 p-0.5 space-y-0.5">
          <div className="h-1.5 w-4/5 bg-slate-900" />
          <div className="h-0.5 w-3/5 bg-slate-500" />
        </div>
        <div className="h-0.5 w-2/3 bg-indigo-700" />
        <div className="h-0.5 w-full bg-slate-300" />
        <div className="h-0.5 w-1/2 bg-indigo-700" />
        <div className="h-0.5 w-full bg-slate-300" />
      </div>
    );
  }

  if (key === 'executive_profile') {
    return (
      <div className="h-14 w-11 shrink-0 overflow-hidden rounded border border-black/15 bg-white p-1.5 shadow-2xs space-y-1">
        <div className="border-b-2 border-neutral-900 pb-1 space-y-0.5">
          <div className="h-1.5 w-4/5 bg-neutral-900" />
          <div className="h-0.5 w-2/3 bg-neutral-500" />
        </div>
        <div className="h-1 w-full bg-neutral-100" />
        <div className="space-y-0.5">
          <div className="h-0.5 w-1/2 bg-neutral-800" />
          <div className="h-0.5 w-full bg-neutral-300" />
          <div className="h-0.5 w-5/6 bg-neutral-300" />
        </div>
      </div>
    );
  }

  // ats_standard default
  return (
    <div className="h-14 w-11 shrink-0 overflow-hidden rounded border border-black/15 bg-white p-1.5 shadow-2xs space-y-1">
      <div className="mx-auto h-1.5 w-3/4 bg-neutral-900" />
      <div className="mx-auto h-0.5 w-5/6 bg-neutral-400" />
      <div className="pt-0.5 space-y-0.5">
        <div className="h-0.5 w-1/2 bg-neutral-800" />
        <div className="h-px w-full bg-neutral-400" />
        <div className="h-0.5 w-full bg-neutral-300" />
        <div className="h-0.5 w-5/6 bg-neutral-300" />
      </div>
      <div className="space-y-0.5">
        <div className="h-0.5 w-2/5 bg-neutral-800" />
        <div className="h-px w-full bg-neutral-400" />
        <div className="h-0.5 w-full bg-neutral-300" />
      </div>
    </div>
  );
};

export const TemplateSelectorPanel: React.FC<TemplateSelectorPanelProps> = ({
  templates,
  selectedTemplateId,
  onSelectTemplate,
  qualityReport,
  onOpenQualityTab,
}) => {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <LayoutGrid className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Templates</h2>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
            {templates.length} Styles
          </span>
        </div>

        <div className="mt-3 space-y-2">
          {templates.map((tpl) => {
            const selected = tpl.id === selectedTemplateId;
            const isDefault = tpl.key === 'ats_standard';
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelectTemplate(tpl.id)}
                className={`relative flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--nav-active-bg)] shadow-xs'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-main)] hover:border-[var(--border-medium)]'
                }`}
              >
                <TemplateMiniThumbnail templateKey={tpl.key} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {tpl.name}
                    </span>
                    {isDefault && (
                      <span className="shrink-0 rounded-full border border-[var(--border-accent)] bg-[var(--bg-secondary)] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[var(--text-primary)]">
                        Default
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--text-secondary)]">
                    {tpl.description}
                  </p>
                </div>
                {selected && (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--text-primary)] text-[var(--bg-main)]">
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Resume Health Card */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck
              className={`h-4 w-4 ${
                qualityReport.tier === 'Excellent'
                  ? 'text-emerald-600'
                  : qualityReport.tier === 'Good'
                    ? 'text-blue-600 dark:text-blue-400'
                    : qualityReport.tier === 'Needs Polish'
                      ? 'text-amber-500'
                      : 'text-[var(--text-secondary)]'
              }`}
            />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Resume Health
            </span>
          </div>
          <span
            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
              qualityReport.tier === 'Excellent'
                ? 'border-emerald-600/30 bg-emerald-500/10 text-emerald-600'
                : qualityReport.tier === 'Good'
                  ? 'border-blue-600/30 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                  : qualityReport.tier === 'Needs Polish'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    : 'border-[var(--border-medium)] bg-[var(--bg-secondary)] text-[var(--text-secondary)]'
            }`}
          >
            {qualityReport.tier}
          </span>
        </div>

        <div className="mt-2.5 flex items-baseline gap-1">
          <span className="font-serif text-3xl text-[var(--text-primary)]">
            {qualityReport.score}
          </span>
          <span className="font-mono text-xs text-[var(--text-secondary)]">/100</span>
        </div>

        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
          <div
            className={`h-full rounded-full transition-all ${
              qualityReport.tier === 'Excellent'
                ? 'bg-emerald-600'
                : qualityReport.tier === 'Good'
                  ? 'bg-blue-600'
                  : qualityReport.tier === 'Needs Polish'
                    ? 'bg-amber-500'
                    : 'bg-[var(--text-secondary)]/50'
            }`}
            style={{ width: `${qualityReport.score}%` }}
          />
        </div>

        {qualityReport.insufficientContentReason && (
          <p className="mt-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {qualityReport.insufficientContentReason}
          </p>
        )}

        <ul className="mt-3 space-y-1.5">
          {qualityReport.checks.slice(0, 4).map((chk) => (
            <li key={chk.id} className="flex items-start gap-1.5 text-[11px] text-[var(--text-secondary)]">
              {chk.status === 'pass' ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
              ) : chk.status === 'not_evaluated' ? (
                <CircleDashed className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              ) : (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
              )}
              <span>{chk.title}</span>
            </li>
          ))}
        </ul>

        <p className="mt-2.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
          {qualityReport.disclaimer}
        </p>

        <button
          type="button"
          onClick={onOpenQualityTab}
          className="mt-3 w-full rounded-lg border border-[var(--border-medium)] py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] cursor-pointer"
        >
          Open Full Quality Check
        </button>
      </div>
    </div>
  );
};
