import React from 'react';
import { formatEducationPeriod, getEducationLevelLabel } from '@/features/education/educationHelpers';
import type { PublicProfile, PublicProfileDocument } from '@/types/api';
import { PublicDocumentCard } from './PublicDocumentsSection';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicEducationSectionProps {
  items: NonNullable<PublicProfile['sections']['education']>;
  documents?: PublicProfileDocument[];
  indexLabel?: string;
}

export const PublicEducationSection: React.FC<PublicEducationSectionProps> = ({
  items,
  documents = [],
  indexLabel,
}) => {
  const totalCount = items.length + documents.length;
  if (totalCount === 0) return null;

  return (
    <section
      id="education"
      aria-labelledby="education-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <PublicSectionHeader
              headingId="education-heading"
              indexLabel={indexLabel}
              eyebrow="Academic Record"
              title="Education"
              count={totalCount}
              layout="side"
            />
          </div>

          <div className="space-y-8 lg:col-span-8">
            {items.length > 0 && (
              <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] lg:border-t-0">
              {items.map((edu, idx) => {
                const hasDates = Boolean(edu.start_year || edu.end_year || edu.is_current);
                const period = hasDates ? formatEducationPeriod(edu) : null;
                const location = [edu.state, edu.country].filter(Boolean).join(', ');
                const subMeta = [
                  edu.university_or_board,
                  edu.education_level ? getEducationLevelLabel(edu.education_level) : null,
                  location || null,
                ].filter(Boolean);

                return (
                  <li
                    key={`${edu.institution}-${edu.degree}-${idx}`}
                    className="py-7 first:pt-2 last:pb-2"
                  >
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
                      <h3 className="font-serif text-2xl leading-snug text-[var(--text-primary)] sm:text-[1.7rem]">
                        {edu.degree}
                        {edu.branch ? ` · ${edu.branch}` : ''}
                      </h3>
                      {period && (
                        <span className="shrink-0 font-mono text-xs text-[var(--text-secondary)]">
                          {period}
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="text-sm font-medium text-[var(--text-primary)]">
                        {edu.institution}
                      </p>
                      {edu.result && (
                        <span className="rounded-full border border-[var(--border-accent)] bg-[var(--nav-active-bg)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                          {edu.result}
                        </span>
                      )}
                    </div>

                    {subMeta.length > 0 && (
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        {subMeta.join(' · ')}
                      </p>
                    )}

                    {edu.specialization && (
                      <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
                        Specialization: {edu.specialization}
                      </p>
                    )}

                    {edu.description && (
                      <p className="mt-3 max-w-[62ch] whitespace-pre-line text-sm leading-relaxed text-[var(--text-secondary)]">
                        {edu.description}
                      </p>
                    )}

                    {edu.achievements && edu.achievements.length > 0 && (
                      <ul className="mt-3 max-w-[62ch] space-y-1.5 text-sm text-[var(--text-primary)]">
                        {edu.achievements.map((item, achIdx) => (
                          <li key={achIdx} className="flex items-start gap-3">
                            <span
                              aria-hidden="true"
                              className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--accent)]"
                            />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
              </ol>
            )}

            {documents.length > 0 && (
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                {documents.map((doc) => (
                  <PublicDocumentCard key={doc.id} doc={doc} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
