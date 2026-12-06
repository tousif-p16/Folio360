import React from 'react';
import { ArrowUpRight, Mail, MapPin, Phone } from 'lucide-react';
import type { ResolvedPublicProfile } from './resolvePublicProfileSections';

interface PublicContactSectionProps {
  fullName: string;
  resolved: ResolvedPublicProfile;
  indexLabel?: string;
}

export const PublicContactSection: React.FC<PublicContactSectionProps> = ({
  fullName,
  resolved,
  indexLabel,
}) => {
  if (!resolved.hasContactSection) return null;

  const hasDirectContact = Boolean(resolved.contactEmail || resolved.phone || resolved.location);
  const hasLinks = resolved.safeLinks.all.length > 0;
  const sanitizedTel = resolved.phone ? resolved.phone.replace(/[^\d+]/g, '') : '';

  return (
    <section
      id="contact"
      aria-labelledby="contact-heading"
      className="scroll-mt-16 bg-[var(--bg-secondary)]/55 py-16 sm:py-24"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-6">
            <div className="flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--accent)]">
              {indexLabel && <span>{indexLabel}</span>}
              {indexLabel && (
                <span aria-hidden="true" className="h-px w-5 bg-[var(--border-accent)]" />
              )}
              <span>Connect</span>
            </div>

            <h2
              id="contact-heading"
              className="mt-3 font-serif text-3xl leading-[1.08] tracking-[-0.015em] text-[var(--text-primary)] sm:text-5xl"
            >
              Contact &amp; Links
            </h2>

            {hasDirectContact && (
              <div className="mt-8 space-y-3.5 text-sm">
                {resolved.contactEmail && (
                  <div>
                    <a
                      href={`mailto:${resolved.contactEmail}`}
                      aria-label={`Email ${fullName}`}
                      className="group inline-flex items-center gap-3 rounded-sm text-base font-medium text-[var(--text-primary)] transition-colors hover:text-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <Mail className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                      <span className="border-b border-transparent group-hover:border-[var(--accent)]">
                        {resolved.contactEmail}
                      </span>
                    </a>
                  </div>
                )}

                {resolved.phone && sanitizedTel && (
                  <div>
                    <a
                      href={`tel:${sanitizedTel}`}
                      aria-label={`Call ${fullName}`}
                      className="inline-flex items-center gap-3 rounded-sm font-mono text-sm text-[var(--text-primary)] transition-colors hover:text-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <Phone className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                      <span>{resolved.phone}</span>
                    </a>
                  </div>
                )}

                {resolved.location && (
                  <div className="inline-flex items-center gap-3 text-sm text-[var(--text-secondary)]">
                    <MapPin className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span>{resolved.location}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {hasLinks && (
            <div className="lg:col-span-6 lg:self-end">
              <p className="mb-3 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--text-secondary)]">
                Profiles &amp; Links
              </p>
              <ul className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                {resolved.safeLinks.all.map((item, idx) => (
                  <li key={`${item.kind}-${item.label}-${idx}`}>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex items-center justify-between py-3.5 text-sm font-medium text-[var(--text-primary)] transition-colors hover:text-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <span>{item.label}</span>
                      <ArrowUpRight
                        className="h-4 w-4 text-[var(--text-secondary)] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[var(--accent)]"
                        aria-hidden="true"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
