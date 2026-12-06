import React, { useState } from 'react';
import { ArrowUpRight, GraduationCap, Mail, MapPin, Phone } from 'lucide-react';
import { resolveAvatarUrl } from '@/features/profile/profileHelpers';
import type { PublicProfile } from '@/types/api';
import { PublicHeroVisualFallback } from './PublicHeroVisualFallback';
import type { ResolvedPublicProfile } from './resolvePublicProfileSections';

interface PublicProfileHeroProps {
  profile: PublicProfile;
  resolved: ResolvedPublicProfile;
}

export const PublicProfileHero: React.FC<PublicProfileHeroProps> = ({ profile, resolved }) => {
  const safeAvatarUrl = resolveAvatarUrl(profile.avatar_url);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const [loadedAvatarUrl, setLoadedAvatarUrl] = useState<string | null>(null);

  const showPhoto = Boolean(safeAvatarUrl && failedAvatarUrl !== safeAvatarUrl);
  const isPhotoLoaded = Boolean(safeAvatarUrl && loadedAvatarUrl === safeAvatarUrl);

  const { safeLinks } = resolved;

  const identityItems: string[] = [];
  if (resolved.academicLine) identityItems.push(resolved.academicLine);
  for (const meta of resolved.academicMeta) {
    identityItems.push(meta);
  }

  const primarySocialLinks = [
    safeLinks.linkedin ? { label: 'LinkedIn', url: safeLinks.linkedin } : null,
    safeLinks.github ? { label: 'GitHub', url: safeLinks.github } : null,
    safeLinks.website ? { label: 'Website', url: safeLinks.website } : null,
  ].filter((item): item is { label: string; url: string } => item !== null);

  const sanitizedTel = resolved.phone ? resolved.phone.replace(/[^\d+]/g, '') : '';

  return (
    <section
      aria-label="Profile overview"
      className="py-10 sm:py-14 md:py-16 lg:py-20"
    >
      <div className="grid grid-cols-1 gap-8 sm:grid-cols-12 sm:items-center lg:gap-12">
        {/* Editorial Typography Column */}
        <div className="sm:col-span-7 md:col-span-8">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--accent)]">
            <span aria-hidden="true" className="h-px w-8 bg-[var(--accent)]" />
            <span>@{profile.slug}</span>
            {resolved.location && (
              <>
                <span aria-hidden="true" className="text-[var(--border-medium)]">
                  /
                </span>
                <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                  <MapPin className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                  {resolved.location}
                </span>
              </>
            )}
          </div>

          <h1 className="mt-4 font-serif text-5xl leading-[0.98] tracking-[-0.025em] text-[var(--text-primary)] sm:text-5xl md:text-6xl lg:text-[4.5rem]">
            {profile.full_name}
          </h1>

          {resolved.headline && (
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-[var(--text-secondary)] sm:mt-5 sm:text-lg lg:text-xl">
              {resolved.headline}
            </p>
          )}

          {identityItems.length > 0 && (
            <div className="mt-5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-[var(--text-secondary)]">
              <GraduationCap
                className="h-4 w-4 shrink-0 text-[var(--accent)]"
                aria-hidden="true"
              />
              {identityItems.map((item, idx) => (
                <React.Fragment key={`${item}-${idx}`}>
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-[var(--border-medium)]">
                      ·
                    </span>
                  )}
                  <span className={idx === 0 ? 'font-medium text-[var(--text-primary)]' : ''}>
                    {item}
                  </span>
                </React.Fragment>
              ))}
            </div>
          )}

          {(resolved.contactEmail || resolved.phone || primarySocialLinks.length > 0) && (
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 sm:mt-8">
              {resolved.contactEmail && (
                <a
                  href={`mailto:${resolved.contactEmail}`}
                  className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--btn-primary-bg)] px-5 text-xs font-medium tracking-[0.02em] text-[var(--btn-primary-text)] transition-colors hover:bg-[var(--btn-primary-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Contact</span>
                </a>
              )}

              {primarySocialLinks.map((link) => (
                <a
                  key={link.label}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`${link.label} profile`}
                  className="group inline-flex items-center gap-1 border-b border-[var(--border-medium)] pb-0.5 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span>{link.label}</span>
                  <ArrowUpRight
                    className="h-3.5 w-3.5 text-[var(--text-secondary)] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
                    aria-hidden="true"
                  />
                </a>
              ))}

              {resolved.phone && sanitizedTel && (
                <a
                  href={`tel:${sanitizedTel}`}
                  className="inline-flex items-center gap-1.5 font-mono text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Phone className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                  <span>{resolved.phone}</span>
                </a>
              )}
            </div>
          )}
        </div>

        {/* Dedicated Editorial Portrait / Animated Fallback Column */}
        <div className="order-first sm:order-last sm:col-span-5 sm:flex sm:justify-end md:col-span-4">
          <div className="w-28 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]/85 p-1.5 sm:w-48 md:w-56 lg:w-[272px]">
            <div className="relative aspect-[5/6] overflow-hidden rounded-xl bg-[var(--bg-secondary)]">
              {showPhoto && safeAvatarUrl ? (
                <img
                  src={safeAvatarUrl}
                  alt={`${profile.full_name} portrait`}
                  decoding="async"
                  fetchPriority="high"
                  onLoad={() => setLoadedAvatarUrl(safeAvatarUrl)}
                  onError={() => setFailedAvatarUrl(safeAvatarUrl)}
                  className={`h-full w-full object-cover object-center transition-opacity duration-300 motion-reduce:transition-none ${
                    isPhotoLoaded ? 'opacity-100' : 'opacity-95'
                  }`}
                />
              ) : (
                <PublicHeroVisualFallback />
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
