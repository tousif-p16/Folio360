import React from 'react';

interface PublicSectionHeaderProps {
  headingId: string;
  indexLabel?: string;
  eyebrow: string;
  title: string;
  count?: number;
  layout?: 'side' | 'stacked';
}

export const PublicSectionHeader: React.FC<PublicSectionHeaderProps> = ({
  headingId,
  indexLabel,
  eyebrow,
  title,
  count,
  layout = 'stacked',
}) => {
  if (layout === 'side') {
    return (
      <div className="lg:sticky lg:top-20">
        <div className="flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--accent)]">
          {indexLabel && <span>{indexLabel}</span>}
          {indexLabel && <span aria-hidden="true" className="h-px w-5 bg-[var(--border-accent)]" />}
          <span>{eyebrow}</span>
        </div>
        <h2
          id={headingId}
          className="mt-2.5 font-serif text-3xl sm:text-[2.15rem] leading-[1.08] tracking-[-0.015em] text-[var(--text-primary)]"
        >
          {title}
        </h2>
        {typeof count === 'number' && count > 0 && (
          <p className="mt-2 font-mono text-xs text-[var(--text-secondary)]">
            {count} {count === 1 ? 'entry' : 'entries'}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--accent)]">
          {indexLabel && <span>{indexLabel}</span>}
          {indexLabel && <span aria-hidden="true" className="h-px w-5 bg-[var(--border-accent)]" />}
          <span>{eyebrow}</span>
        </div>
        <h2
          id={headingId}
          className="mt-2 font-serif text-3xl sm:text-4xl leading-[1.08] tracking-[-0.015em] text-[var(--text-primary)]"
        >
          {title}
        </h2>
      </div>
      {typeof count === 'number' && count > 0 && (
        <span className="font-mono text-xs text-[var(--text-secondary)]">
          {count} {count === 1 ? 'entry' : 'entries'}
        </span>
      )}
    </div>
  );
};
