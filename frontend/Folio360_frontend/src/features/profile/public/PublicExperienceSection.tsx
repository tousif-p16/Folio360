import React from 'react';
import { ArrowUpRight, MapPin } from 'lucide-react';
import {
  formatExperienceDateRange,
  formatExperienceDuration,
  formatExperienceLocation,
  getExperienceTypeLabel,
} from '@/features/experience/experienceHelpers';
import type { PublicProfile, PublicProfileDocument } from '@/types/api';
import { toSafeExternalUrl } from '@/utils/urlSecurity';
import { PublicDocumentCard } from './PublicDocumentsSection';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicExperienceSectionProps {
  items: NonNullable<PublicProfile['sections']['experience']>;
  documents?: PublicProfileDocument[];
  indexLabel?: string;
}

export const PublicExperienceSection: React.FC<PublicExperienceSectionProps> = ({
  items,
  documents = [],
  indexLabel,
}) => {
  const totalCount = items.length + documents.length;
  if (totalCount === 0) return null;

  return (
    <section
      id="experience"
      aria-labelledby="experience-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <PublicSectionHeader
              headingId="experience-heading"
              indexLabel={indexLabel}
              eyebrow="Career & Roles"
              title="Experience"
              count={totalCount}
              layout="side"
            />
          </div>

          <div className="space-y-8 lg:col-span-8">
            {items.length > 0 && (
              <ol className="relative space-y-10 border-l border-[var(--border-subtle)] pl-6 sm:pl-8">
              {items.map((exp, idx) => {
                const dateRange = formatExperienceDateRange(
                  exp.start_date,
                  exp.end_date,
                  exp.is_current,
                );
                const duration = formatExperienceDuration(
                  exp.start_date,
                  exp.end_date,
                  exp.is_current,
                );
                const locationLabel = formatExperienceLocation({
                  location: exp.location ?? null,
                  is_remote: Boolean(exp.is_remote),
                });
                const safeOrgUrl = toSafeExternalUrl(exp.organization_url);

                return (
                  <li key={`${exp.organization}-${exp.role}-${idx}`} className="relative">
                    {/* Timeline Node */}
                    <span
                      aria-hidden="true"
                      className={`absolute -left-[calc(1.5rem+5px)] top-2 h-2.5 w-2.5 rounded-full sm:-left-[calc(2rem+5px)] ${
                        exp.is_current
                          ? 'bg-[var(--accent)] ring-4 ring-[var(--bg-main)]'
                          : 'border border-[var(--accent)] bg-[var(--bg-main)]'
                      }`}
                    />

                    {/* Top Meta Line */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--text-secondary)]">
                      <span className="text-[var(--text-primary)]">{dateRange}</span>
                      {duration && (
                        <>
                          <span aria-hidden="true" className="text-[var(--border-medium)]">
                            ·
                          </span>
                          <span>{duration}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-[var(--border-medium)]">
                        /
                      </span>
                      <span className="uppercase tracking-[0.12em] text-[var(--accent)]">
                        {getExperienceTypeLabel(exp.type)}
                      </span>
                      {exp.is_current && (
                        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] uppercase tracking-[0.1em] text-emerald-700 dark:text-emerald-300">
                          Current
                        </span>
                      )}
                      {exp.featured && (
                        <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--accent)]">
                          ★ Featured
                        </span>
                      )}
                    </div>

                    <h3 className="mt-2 font-serif text-2xl leading-snug text-[var(--text-primary)] sm:text-[1.75rem]">
                      {exp.role}
                    </h3>

                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                      <span className="font-medium text-[var(--text-primary)]">
                        {safeOrgUrl ? (
                          <a
                            href={safeOrgUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-sm transition-colors hover:text-[var(--accent)] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            <span>{exp.organization}</span>
                            <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          </a>
                        ) : (
                          exp.organization
                        )}
                      </span>

                      {locationLabel && (
                        <span className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                          <MapPin className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                          {locationLabel}
                        </span>
                      )}
                    </div>

                    {exp.description && (
                      <p className="mt-3 max-w-[62ch] whitespace-pre-line text-sm leading-relaxed text-[var(--text-secondary)]">
                        {exp.description}
                      </p>
                    )}

                    {exp.highlights && exp.highlights.length > 0 && (
                      <ul className="mt-3.5 max-w-[62ch] space-y-2 text-sm leading-relaxed text-[var(--text-primary)]">
                        {exp.highlights.map((hl, hlIdx) => (
                          <li key={hlIdx} className="flex items-start gap-3">
                            <span
                              aria-hidden="true"
                              className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--accent)]"
                            />
                            <span>{hl}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {exp.skills && exp.skills.length > 0 && (
                      <p className="mt-4 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {exp.skills.join(' · ')}
                      </p>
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
