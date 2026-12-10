import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  formatCredentialDate,
  getAchievementCategoryLabel,
  getCertificateCategoryLabel,
  getVerificationStatusMeta,
} from '@/features/certificates/certificateHelpers';
import type { PublicProfile, PublicProfileDocument } from '@/types/api';
import { toSafeExternalUrl } from '@/utils/urlSecurity';
import { PublicDocumentCard } from './PublicDocumentsSection';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicCredentialsSectionProps {
  title: string;
  certificates: NonNullable<PublicProfile['sections']['certificates']>;
  certificateDocs?: PublicProfileDocument[];
  achievements: NonNullable<PublicProfile['sections']['achievements']>;
  indexLabel?: string;
}

export const PublicCredentialsSection: React.FC<PublicCredentialsSectionProps> = ({
  title,
  certificates,
  certificateDocs = [],
  achievements,
  indexLabel,
}) => {
  const totalCount = certificates.length + certificateDocs.length + achievements.length;
  if (totalCount === 0) return null;

  const showSubheadings =
    (certificates.length > 0 || certificateDocs.length > 0) && achievements.length > 0;

  return (
    <section
      id="credentials"
      aria-labelledby="credentials-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <PublicSectionHeader
          headingId="credentials-heading"
          indexLabel={indexLabel}
          eyebrow="Recognition"
          title={title}
          count={totalCount}
        />

        <div className="mt-10 space-y-12">
          {(certificates.length > 0 || certificateDocs.length > 0) && (
            <div className="space-y-8">
              {showSubheadings && (
                <h3 className="mb-5 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--text-secondary)]">
                  Certificates
                </h3>
              )}
              {certificates.length > 0 && (
                <div className="grid grid-cols-1 gap-x-10 gap-y-8 md:grid-cols-2">
                {certificates.map((cert, idx) => {
                  const verifMeta = getVerificationStatusMeta(
                    (cert.verification_status as
                      | 'self_reported'
                      | 'link_provided'
                      | 'issuer_verified') ?? 'self_reported',
                  );
                  const safeVerifyUrl = toSafeExternalUrl(cert.verification_url);
                  const issueLabel = formatCredentialDate(cert.issue_date);
                  const expiryLabel = formatCredentialDate(cert.expiry_date);
                  const metaParts = [
                    cert.issuer,
                    cert.category ? getCertificateCategoryLabel(cert.category) : null,
                    issueLabel,
                    expiryLabel ? `Valid until ${expiryLabel}` : null,
                  ].filter(Boolean);

                  return (
                    <article
                      key={`${cert.name}-${idx}`}
                      className="flex flex-col border-t border-[var(--border-subtle)] pt-5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] ${verifMeta.classes}`}
                        >
                          {verifMeta.label}
                        </span>
                        {cert.featured && (
                          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--accent)]">
                            ★ Featured
                          </span>
                        )}
                      </div>

                      <h4 className="mt-3 font-serif text-xl leading-snug text-[var(--text-primary)] sm:text-2xl">
                        {cert.name}
                      </h4>

                      {metaParts.length > 0 && (
                        <p className="mt-1 text-xs text-[var(--text-secondary)]">
                          {metaParts.join(' · ')}
                        </p>
                      )}

                      {cert.credential_id && (
                        <p className="mt-2 font-mono text-[11px] text-[var(--text-secondary)]">
                          ID: {cert.credential_id}
                        </p>
                      )}

                      {cert.document && (
                        <div className="mt-4">
                          <PublicDocumentCard doc={cert.document} />
                        </div>
                      )}

                      {safeVerifyUrl && (
                        <div className="mt-auto pt-4">
                          <a
                            href={safeVerifyUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group inline-flex items-center gap-1 border-b border-[var(--border-accent)] pb-0.5 text-xs font-medium text-[var(--accent)] transition-colors hover:border-[var(--text-primary)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            <span>Verify credential</span>
                            <ArrowUpRight
                              className="h-3 w-3 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
                              aria-hidden="true"
                            />
                          </a>
                        </div>
                      )}
                    </article>
                  );
                })}
                </div>
              )}
              {certificateDocs.length > 0 && (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {certificateDocs.map((doc) => (
                    <PublicDocumentCard key={doc.id} doc={doc} />
                  ))}
                </div>
              )}
            </div>
          )}

          {achievements.length > 0 && (
            <div className={showSubheadings ? 'border-t border-[var(--border-subtle)] pt-10' : ''}>
              {showSubheadings && (
                <h3 className="mb-5 font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--text-secondary)]">
                  Achievements &amp; Distinctions
                </h3>
              )}
              <ol className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {achievements.map((ach, idx) => {
                  const formattedDate = formatCredentialDate(ach.date);
                  const meta = [ach.organization, formattedDate].filter(Boolean).join(' · ');

                  return (
                    <li
                      key={`${ach.title}-${idx}`}
                      className="grid grid-cols-1 gap-2 py-5 md:grid-cols-12 md:items-baseline md:gap-8"
                    >
                      <div className="md:col-span-3">
                        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--accent)]">
                          {getAchievementCategoryLabel(ach.category)}
                        </span>
                      </div>

                      <div className="md:col-span-9">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h4 className="font-serif text-xl leading-snug text-[var(--text-primary)] sm:text-2xl">
                            {ach.title}
                          </h4>
                          {ach.featured && (
                            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--accent)]">
                              ★ Featured
                            </span>
                          )}
                        </div>
                        {meta && (
                          <p className="mt-1 text-xs text-[var(--text-secondary)]">{meta}</p>
                        )}
                        {ach.description && (
                          <p className="mt-2 max-w-[62ch] whitespace-pre-line text-sm leading-relaxed text-[var(--text-secondary)]">
                            {ach.description}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
