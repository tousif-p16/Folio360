import React from 'react';
import { formatCredentialDate } from '@/features/certificates/certificateHelpers';
import type { PublicProfile } from '@/types/api';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicPublicationsSectionProps {
  items: NonNullable<PublicProfile['sections']['achievements']>;
  indexLabel?: string;
}

export const PublicPublicationsSection: React.FC<PublicPublicationsSectionProps> = ({
  items,
  indexLabel,
}) => {
  if (items.length === 0) return null;

  return (
    <section
      id="publications"
      aria-labelledby="publications-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <PublicSectionHeader
              headingId="publications-heading"
              indexLabel={indexLabel}
              eyebrow="Scholarship"
              title="Research & Publications"
              count={items.length}
              layout="side"
            />
          </div>

          <div className="lg:col-span-8">
            <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] lg:border-t-0">
              {items.map((pub, idx) => {
                const formattedDate = formatCredentialDate(pub.date);
                const citationNum = String(idx + 1).padStart(2, '0');

                return (
                  <li key={`${pub.title}-${idx}`} className="py-6 first:pt-2 last:pb-2">
                    <div className="flex items-start gap-4">
                      <span className="mt-1.5 shrink-0 font-mono text-xs text-[var(--accent)]">
                        [{citationNum}]
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="font-serif text-xl leading-snug text-[var(--text-primary)] sm:text-2xl">
                            {pub.title}
                          </h3>
                          {formattedDate && (
                            <span className="shrink-0 font-mono text-xs text-[var(--text-secondary)]">
                              {formattedDate}
                            </span>
                          )}
                        </div>

                        {(pub.organization || pub.featured) && (
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                            {pub.organization && (
                              <span className="italic text-[var(--text-primary)]">
                                {pub.organization}
                              </span>
                            )}
                            {pub.featured && (
                              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--accent)]">
                                ★ Featured
                              </span>
                            )}
                          </div>
                        )}

                        {pub.description && (
                          <p className="mt-2.5 max-w-[62ch] whitespace-pre-line text-sm leading-relaxed text-[var(--text-secondary)]">
                            {pub.description}
                          </p>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
};
