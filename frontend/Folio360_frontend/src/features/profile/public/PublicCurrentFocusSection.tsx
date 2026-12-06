import React from 'react';
import { PublicSectionHeader } from './PublicSectionHeader';
import type { ResolvedCurrentActivity } from './resolvePublicProfileSections';

interface PublicCurrentFocusSectionProps {
  items: ResolvedCurrentActivity[];
  indexLabel?: string;
}

export const PublicCurrentFocusSection: React.FC<PublicCurrentFocusSectionProps> = ({
  items,
  indexLabel,
}) => {
  if (items.length === 0) return null;

  return (
    <section
      id="current_focus"
      aria-labelledby="current-focus-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <PublicSectionHeader
              headingId="current-focus-heading"
              indexLabel={indexLabel}
              eyebrow="Current Focus"
              title="What I'm Doing"
              count={items.length}
              layout="side"
            />
          </div>

          <div className="lg:col-span-8">
            <ul className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] lg:border-t-0">
              {items.map((activity, idx) => (
                <li
                  key={`${activity.key}-${idx}`}
                  className="flex items-baseline gap-3.5 py-4 first:pt-1 last:pb-1"
                >
                  <span
                    aria-hidden="true"
                    className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                  />
                  <p className="text-base leading-relaxed text-[var(--text-primary)]">
                    <span className="font-serif text-xl sm:text-2xl text-[var(--text-primary)]">
                      {activity.label}
                    </span>
                    {activity.description && (
                      <>
                        <span
                          aria-hidden="true"
                          className="mx-2.5 text-[var(--border-medium)]"
                        >
                          —
                        </span>
                        <span className="text-sm sm:text-[15px] text-[var(--text-secondary)]">
                          {activity.description}
                        </span>
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
};
