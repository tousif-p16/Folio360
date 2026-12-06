import React, { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { formatProjectPeriod, resolveProjectImageUrl } from '@/features/projects/projectHelpers';
import type { PublicProfile } from '@/types/api';
import { toSafeExternalUrl } from '@/utils/urlSecurity';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicProjectsSectionProps {
  items: NonNullable<PublicProfile['sections']['projects']>;
  indexLabel?: string;
}

export const PublicProjectsSection: React.FC<PublicProjectsSectionProps> = ({
  items,
  indexLabel,
}) => {
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  if (items.length === 0) return null;

  const markImageFailed = (src: string) => {
    setFailedImages((prev) => (prev[src] ? prev : { ...prev, [src]: true }));
  };

  return (
    <section
      id="projects"
      aria-labelledby="projects-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <PublicSectionHeader
          headingId="projects-heading"
          indexLabel={indexLabel}
          eyebrow="Portfolio"
          title="Projects"
          count={items.length}
        />

        <div className="mt-10 grid grid-cols-1 gap-x-10 gap-y-12 md:grid-cols-2">
          {items.map((proj, idx) => {
            const displayIndex = String(idx + 1).padStart(2, '0');
            const coverImage = proj.images?.[0];
            const rawCoverSrc = coverImage ? resolveProjectImageUrl(coverImage.url) : '';
            const safeCoverSrc = rawCoverSrc && !failedImages[rawCoverSrc] ? rawCoverSrc : '';
            const safeLiveUrl = toSafeExternalUrl(proj.live_url);
            const safeGithubUrl = toSafeExternalUrl(proj.github_url);
            const hasDates = Boolean(proj.start_date || proj.end_date);
            const period = hasDates ? formatProjectPeriod(proj) : null;
            const distinctDescription =
              proj.description && proj.description.trim() !== proj.summary.trim()
                ? proj.description.trim()
                : null;

            return (
              <article
                key={`${proj.title}-${idx}`}
                className="flex flex-col border-t border-[var(--border-subtle)] pt-6"
              >
                {safeCoverSrc && (
                  <div className="mb-5 aspect-[16/10] overflow-hidden rounded-xl bg-[var(--bg-secondary)]">
                    <img
                      src={safeCoverSrc}
                      alt={coverImage?.alt || proj.title}
                      loading="lazy"
                      decoding="async"
                      onError={() => markImageFailed(safeCoverSrc)}
                      className="h-full w-full object-cover"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                  <div className="flex flex-wrap items-center gap-2 uppercase tracking-[0.14em] text-[var(--accent)]">
                    <span>{displayIndex}</span>
                    {proj.category && (
                      <>
                        <span aria-hidden="true" className="text-[var(--border-medium)]">
                          /
                        </span>
                        <span className="text-[var(--text-secondary)]">{proj.category}</span>
                      </>
                    )}
                    {proj.featured && (
                      <span className="rounded-full border border-[var(--border-accent)] bg-[var(--nav-active-bg)] px-2 py-0.5 text-[10px]">
                        Featured
                      </span>
                    )}
                  </div>
                  {period && <span className="text-[var(--text-secondary)]">{period}</span>}
                </div>

                <h3 className="mt-2.5 font-serif text-2xl leading-snug text-[var(--text-primary)] sm:text-[1.75rem]">
                  {proj.title}
                </h3>

                <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
                  {proj.summary}
                </p>

                {distinctDescription && (
                  <p className="mt-2 line-clamp-3 whitespace-pre-line text-xs leading-relaxed text-[var(--text-secondary)]">
                    {distinctDescription}
                  </p>
                )}

                {proj.technologies && proj.technologies.length > 0 && (
                  <p className="mt-4 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {proj.technologies.join(' · ')}
                  </p>
                )}

                {(safeLiveUrl || safeGithubUrl) && (
                  <div className="mt-auto flex flex-wrap items-center gap-6 pt-5 text-xs font-medium">
                    {safeLiveUrl && (
                      <a
                        href={safeLiveUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group inline-flex items-center gap-1 border-b border-[var(--text-primary)] pb-0.5 text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span>View Project</span>
                        <ArrowUpRight
                          className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
                          aria-hidden="true"
                        />
                      </a>
                    )}
                    {safeGithubUrl && (
                      <a
                        href={safeGithubUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group inline-flex items-center gap-1 border-b border-[var(--border-medium)] pb-0.5 text-[var(--text-secondary)] transition-colors hover:border-[var(--text-primary)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      >
                        <span>Source</span>
                        <ArrowUpRight
                          className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
                          aria-hidden="true"
                        />
                      </a>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
};
