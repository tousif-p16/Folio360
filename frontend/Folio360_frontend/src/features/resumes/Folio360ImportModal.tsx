import React, { useState } from 'react';
import { Download, Loader2, X } from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import { formatDocumentCategory, formatUploadDestination } from '@/features/documents/DocumentUploadWidget';
import { resumesService } from '@/services/api/resumes.service';
import type { Resume, ResumeEntryItem, ResumeExtractedDocumentEntry, UUID } from '@/types/api';
import {
  type ResumePortfolioData,
  makeUuid,
  mapAchievementToEntry,
  mapCertificateToEntry,
  mapEducationToEntry,
  mapExperienceToEntry,
  mapProjectToEntry,
  mapSkillToEntry,
} from './resumeTemplates';

interface Folio360ImportModalProps {
  open: boolean;
  onClose: () => void;
  portfolioData: ResumePortfolioData;
  currentResume: Resume;
  onImport: (updater: (prev: Resume) => Resume) => void;
}

export const Folio360ImportModal: React.FC<Folio360ImportModalProps> = ({
  open,
  onClose,
  portfolioData,
  onImport,
}) => {
  const [includePersonal, setIncludePersonal] = useState(true);
  const [includeSummary, setIncludeSummary] = useState(false);
  const [selectedEdu, setSelectedEdu] = useState<UUID[]>(() =>
    portfolioData.education.map((e) => e.id),
  );
  const [selectedProj, setSelectedProj] = useState<UUID[]>(() =>
    portfolioData.projects.map((p) => p.id),
  );
  const [selectedExp, setSelectedExp] = useState<UUID[]>(() =>
    portfolioData.experience.map((x) => x.id),
  );
  const [selectedSkills, setSelectedSkills] = useState<UUID[]>(() =>
    portfolioData.skills.map((s) => s.id),
  );
  const [selectedCerts, setSelectedCerts] = useState<UUID[]>(() =>
    portfolioData.certificates.map((c) => c.id),
  );
  const [selectedAchs, setSelectedAchs] = useState<UUID[]>(() =>
    portfolioData.achievements.map((a) => a.id),
  );
  const [selectedDocs, setSelectedDocs] = useState<UUID[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);

  if (!open) return null;

  const toggle = (list: UUID[], setList: (v: UUID[]) => void, id: UUID) => {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const mapExtractedDocToEntry = (item: ResumeExtractedDocumentEntry): ResumeEntryItem => ({
    id: makeUuid(),
    source_id: item.document_id,
    title: item.title,
    subtitle: item.subtitle,
    start_date: item.date,
    tags: item.tags ?? [],
    description: item.description,
    bullets: item.bullets ?? [],
  });

  const handleApplyImport = async () => {
    let extractedItems: ResumeExtractedDocumentEntry[] = [];
    if (selectedDocs.length > 0) {
      setExtracting(true);
      setExtractError(null);
      try {
        const res = await resumesService.extractDocuments(selectedDocs);
        extractedItems = res.items ?? [];
      } catch (err) {
        setExtractError(
          err instanceof Error
            ? err.message
            : 'Unable to extract details from the selected documents right now.',
        );
        setExtracting(false);
        return;
      }
      setExtracting(false);
    }

    const bySection = (
      section: ResumeExtractedDocumentEntry['target_section'],
    ): ResumeEntryItem[] =>
      extractedItems
        .filter((item) => item.target_section === section)
        .map(mapExtractedDocToEntry);

    onImport((prev) => {
      const content = prev.content ?? {
        education: [],
        skills: [],
        projects: [],
        experience: [],
        certificates: [],
        achievements: [],
        leadership: [],
        publications: [],
      };

      const dedupePush = <T extends { source_id?: UUID | null }>(
        existing: T[],
        incoming: T[],
      ) => {
        const existingSourceIds = new Set(
          existing.map((item) => item.source_id).filter(Boolean),
        );
        return [
          ...existing,
          ...incoming.filter((item) => !item.source_id || !existingSourceIds.has(item.source_id)),
        ];
      };

      const newEducation = dedupePush(
        content.education,
        [
          ...portfolioData.education
            .filter((e) => selectedEdu.includes(e.id))
            .map(mapEducationToEntry),
          ...bySection('education'),
        ],
      );
      const newProjects = dedupePush(
        content.projects,
        [
          ...portfolioData.projects
            .filter((p) => selectedProj.includes(p.id))
            .map(mapProjectToEntry),
          ...bySection('projects'),
        ],
      );
      const newExperience = dedupePush(
        content.experience,
        [
          ...portfolioData.experience
            .filter((x) => selectedExp.includes(x.id))
            .map(mapExperienceToEntry),
          ...bySection('experience'),
        ],
      );
      const newCertificates = dedupePush(
        content.certificates,
        [
          ...portfolioData.certificates
            .filter((c) => selectedCerts.includes(c.id))
            .map(mapCertificateToEntry),
          ...bySection('certificates'),
        ],
      );
      const newAchievements = dedupePush(
        content.achievements,
        [
          ...portfolioData.achievements
            .filter((a) => selectedAchs.includes(a.id))
            .map(mapAchievementToEntry),
          ...bySection('achievements'),
        ],
      );

      const touchedSections = new Set(extractedItems.map((i) => i.target_section));
      const nextSections = prev.sections.map((sec) =>
        touchedSections.has(sec.type as ResumeExtractedDocumentEntry['target_section'])
          ? { ...sec, enabled: true }
          : sec,
      );

      const existingSkillNames = new Set(
        content.skills.map((s) => s.name.toLowerCase()),
      );
      const newSkills = [
        ...content.skills,
        ...portfolioData.skills
          .filter((s) => selectedSkills.includes(s.id))
          .map(mapSkillToEntry)
          .filter((s) => !existingSkillNames.has(s.name.toLowerCase())),
      ];

      const prof = portfolioData.profile;
      const nextPersonal = includePersonal && prof
        ? {
            ...prev.personal,
            full_name: prev.personal.full_name || prof.full_name,
            headline: prev.personal.headline || prof.headline,
            email: prev.personal.email || prof.contact_email,
            phone: prev.personal.phone || prof.phone,
            location: prev.personal.location || prof.location,
            linkedin: prev.personal.linkedin || prof.links?.linkedin || '',
            github: prev.personal.github || prof.links?.github || '',
            website: prev.personal.website || prof.website || '',
          }
        : prev.personal;

      return {
        ...prev,
        personal: nextPersonal,
        sections: nextSections,
        summary:
          includeSummary && prof?.bio && !prev.summary?.trim()
            ? prof.bio
            : prev.summary,
        content: {
          ...content,
          education: newEducation,
          projects: newProjects,
          experience: newExperience,
          certificates: newCertificates,
          achievements: newAchievements,
          skills: newSkills,
        },
      };
    });
    onClose();
  };

  const renderGroup = (
    title: string,
    items: { id: UUID; label: string; sub?: string | null }[],
    selected: UUID[],
    setSelected: (v: UUID[]) => void,
  ) => (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/35 p-3.5">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-primary)]">
          {title} ({selected.length}/{items.length})
        </span>
        {items.length > 0 && (
          <button
            type="button"
            onClick={() =>
              setSelected(
                selected.length === items.length ? [] : items.map((i) => i.id),
              )
            }
            className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
          >
            {selected.length === items.length ? 'Clear all' : 'Select all'}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          No records found in this Folio360 module yet.
        </p>
      ) : (
        <div className="mt-2.5 max-h-36 space-y-1.5 overflow-y-auto pr-1">
          {items.map((item) => (
            <label
              key={item.id}
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-2 text-xs"
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={selected.includes(item.id)}
                onChange={() => toggle(selected, setSelected, item.id)}
              />
              <div className="min-w-0">
                <div className="font-medium text-[var(--text-primary)]">{item.label}</div>
                {item.sub && (
                  <div className="truncate text-[11px] text-[var(--text-secondary)]">{item.sub}</div>
                )}
              </div>
            </label>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/55 p-4 backdrop-blur-xs">
      <div className="my-auto flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col rounded-2xl border border-[var(--border-medium)] bg-[var(--bg-main)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
          <div>
            <h2 className="font-serif text-2xl text-[var(--text-primary)]">
              Import from Folio360
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Preview and select portfolio records to append into this resume. Existing edits will
              not be overwritten.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import modal"
            className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto px-6 py-4">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/35 p-3.5 space-y-2">
            <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={includePersonal}
                onChange={(e) => setIncludePersonal(e.target.checked)}
              />
              <span>
                Fill blank Contact Information from Profile (
                {portfolioData.profile?.full_name || 'Profile'})
              </span>
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={includeSummary}
                onChange={(e) => setIncludeSummary(e.target.checked)}
              />
              <span>Import Profile Bio as Summary (only if summary is currently empty)</span>
            </label>
          </div>

          {renderGroup(
            'Education',
            portfolioData.education.map((e) => ({
              id: e.id,
              label: `${e.degree}${e.branch ? `, ${e.branch}` : ''}`,
              sub: e.institution,
            })),
            selectedEdu,
            setSelectedEdu,
          )}

          {renderGroup(
            'Projects',
            portfolioData.projects.map((p) => ({
              id: p.id,
              label: p.title,
              sub: p.summary,
            })),
            selectedProj,
            setSelectedProj,
          )}

          {renderGroup(
            'Experience',
            portfolioData.experience.map((x) => ({
              id: x.id,
              label: `${x.role} — ${x.organization}`,
              sub: x.start_date,
            })),
            selectedExp,
            setSelectedExp,
          )}

          {renderGroup(
            'Skills',
            portfolioData.skills.map((s) => ({
              id: s.id,
              label: s.name,
              sub: s.category,
            })),
            selectedSkills,
            setSelectedSkills,
          )}

          {renderGroup(
            'Certifications',
            portfolioData.certificates.map((c) => ({
              id: c.id,
              label: c.name,
              sub: c.issuer,
            })),
            selectedCerts,
            setSelectedCerts,
          )}

          {renderGroup(
            'Achievements',
            portfolioData.achievements.map((a) => ({
              id: a.id,
              label: a.title,
              sub: a.organization,
            })),
            selectedAchs,
            setSelectedAchs,
          )}

          {renderGroup(
            'Uploaded Documents (Auto-Extracted)',
            (portfolioData.documents ?? []).map((d) => ({
              id: d.id,
              label: d.title,
              sub: `${formatDocumentCategory(d.category)} · ${formatUploadDestination(d.upload_destination)}`,
            })),
            selectedDocs,
            setSelectedDocs,
          )}

          {extractError && (
            <p className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]">
              {extractError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-6 py-4">
          <PillButton variant="ghost" size="sm" onClick={onClose} disabled={extracting}>
            Cancel
          </PillButton>
          <PillButton
            variant="primary"
            size="sm"
            onClick={() => void handleApplyImport()}
            disabled={extracting}
          >
            {extracting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {extracting ? 'Extracting & Importing…' : 'Import Selected Entries'}
          </PillButton>
        </div>
      </div>
    </div>
  );
};
