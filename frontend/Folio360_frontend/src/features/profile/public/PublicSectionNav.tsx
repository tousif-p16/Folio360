import React, { useEffect, useState } from 'react';
import type { PublicNavSection, PublicSectionId } from './resolvePublicProfileSections';

interface PublicSectionNavProps {
  sections: PublicNavSection[];
}

export const PublicSectionNav: React.FC<PublicSectionNavProps> = ({ sections }) => {
  const [activeId, setActiveId] = useState<PublicSectionId | null>(sections[0]?.id ?? null);

  useEffect(() => {
    setActiveId(sections[0]?.id ?? null);
  }, [sections]);

  useEffect(() => {
    if (sections.length < 2 || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const elements = sections
      .map((section) => document.getElementById(section.id))
      .filter((el): el is HTMLElement => el !== null);

    if (elements.length === 0) return;

    const intersecting = new Set<HTMLElement>();

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          if (entry.isIntersecting) {
            intersecting.add(target);
          } else {
            intersecting.delete(target);
          }
        }
        if (intersecting.size > 0) {
          const topmost = Array.from(intersecting).sort(
            (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
          )[0];
          setActiveId(topmost.id as PublicSectionId);
        }
      },
      {
        rootMargin: '-15% 0px -65% 0px',
        threshold: 0,
      },
    );

    for (const el of elements) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [sections]);

  if (sections.length < 2) {
    return null;
  }

  return (
    <nav
      aria-label="Profile sections"
      className="sticky top-0 z-20 border-y border-[var(--border-subtle)] bg-[var(--bg-main)]/92 backdrop-blur-md"
    >
      <div className="mx-auto flex max-w-[1200px] items-center gap-6 overflow-x-auto px-6 md:px-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {sections.map((section) => {
          const isActive = activeId === section.id;
          return (
            <a
              key={section.id}
              href={`#${section.id}`}
              aria-current={isActive ? 'location' : undefined}
              onClick={() => setActiveId(section.id)}
              className={`relative inline-flex shrink-0 items-baseline gap-2 py-3.5 text-xs font-medium tracking-[0.02em] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                isActive
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="font-mono text-[10px] text-[var(--accent)]">
                {section.indexLabel}
              </span>
              <span>{section.label}</span>
              {typeof section.count === 'number' && section.count > 0 && (
                <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                  ({section.count})
                </span>
              )}
              <span
                aria-hidden="true"
                className={`absolute inset-x-0 bottom-0 h-[2px] transition-opacity ${
                  isActive ? 'bg-[var(--text-primary)] opacity-100' : 'opacity-0'
                }`}
              />
            </a>
          );
        })}
      </div>
    </nav>
  );
};
