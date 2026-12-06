import React from 'react';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicAboutSectionProps {
  bio: string | null;
  indexLabel?: string;
}

export const PublicAboutSection: React.FC<PublicAboutSectionProps> = ({ bio, indexLabel }) => {
  if (!bio) return null;

  return (
    <section
      id="about"
      aria-labelledby="about-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <PublicSectionHeader
              headingId="about-heading"
              indexLabel={indexLabel}
              eyebrow="Overview"
              title="About"
              layout="side"
            />
          </div>

          <div className="lg:col-span-8">
            <div className="border-l-2 border-[var(--border-accent)] pl-6 sm:pl-8">
              <p className="max-w-[65ch] whitespace-pre-line text-base leading-[1.85] text-[var(--text-primary)] sm:text-[17px]">
                {bio}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
