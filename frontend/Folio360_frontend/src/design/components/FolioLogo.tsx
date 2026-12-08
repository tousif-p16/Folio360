import React from 'react';
import { Link } from 'react-router-dom';

interface FolioLogoProps {
  to?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export const FolioLogo: React.FC<FolioLogoProps> = ({
  to = '/',
  size = 'md',
  className = '',
}) => {
  const iconSize = size === 'sm' ? 24 : 30;
  const textClass = size === 'sm' ? 'text-xl' : 'text-[1.45rem]';

  const content = (
    <span className={`inline-flex items-center gap-2 select-none ${className}`}>
      {/* Folio360 folded-F circular monogram mark */}
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="10 10 440 450"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <path
          fill="var(--logo-primary)"
          d="M296.8 46.7 A203 203 0 1 0 162.9 430 C140 412 125 385 128 346 A148 148 0 0 1 320 121 Q330 85 296.8 46.7 Z"
        />
        <path
          fill="var(--logo-accent)"
          d="M137 237 H290 C284 270 262 292 232 292 H195 V382.04 A148 148 0 0 0 331.8 131.5 Q338 90 318 55.5 A203 203 0 0 1 200.8 439 C165 420 140 395 137 350 Z"
        />
        <path
          fill="var(--logo-fold-shadow)"
          d="M137 237 H288 L282 257 H137 Z"
        />
        <path
          fill="var(--logo-primary)"
          d="M213 143 H322 C316 178 292 200 255 200 H213 Z"
        />
        <path
          fill="var(--logo-fold-highlight)"
          d="M213 146 L137 218 H213 Z"
        />
      </svg>
      <span
        className={`font-serif tracking-[-0.015em] leading-none ${textClass}`}
      >
        <span style={{ color: 'var(--logo-primary)' }}>Folio</span>
        <span style={{ color: 'var(--logo-accent)' }}>360</span>
      </span>
    </span>
  );

  if (!to) return content;

  return (
    <Link
      to={to}
      className="inline-flex items-center focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-sm"
    >
      {content}
    </Link>
  );
};
