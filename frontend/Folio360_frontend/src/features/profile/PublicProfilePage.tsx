import React, { useMemo } from 'react';
import { ArrowLeft, Lock, Pencil } from 'lucide-react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/app/AuthContext';
import { LoadingState } from '@/design/components/EditorialStates';
import { FolioLogo } from '@/design/components/FolioLogo';
import { PillButton } from '@/design/components/PillButton';
import { ThemeToggle } from '@/design/components/ThemeToggle';
import { StrandCanvas } from '@/design/strands/StrandCanvas';
import { useApiQuery } from '@/hooks/useApiQuery';
import { publicService } from '@/services/api';
import { ApiClientError } from '@/services/http';
import { PublicAboutSection } from './public/PublicAboutSection';
import { PublicContactSection } from './public/PublicContactSection';
import { PublicCredentialsSection } from './public/PublicCredentialsSection';
import { PublicCurrentFocusSection } from './public/PublicCurrentFocusSection';
import { PublicEducationSection } from './public/PublicEducationSection';
import { PublicExperienceSection } from './public/PublicExperienceSection';
import { PublicProfileHero } from './public/PublicProfileHero';
import { PublicProjectsSection } from './public/PublicProjectsSection';
import { PublicPublicationsSection } from './public/PublicPublicationsSection';
import { PublicSectionNav } from './public/PublicSectionNav';
import { PublicSkillsSection } from './public/PublicSkillsSection';
import { resolvePublicProfileSections } from './public/resolvePublicProfileSections';

export const PublicProfilePage: React.FC = () => {
  const { handle, slug: explicitSlug } = useParams<{ handle?: string; slug?: string }>();
  const [searchParams] = useSearchParams();
  const srcParam = searchParams.get('src');
  const { user, isAuthenticated, isInitializing } = useAuth();

  // Supports both `/@username` (via `/:handle`) and `/u/:slug`
  const resolvedSlug = useMemo(() => {
    if (explicitSlug) return explicitSlug;
    if (handle && handle.startsWith('@')) return handle.slice(1);
    return null;
  }, [explicitSlug, handle]);

  const { data: profile, loading, error } = useApiQuery(
    async () => {
      if (!resolvedSlug) {
        throw new ApiClientError(404, 'NOT_FOUND', 'Profile not found.');
      }
      return publicService.getProfile(resolvedSlug, srcParam);
    },
    [resolvedSlug, srcParam, user?.id],
    Boolean(resolvedSlug),
  );

  const activeProfile = useMemo(() => {
    if (error || !profile || !resolvedSlug) return null;
    if (profile.slug && profile.slug.toLowerCase() !== resolvedSlug.toLowerCase()) {
      return null;
    }
    return profile;
  }, [error, profile, resolvedSlug]);

  const resolved = useMemo(
    () => (activeProfile ? resolvePublicProfileSections(activeProfile) : null),
    [activeProfile],
  );

  // Non-`@` unknown top-level paths fall back cleanly to home
  if (!resolvedSlug) {
    return <Navigate to="/" replace />;
  }

  const canonicalSlug = activeProfile?.slug ?? resolvedSlug;
  const isOwnProfile = Boolean(
    isAuthenticated &&
      activeProfile &&
      (activeProfile.is_owner === true ||
        (typeof activeProfile.is_owner !== 'boolean' &&
          Boolean(user?.slug) &&
          Boolean(activeProfile.slug) &&
          user!.slug.toLowerCase() === activeProfile.slug.toLowerCase())),
  );

  return (
    <div className="relative flex min-h-screen flex-col overflow-x-clip bg-[var(--bg-main)] text-[var(--text-primary)]">
      <a
        href="#profile-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-[var(--btn-primary-bg)] focus:px-4 focus:py-2 focus:text-xs focus:font-medium focus:text-[var(--btn-primary-text)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
      >
        Skip to profile content
      </a>

      {/* Editorial Masthead */}
      <header className="relative z-10 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]/92 backdrop-blur-xs">
        <div className="mx-auto flex min-h-16 max-w-[1200px] flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-6 py-2.5 md:px-10">
          <FolioLogo to="/" size="sm" />

          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            <span className="hidden lg:inline-block font-mono text-[11px] tracking-[0.02em] text-[var(--text-secondary)]">
              folio360.in/@{canonicalSlug}
            </span>
            <ThemeToggle />
            {isOwnProfile && (
              <div className="flex items-center gap-2">
                <PillButton
                  to="/workspace"
                  variant="secondary"
                  size="sm"
                  className="px-3 sm:px-4"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back to Overview
                </PillButton>
                <PillButton
                  to="/workspace/profile"
                  variant="primary"
                  size="sm"
                  className="px-3 sm:px-4"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit Profile
                </PillButton>
              </div>
            )}
          </div>
        </div>
      </header>

      <main id="profile-main" className="relative z-10 flex-1">
        {!activeProfile && (loading || isInitializing) ? (
          <div className="mx-auto max-w-[1200px] px-6 py-12 md:px-10">
            <LoadingState label="Loading public profile" />
          </div>
        ) : error || !activeProfile || !resolved ? (
          <div className="mx-auto max-w-md px-6 py-20 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-secondary)]">
              <Lock className="h-4 w-4 text-[var(--text-secondary)]" aria-hidden="true" />
            </div>
            <h1 className="mt-5 font-serif text-3xl text-[var(--text-primary)]">
              Profile unavailable
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
              This Folio360 public profile is disabled or does not exist.
            </p>
            <div className="mt-7 flex justify-center gap-3">
              <PillButton to="/" variant="secondary" size="sm">
                Back to Home
              </PillButton>
              {isAuthenticated && (
                <PillButton to="/workspace/profile" variant="primary" size="sm">
                  Profile Settings
                </PillButton>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Open Editorial Hero Spread with Subtle Strand Atmosphere */}
            <div className="relative overflow-hidden">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-45"
              >
                <StrandCanvas variant="subtle" className="h-full w-full" />
              </div>
              <div className="relative z-10 mx-auto max-w-[1200px] px-6 md:px-10">
                <PublicProfileHero profile={activeProfile} resolved={resolved} />
              </div>
            </div>

            {/* Integrated Sticky Editorial Section Index */}
            <PublicSectionNav sections={resolved.navSections} />

            {/* Distinct Editorial Sections */}
            <PublicAboutSection
              bio={resolved.bio}
              indexLabel={resolved.sectionIndexMap.about}
            />

            <PublicCurrentFocusSection
              items={resolved.currentActivities}
              indexLabel={resolved.sectionIndexMap.current_focus}
            />

            <PublicExperienceSection
              items={resolved.experience}
              documents={resolved.experienceDocs}
              indexLabel={resolved.sectionIndexMap.experience}
            />

            <PublicProjectsSection
              items={resolved.projects}
              indexLabel={resolved.sectionIndexMap.projects}
            />

            <PublicSkillsSection
              groups={resolved.skillGroups}
              totalCount={resolved.totalSkills}
              indexLabel={resolved.sectionIndexMap.skills}
            />

            <PublicEducationSection
              items={resolved.education}
              documents={resolved.educationDocs}
              indexLabel={resolved.sectionIndexMap.education}
            />

            <PublicPublicationsSection
              items={resolved.publications}
              indexLabel={resolved.sectionIndexMap.publications}
            />

            <PublicCredentialsSection
              title={resolved.credentialsTitle}
              certificates={resolved.certificates}
              certificateDocs={resolved.certificateDocs}
              achievements={resolved.achievements}
              indexLabel={resolved.sectionIndexMap.credentials}
            />

            <PublicContactSection
              fullName={activeProfile.full_name}
              resolved={resolved}
              indexLabel={resolved.sectionIndexMap.contact}
            />

            {isOwnProfile && (
              <div className="border-t border-[var(--border-subtle)] bg-[var(--surface-muted)]/60">
                <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-6 py-4 text-xs text-[var(--text-secondary)] md:px-10">
                  <span>Private documents stay hidden — only documents marked Public appear here.</span>
                  <Link
                    to="/workspace/profile"
                    className="rounded-sm font-medium text-[var(--text-primary)] underline underline-offset-4 hover:text-[var(--accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    Manage visibility
                  </Link>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {activeProfile && (
        <footer className="relative z-10 border-t border-[var(--border-subtle)] py-6">
          <div className="mx-auto flex max-w-[1200px] items-center justify-between px-6 text-xs text-[var(--text-secondary)] md:px-10">
            <span>Published on Folio360</span>
            <span className="font-mono text-[11px]">folio360.in/@{canonicalSlug}</span>
          </div>
        </footer>
      )}
    </div>
  );
};
