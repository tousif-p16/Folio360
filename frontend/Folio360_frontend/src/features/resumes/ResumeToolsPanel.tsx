import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleDashed,
  Copy,
  Loader2,
  RotateCcw,
  Sparkles,
  Target,
  Undo2,
} from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import { resumesService } from '@/services/api/resumes.service';
import type {
  Resume,
  ResumeAiAction,
  ResumeAiAssistResponse,
  ResumeJobAnalyzeResponse,
} from '@/types/api';
import { evaluateResumeQuality } from './resumeQuality';
import { createEmptyContent, makeUuid } from './resumeTemplates';

interface ResumeToolsPanelProps {
  mode: 'ai' | 'job' | 'quality';
  resume: Resume;
  jobDescription: string;
  onJobDescriptionChange: (jd: string) => void;
  onApplyResumeUpdate: (updater: (prev: Resume) => Resume) => void;
}

const AI_ACTIONS: { key: ResumeAiAction; label: string }[] = [
  { key: 'improve_writing', label: 'Improve Writing' },
  { key: 'rewrite_professionally', label: 'Rewrite Professionally' },
  { key: 'make_concise', label: 'Make Concise' },
  { key: 'convert_to_bullets', label: 'Convert to Bullets' },
  { key: 'improve_impact', label: 'Improve Impact' },
  { key: 'generate_summary', label: 'Generate Summary' },
  { key: 'suggest_skills', label: 'Suggest Relevant Skills' },
  { key: 'analyze_project', label: 'Analyze Project Desc' },
];

export const ResumeToolsPanel: React.FC<ResumeToolsPanelProps> = ({
  mode,
  resume,
  jobDescription,
  onJobDescriptionChange,
  onApplyResumeUpdate,
}) => {
  const [aiAction, setAiAction] = useState<ResumeAiAction>('improve_writing');
  const [aiTarget, setAiTarget] = useState<string>('summary');
  const [aiInputText, setAiInputText] = useState<string>(resume.summary ?? '');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<ResumeAiAssistResponse | null>(null);
  const [editableSuggestion, setEditableSuggestion] = useState<string>('');
  const [selectedInferredSkills, setSelectedInferredSkills] = useState<string[]>([]);
  const [aiError, setAiError] = useState<string | null>(null);
  const [copiedSuggestion, setCopiedSuggestion] = useState(false);
  const [undoSnapshot, setUndoSnapshot] = useState<Resume | null>(null);

  const [jobLoading, setJobLoading] = useState(false);
  const [jobResult, setJobResult] = useState<ResumeJobAnalyzeResponse | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);

  const buildEntryFallbackText = (entry: {
    title?: string | null;
    subtitle?: string | null;
    location?: string | null;
    start_date?: string | null;
    end_date?: string | null;
    description?: string | null;
    bullets?: string[];
  }): string => {
    const existing = [entry.description ?? '', ...(entry.bullets ?? [])]
      .filter(Boolean)
      .join('\n')
      .trim();
    if (existing) return existing;
    const dates = [entry.start_date, entry.end_date].filter(Boolean).join(' - ');
    return [entry.title, entry.subtitle, entry.location, dates]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(' · ');
  };

  const loadTargetText = (targetKey: string) => {
    setAiTarget(targetKey);
    setAiResult(null);
    setAiError(null);
    if (targetKey === 'summary') {
      setAiInputText(resume.summary ?? '');
      return;
    }
    const [sec, id] = targetKey.split(':');
    const list = (resume.content?.[sec as keyof NonNullable<Resume['content']>] ?? []) as {
      id: string;
      title?: string | null;
      subtitle?: string | null;
      location?: string | null;
      start_date?: string | null;
      end_date?: string | null;
      description?: string | null;
      bullets?: string[];
    }[];
    const entry = list.find((item) => item.id === id);
    if (!entry) return;
    setAiInputText(buildEntryFallbackText(entry));
  };

  const handleRunAi = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const contextItems = [
        ...(resume.content?.education.map((e) => `${e.title} at ${e.subtitle ?? ''}`) ?? []),
        ...(resume.content?.skills.map((s) => s.name) ?? []),
        ...(resume.content?.projects.map((p) => `${p.title}: ${p.description ?? ''}`) ?? []),
        ...(resume.content?.experience.map((e) => `${e.title} at ${e.subtitle ?? ''}`) ?? []),
        ...(resume.content?.certificates.map((c) => `${c.title} (${c.subtitle ?? ''})`) ?? []),
      ].slice(0, 20);

      let effectiveText = aiInputText.trim();
      if (!effectiveText) {
        if (aiTarget === 'summary') {
          effectiveText = [resume.personal?.headline, ...contextItems]
            .filter(Boolean)
            .join('. ');
        } else {
          const [sec, id] = aiTarget.split(':');
          const list = (resume.content?.[sec as keyof NonNullable<Resume['content']>] ?? []) as {
            id: string;
            title?: string | null;
            subtitle?: string | null;
            location?: string | null;
            start_date?: string | null;
            end_date?: string | null;
            description?: string | null;
            bullets?: string[];
          }[];
          const entry = list.find((item) => item.id === id);
          if (entry) {
            effectiveText = buildEntryFallbackText(entry);
          }
        }
      }

      const resp = await resumesService.assistSection({
        action: aiAction,
        section_type: aiTarget.split(':')[0] || 'summary',
        text: effectiveText,
        target_role: resume.target_role,
        context_items: contextItems,
      });
      setAiResult(resp);
      setEditableSuggestion(
        resp.suggested_bullets.length > 0
          ? resp.suggested_bullets.join('\n')
          : (resp.suggested_text ?? ''),
      );
      setSelectedInferredSkills(resp.inferred_skills ?? resp.suggested_skills ?? []);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to generate AI suggestion.');
    } finally {
      setAiLoading(false);
    }
  };

  const applyWithMode = (applyMode: 'replace' | 'insert_below') => {
    if (!aiResult) return;
    setUndoSnapshot(JSON.parse(JSON.stringify(resume)) as Resume);

    if (aiResult.action === 'suggest_skills') {
      if (selectedInferredSkills.length > 0) {
        onApplyResumeUpdate((prev) => {
          const existing = new Set((prev.content?.skills ?? []).map((s) => s.name.toLowerCase()));
          const additions = selectedInferredSkills
            .filter((name) => !existing.has(name.toLowerCase()))
            .map((name) => ({ id: makeUuid(), name, category: 'technical' }));
          return {
            ...prev,
            content: {
              ...(prev.content ?? createEmptyContent()),
              skills: [...(prev.content?.skills ?? []), ...additions],
            },
          };
        });
      }
      setAiResult(null);
      return;
    }

    const suggestionText = editableSuggestion.trim();
    if (!suggestionText) {
      setAiResult(null);
      return;
    }

    if (aiTarget === 'summary') {
      onApplyResumeUpdate((prev) => ({
        ...prev,
        summary:
          applyMode === 'insert_below' && prev.summary?.trim()
            ? `${prev.summary.trim()}\n${suggestionText}`
            : suggestionText,
      }));
      setAiInputText(suggestionText);
      setAiResult(null);
      return;
    }

    const [sec, id] = aiTarget.split(':');
    if (sec && id) {
      onApplyResumeUpdate((prev) => {
        const currentContent = prev.content ?? createEmptyContent();
        const key = sec as
          | 'education'
          | 'projects'
          | 'experience'
          | 'certificates'
          | 'achievements'
          | 'leadership'
          | 'publications';
        const list = currentContent[key];
        if (!Array.isArray(list)) return prev;
        const lines = suggestionText
          .split('\n')
          .map((l) => l.replace(/^[-•*]\s*/, '').trim())
          .filter(Boolean);
        const writeAsBullets =
          aiResult.action === 'convert_to_bullets' ||
          (aiResult.action !== 'generate_summary' &&
            (aiResult.suggested_bullets.length > 0 || lines.length > 1));

        return {
          ...prev,
          sections: prev.sections.map((section) =>
            section.type === key ? { ...section, enabled: true } : section,
          ),
          content: {
            ...currentContent,
            [key]: list.map((item) => {
              if (item.id !== id) return item;
              if (writeAsBullets) {
                return {
                  ...item,
                  bullets:
                    applyMode === 'insert_below'
                      ? [...(item.bullets ?? []), ...lines]
                      : lines,
                };
              }
              return {
                ...item,
                description:
                  applyMode === 'insert_below' && item.description?.trim()
                    ? `${item.description.trim()}\n${suggestionText}`
                    : suggestionText,
              };
            }),
          },
        };
      });
      setAiInputText(suggestionText);
      setAiResult(null);
    }
  };

  const handleAnalyzeJob = async () => {
    if (jobDescription.trim().length < 20) {
      setJobError('Paste at least 20 characters of a job description to analyze.');
      return;
    }
    setJobLoading(true);
    setJobError(null);
    try {
      const resp = await resumesService.analyzeJobMatch({
        job_description: jobDescription,
        target_role: resume.target_role,
        skills: resume.content?.skills.map((s) => s.name) ?? [],
        projects: (resume.content?.projects ?? []).map((p) => ({
          title: p.title,
          summary: [p.description, ...(p.bullets ?? [])].filter(Boolean).join(' '),
        })),
        experience_bullets: (resume.content?.experience ?? []).flatMap((e) => e.bullets ?? []),
        summary: resume.summary,
        use_profile_fallback: true,
      });
      setJobResult(resp);
    } catch (err) {
      setJobError(err instanceof Error ? err.message : 'Job analysis failed.');
    } finally {
      setJobLoading(false);
    }
  };

  if (mode === 'quality') {
    const report = evaluateResumeQuality(resume, jobDescription);
    const tierBadgeClass =
      report.tier === 'Excellent'
        ? 'text-emerald-600'
        : report.tier === 'Good'
          ? 'text-blue-600 dark:text-blue-400'
          : report.tier === 'Needs Polish'
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-[var(--text-secondary)]';

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Internal Quality Indicator
            </span>
            <span className={`font-mono text-sm font-semibold ${tierBadgeClass}`}>
              {report.score}/100 ({report.tier})
            </span>
          </div>
          {report.insufficientContentReason && (
            <p className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/60 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-primary)]">
              {report.insufficientContentReason}
            </p>
          )}
          <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {report.disclaimer}
          </p>
        </div>

        <div className="space-y-2">
          {report.checks.map((chk) => (
            <div
              key={chk.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3"
            >
              <div className="flex items-start gap-2">
                {chk.status === 'pass' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                ) : chk.status === 'not_evaluated' ? (
                  <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {chk.title}
                    </span>
                    {chk.status === 'not_evaluated' ? (
                      <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        Not evaluated
                      </span>
                    ) : typeof chk.points === 'number' && typeof chk.maxPoints === 'number' ? (
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)]">
                        {chk.points}/{chk.maxPoints}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">{chk.detail}</p>
                </div>
              </div>
            </div>
          ))}
        </div>

        {report.recommendations.length > 0 && (
          <div className="rounded-xl border border-[var(--border-accent)] bg-[var(--bg-secondary)]/50 p-3.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
              Actionable Recommendations
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-[var(--text-primary)]">
              {report.recommendations.map((rec, idx) => (
                <li key={idx}>{rec}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  if (mode === 'job') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
          <div className="flex items-center gap-2">
            <Target className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-xs font-semibold text-[var(--text-primary)]">
              AI Job Match Analyzer
            </h3>
          </div>
          <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
            Compares a job description against this resume (or your Folio360 profile if empty).
          </p>
          <textarea
            rows={5}
            value={jobDescription}
            onChange={(e) => onJobDescriptionChange(e.target.value)}
            placeholder="Paste job responsibilities and required skills here..."
            className="mt-2.5 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--text-primary)] focus:outline-none"
          />
          {jobError && <p className="mt-1.5 text-xs text-red-600">{jobError}</p>}
          <div className="mt-3 flex justify-end">
            <PillButton
              variant="primary"
              size="sm"
              onClick={() => void handleAnalyzeJob()}
              disabled={jobLoading}
            >
              {jobLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Target className="h-3.5 w-3.5" />
              )}
              {jobLoading ? 'Analyzing...' : 'Analyze Alignment'}
            </PillButton>
          </div>
        </div>

        {jobResult && (
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                Matching Skills ({jobResult.matching_skills.length})
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {jobResult.matching_skills.length > 0 ? (
                  jobResult.matching_skills.map((s) => (
                    <span
                      key={s}
                      className="rounded-full border border-emerald-600/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300"
                    >
                      {s}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-[var(--text-secondary)]">
                    No direct skill overlaps detected yet.
                  </span>
                )}
              </div>
            </div>

            {jobResult.relevant_projects.length > 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Relevant Existing Projects
                </p>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {jobResult.relevant_projects.map((p) => (
                    <li key={p.title}>
                      <span className="font-semibold text-[var(--text-primary)]">{p.title}:</span>{' '}
                      <span className="text-[var(--text-secondary)]">{p.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(jobResult.relevant_experience?.length ?? 0) > 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Relevant Experience
                </p>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {jobResult.relevant_experience!.map((x) => (
                    <li key={x.title}>
                      <span className="font-semibold text-[var(--text-primary)]">{x.title}:</span>{' '}
                      <span className="text-[var(--text-secondary)]">{x.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                Keyword Alignment Checklist
              </p>
              <div className="mt-2 space-y-1">
                {jobResult.keyword_checklist.map((item) => (
                  <div key={item.keyword} className="flex items-center justify-between text-xs py-0.5">
                    <span className="text-[var(--text-primary)]">{item.keyword}</span>
                    <span
                      className={`font-mono text-[10px] uppercase ${
                        item.status === 'matched'
                          ? 'text-emerald-600'
                          : item.status === 'weak'
                            ? 'text-amber-500'
                            : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {(jobResult.reordering_suggestions?.length ?? 0) > 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Reordering & Section Suggestions
                </p>
                <ul className="mt-2 list-disc pl-4 space-y-1 text-xs text-[var(--text-primary)]">
                  {jobResult.reordering_suggestions!.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                  {(jobResult.section_improvements ?? []).map((s, i) => (
                    <li key={`imp-${i}`}>{s}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 p-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {jobResult.disclaimer}
            </p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-xs font-semibold text-[var(--text-primary)]">
              AI Resume Assistant
            </h3>
          </div>
          {undoSnapshot && (
            <button
              type="button"
              onClick={() => {
                onApplyResumeUpdate(() => undoSnapshot);
                setUndoSnapshot(null);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-medium)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] cursor-pointer"
            >
              <Undo2 className="h-3 w-3" />
              Undo Apply
            </button>
          )}
        </div>
        <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
          Grounded in your Folio360 profile. Review and edit suggestions before applying.
        </p>

        <div className="mt-3">
          <label className="block font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
            Target Section / Entry
          </label>
          <select
            value={aiTarget}
            onChange={(e) => loadTargetText(e.target.value)}
            className="mt-1 h-9 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 text-xs text-[var(--text-primary)]"
          >
            <option value="summary">Professional Summary</option>
            {(resume.content?.education ?? []).map((e) => (
              <option key={e.id} value={`education:${e.id}`}>
                Education: {e.title}
              </option>
            ))}
            {(resume.content?.experience ?? []).map((e) => (
              <option key={e.id} value={`experience:${e.id}`}>
                Experience: {e.title} ({e.subtitle})
              </option>
            ))}
            {(resume.content?.projects ?? []).map((p) => (
              <option key={p.id} value={`projects:${p.id}`}>
                Project: {p.title}
              </option>
            ))}
            {(resume.content?.certificates ?? []).map((c) => (
              <option key={c.id} value={`certificates:${c.id}`}>
                Certificate: {c.title}
              </option>
            ))}
            {(resume.content?.achievements ?? []).map((a) => (
              <option key={a.id} value={`achievements:${a.id}`}>
                Achievement: {a.title}
              </option>
            ))}
            {(resume.content?.leadership ?? []).map((l) => (
              <option key={l.id} value={`leadership:${l.id}`}>
                Leadership: {l.title}
              </option>
            ))}
            {(resume.content?.publications ?? []).map((pub) => (
              <option key={pub.id} value={`publications:${pub.id}`}>
                Publication: {pub.title}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-3">
          <label className="block font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
            Action
          </label>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            {AI_ACTIONS.map((act) => (
              <button
                key={act.key}
                type="button"
                onClick={() => setAiAction(act.key)}
                className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors cursor-pointer ${
                  aiAction === act.key
                    ? 'border-[var(--accent)] bg-[var(--nav-active-bg)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-medium)]'
                }`}
              >
                {act.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3">
          <label className="block font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
            Source Content
          </label>
          <textarea
            rows={4}
            value={aiInputText}
            onChange={(e) => setAiInputText(e.target.value)}
            placeholder="Select a section above or paste content to refine..."
            className="mt-1 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--text-primary)] focus:outline-none"
          />
        </div>

        {aiError && <p className="mt-2 text-xs text-red-600">{aiError}</p>}

        <div className="mt-3 flex justify-end">
          <PillButton
            variant="primary"
            size="sm"
            onClick={() => void handleRunAi()}
            disabled={aiLoading}
          >
            {aiLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {aiLoading ? 'Generating Preview...' : 'Preview Suggestion'}
          </PillButton>
        </div>
      </div>

      {aiResult && (
        <div className="rounded-xl border border-[var(--border-accent)] bg-[var(--bg-main)] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--accent)]">
              Compare & Edit Before Applying
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleRunAi()}
                disabled={aiLoading}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Regenerate
              </button>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(editableSuggestion);
                  setCopiedSuggestion(true);
                  window.setTimeout(() => setCopiedSuggestion(false), 1500);
                }}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Copy className="h-3 w-3" />
                {copiedSuggestion ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          {aiResult.action === 'suggest_skills' ? (
            <div className="space-y-3">
              {(aiResult.documented_skills?.length ?? 0) > 0 && (
                <div>
                  <p className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                    Already Documented in Your Profile
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {aiResult.documented_skills!.map((s) => (
                      <span
                        key={s}
                        className="rounded-full border border-emerald-600/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300"
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                  Inferred From Descriptions (Confirm to Add)
                </p>
                {(aiResult.inferred_skills?.length ?? aiResult.suggested_skills.length) === 0 ? (
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    No unrecorded skills inferred from your descriptions.
                  </p>
                ) : (
                  <div className="mt-1.5 space-y-1">
                    {(aiResult.inferred_skills?.length ? aiResult.inferred_skills : aiResult.suggested_skills).map(
                      (skill) => (
                        <label key={skill} className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                          <input
                            type="checkbox"
                            checked={selectedInferredSkills.includes(skill)}
                            onChange={(e) =>
                              setSelectedInferredSkills((prev) =>
                                e.target.checked ? [...prev, skill] : prev.filter((x) => x !== skill),
                              )
                            }
                          />
                          <span>{skill}</span>
                        </label>
                      ),
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {aiInputText.trim() && (
                <div>
                  <div className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                    Original Content
                  </div>
                  <div className="mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/30 p-2 text-[11px] text-[var(--text-secondary)] whitespace-pre-line">
                    {aiInputText}
                  </div>
                </div>
              )}

              <div>
                <div className="font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                  Suggested Content (Editable)
                </div>
                <textarea
                  rows={4}
                  value={editableSuggestion}
                  onChange={(e) => setEditableSuggestion(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] p-2.5 text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>
          )}

          {aiResult.missing_metric_prompts.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-300">
              <div className="font-semibold">Where to add real metrics (not fabricated):</div>
              <ul className="mt-1 list-disc pl-4 space-y-0.5">
                {aiResult.missing_metric_prompts.map((m, idx) => (
                  <li key={idx}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-[10px] text-[var(--text-secondary)]">{aiResult.disclaimer}</p>

          <div className="flex flex-wrap justify-end gap-2">
            <PillButton variant="ghost" size="sm" onClick={() => setAiResult(null)}>
              Reject
            </PillButton>
            {aiResult.action !== 'suggest_skills' && (
              <PillButton
                variant="secondary"
                size="sm"
                onClick={() => applyWithMode('insert_below')}
              >
                Insert Below
              </PillButton>
            )}
            <PillButton variant="primary" size="sm" onClick={() => applyWithMode('replace')}>
              <Check className="h-3.5 w-3.5" />
              {aiResult.action === 'suggest_skills' ? 'Add Confirmed Skills' : 'Replace Existing'}
            </PillButton>
          </div>
        </div>
      )}
    </div>
  );
};
