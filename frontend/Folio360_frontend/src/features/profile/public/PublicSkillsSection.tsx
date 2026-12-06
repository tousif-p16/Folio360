import React from 'react';
import { PublicSectionHeader } from './PublicSectionHeader';
import type { SkillGroup } from './resolvePublicProfileSections';

interface PublicSkillsSectionProps {
  groups: SkillGroup[];
  totalCount: number;
  indexLabel?: string;
}

function formatProficiency(proficiency: string | null): string | null {
  if (!proficiency) return null;
  const trimmed = proficiency.trim();
  if (!trimmed) return null;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

function getProficiencySegments(proficiency: string | null): number {
  const normalized = (proficiency ?? '').trim().toLowerCase();
  if (normalized === 'expert') return 4;
  if (normalized === 'advanced') return 3;
  if (normalized === 'intermediate') return 2;
  if (normalized === 'beginner') return 1;
  return 0;
}

export const PublicSkillsSection: React.FC<PublicSkillsSectionProps> = ({
  groups,
  totalCount,
  indexLabel,
}) => {
  if (groups.length === 0 || totalCount === 0) return null;

  return (
    <section
      id="skills"
      aria-labelledby="skills-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <PublicSectionHeader
          headingId="skills-heading"
          indexLabel={indexLabel}
          eyebrow="Capabilities"
          title="Skills & Expertise"
          count={totalCount}
        />

        <div className="mt-10 divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
          {groups.map((group) => (
            <div
              key={group.key}
              className="grid grid-cols-1 gap-6 py-8 md:grid-cols-12 md:gap-10"
            >
              <div className="md:col-span-4">
                <h3 className="font-serif text-xl leading-snug text-[var(--text-primary)] sm:text-2xl">
                  {group.label}
                </h3>
                <p className="mt-1 font-mono text-[11px] text-[var(--text-secondary)]">
                  {group.items.length} {group.items.length === 1 ? 'skill' : 'skills'}
                </p>
              </div>

              <ul className="grid grid-cols-1 gap-x-10 gap-y-3.5 sm:grid-cols-2 md:col-span-8">
                {group.items.map((skill, idx) => {
                  const level = formatProficiency(skill.proficiency);
                  const segments = getProficiencySegments(skill.proficiency);

                  return (
                    <li
                      key={`${group.key}-${skill.name}-${idx}`}
                      className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)]/70 pb-2.5"
                    >
                      <span className="text-sm font-medium text-[var(--text-primary)]">
                        {skill.name}
                      </span>

                      {level && (
                        <div className="flex shrink-0 items-center gap-2.5">
                          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                            {level}
                          </span>
                          {segments > 0 && (
                            <span
                              aria-hidden="true"
                              className="inline-flex items-center gap-0.5"
                            >
                              {[1, 2, 3, 4].map((dot) => (
                                <span
                                  key={dot}
                                  className={`h-1 w-2.5 rounded-full ${
                                    dot <= segments
                                      ? 'bg-[var(--accent)]'
                                      : 'bg-[var(--progress-track)]'
                                  }`}
                                />
                              ))}
                            </span>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
