import React from 'react';
import { StrandCanvas } from '@/design/strands/StrandCanvas';

interface PublicHeroVisualFallbackProps {
  className?: string;
}

/**
 * Miniature continuation of Folio360's existing flowing-strands background
 * artwork rendered inside the hero portrait frame when no public profile photo
 * is available (no photo uploaded, `show_photo=false`, or broken image).
 */
export const PublicHeroVisualFallback: React.FC<PublicHeroVisualFallbackProps> = ({
  className = '',
}) => {
  return (
    <div
      aria-hidden="true"
      data-testid="hero-visual-fallback"
      className={`relative h-full w-full overflow-hidden bg-[var(--bg-secondary)] select-none ${className}`}
    >
      <StrandCanvas
        variant="dashboard-card"
        opacityScale={1.35}
        className="h-full w-full"
      />
    </div>
  );
};
