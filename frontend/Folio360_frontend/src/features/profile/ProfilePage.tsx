import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Award,
  BookOpen,
  Briefcase,
  Camera,
  Check,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  FileText,
  FolderGit2,
  Globe,
  GraduationCap,
  Link2,
  Lock,
  Mail,
  MapPin,
  Phone,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
} from 'lucide-react';
import { Link, useOutletContext } from 'react-router-dom';
import { useAuth } from '@/app/AuthContext';
import { ErrorState, LoadingState } from '@/design/components/EditorialStates';
import { PillButton } from '@/design/components/PillButton';
import { StrandCanvas } from '@/design/strands/StrandCanvas';
import { validateFullName, validateUsername } from '@/features/auth/validation';
import { CategoryDocumentsSection } from '@/features/documents/CategoryDocumentsSection';
import { useNotifications } from '@/features/notifications/NotificationContext';
import type { WorkspaceOutletContext } from '@/layouts/WorkspaceLayout';
import {
  achievementsService,
  certificatesService,
  documentsService,
  educationService,
  experienceService,
  profileService,
  projectsService,
  skillsService,
} from '@/services/api';
import type { SkillRecord } from '@/services/api/skills.service';
import { ApiClientError } from '@/services/http';
import type {
  Achievement,
  ActivityCategory,
  Certificate,
  Completeness,
  CurrentActivityItem,
  Document,
  Education,
  Experience,
  Profile,
  ProfileLinkItem,
  Project,
  PublicSettings,
} from '@/types/api';
import { ACTIVITY_OPTIONS, resolveAvatarUrl } from './profileHelpers';
import { InterestsSelector } from './InterestsSelector';
import { ProfilePictureEditorModal } from './ProfilePictureEditorModal';
import { toSafeExternalUrl } from '@/utils/urlSecurity';

type ProfileViewMode = 'dashboard' | 'edit';

const PUBLIC_SECTION_CONTROLS = [
  ['show_photo', 'Profile Photo'],
  ['show_summary', 'Headline & Bio'],
  ['current_activities', 'Current Activities'],
  ['education', 'Academic & Education'],
  ['projects', 'Projects'],
  ['skills', 'Skills'],
  ['experience', 'Experience'],
  ['certificates', 'Certificates'],
  ['achievements', 'Achievements'],
  ['show_github', 'GitHub Link'],
] as const;

const MAX_ADDITIONAL_LINKS = 20;
const MAX_LINK_LABEL_LENGTH = 60;

function isValidHttpUrl(value: string): boolean {
  if (!value.trim()) return true;
  return toSafeExternalUrl(value) !== null;
}

function isValidEmail(value: string): boolean {
  if (!value.trim()) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function formatShortDate(iso?: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    year: 'numeric',
  });
}

export const ProfilePage: React.FC = () => {
  const { user, refreshUser } = useAuth();
  const { hasHost, notifySuccess, notifyError } = useNotifications();
  const workspaceCtx = useOutletContext<WorkspaceOutletContext | null>();
  const refetchDashboard = workspaceCtx?.refetchDashboard;

  const [viewMode, setViewMode] = useState<ProfileViewMode>('dashboard');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveErrorState] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccessState] = useState<string | null>(null);

  const setSaveError = useCallback(
    (msg: string | null) => {
      if (hasHost) {
        if (msg) notifyError(msg, 'Profile');
      } else {
        setSaveErrorState(msg);
      }
    },
    [hasHost, notifyError],
  );

  const setSaveSuccess = useCallback(
    (msg: string | null) => {
      if (hasHost) {
        if (msg) notifySuccess(msg, 'Profile');
      } else {
        setSaveSuccessState(msg);
      }
    },
    [hasHost, notifySuccess],
  );

  const [profile, setProfile] = useState<Profile | null>(null);
  const [visibility, setVisibility] = useState<PublicSettings | null>(null);
  const [completeness, setCompleteness] = useState<Completeness | null>(null);

  // Portfolio / Profile Overview data
  const [educations, setEducations] = useState<Education[]>([]);
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [experiences, setExperiences] = useState<Experience[]>([]);

  // Form fields (connected to PATCH /profile/me)
  const [fullName, setFullName] = useState('');
  const [headline, setHeadline] = useState('');
  const [bio, setBio] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [college, setCollege] = useState('');
  const [department, setDepartment] = useState('');
  const [academicYear, setAcademicYear] = useState('');
  const [graduationYear, setGraduationYear] = useState('');
  const [website, setWebsite] = useState('');
  const [linkedin, setLinkedin] = useState('');
  const [github, setGithub] = useState('');
  const [customLinks, setCustomLinks] = useState<ProfileLinkItem[]>([]);
  const [interests, setInterests] = useState<string[]>([]);
  const [selectedActivities, setSelectedActivities] = useState<ActivityCategory[]>([]);
  const [activityDescriptions, setActivityDescriptions] = useState<
    Partial<Record<ActivityCategory, string>>
  >({});
  const [otherActivityLabel, setOtherActivityLabel] = useState('');

  // Public Handle & Avatar state
  const [username, setUsername] = useState('');
  const [savedUsername, setSavedUsername] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [usernameError, setUsernameError] = useState<string | undefined>();
  const [savingUsername, setSavingUsername] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

  const hydrateProfileForm = useCallback((prof: Profile) => {
    setProfile(prof);
    setFullName(prof.full_name ?? '');
    setHeadline(prof.headline ?? '');
    setBio(prof.bio ?? '');
    setDateOfBirth(prof.date_of_birth ?? '');
    setContactEmail(prof.contact_email ?? '');
    setPhone(prof.phone ?? '');
    setLocation(prof.location ?? '');
    setCollege(prof.college ?? '');
    setDepartment(prof.department ?? '');
    setAcademicYear(prof.academic_year ?? '');
    setGraduationYear(prof.graduation_year ? String(prof.graduation_year) : '');
    setWebsite(prof.website ?? '');
    setLinkedin(prof.links?.linkedin ?? '');
    setGithub(prof.links?.github ?? '');
    setCustomLinks(prof.links?.other ?? []);
    setInterests(prof.interests ?? []);

    const activities = prof.current_activities ?? [];
    setSelectedActivities(activities.map((a) => a.key));
    const descMap: Partial<Record<ActivityCategory, string>> = {};
    for (const item of activities) {
      if (item.description) descMap[item.key] = item.description;
      if (item.key === 'other' && item.label) setOtherActivityLabel(item.label);
    }
    setActivityDescriptions(descMap);

    setUsername(prof.slug ?? '');
    setSavedUsername(prof.slug ?? '');
    setAvatarUrl(prof.avatar_url ?? null);
  }, []);

  const loadProfileData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        prof,
        vis,
        comp,
        eduRes,
        skillsRes,
        certRes,
        achRes,
        projRes,
        docRes,
        expRes,
      ] = await Promise.all([
        profileService.getMe(),
        profileService.getVisibility(),
        profileService.getCompleteness().catch(() => null),
        educationService.list({ page: 1, page_size: 20 }).catch(() => ({ items: [] as Education[] })),
        skillsService.listMySkills({ page: 1, page_size: 100 }).catch(() => ({ items: [] as SkillRecord[] })),
        certificatesService.list({ page: 1, page_size: 20 }).catch(() => ({ items: [] as Certificate[] })),
        achievementsService.list({ page: 1, page_size: 20 }).catch(() => ({ items: [] as Achievement[] })),
        projectsService.list({ page: 1, page_size: 20 }).catch(() => ({ items: [] as Project[] })),
        documentsService.list({ page: 1, page_size: 20 }).catch(() => ({ items: [] as Document[] })),
        experienceService.list({ page: 1, page_size: 20 }).catch(() => ({ items: [] as Experience[] })),
      ]);

      hydrateProfileForm(prof);
      setVisibility(vis);
      setCompleteness(comp);
      setEducations(eduRes.items ?? []);
      setSkills(skillsRes.items ?? []);
      setCertificates(certRes.items ?? []);
      setAchievements(achRes.items ?? []);
      setProjects(projRes.items ?? []);
      setDocuments(docRes.items ?? []);
      setExperiences(expRes.items ?? []);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err
          : new ApiClientError(500, 'PROFILE_LOAD_ERROR', 'Unable to load your profile.'),
      );
    } finally {
      setLoading(false);
    }
  }, [hydrateProfileForm]);

  useEffect(() => {
    void loadProfileData();
  }, [loadProfileData]);

  // Debounced username/slug availability check
  useEffect(() => {
    if (!username || username === savedUsername) {
      setUsernameStatus('idle');
      setUsernameError(undefined);
      return;
    }
    const validationErr = validateUsername(username);
    if (validationErr) {
      setUsernameStatus('invalid');
      setUsernameError(validationErr);
      return;
    }

    let active = true;
    setUsernameStatus('checking');
    setUsernameError(undefined);

    const timer = window.setTimeout(async () => {
      try {
        const res = await profileService.checkSlugAvailability(username);
        if (!active) return;
        if (res.available) {
          setUsernameStatus('available');
          setUsernameError(undefined);
        } else {
          setUsernameStatus('taken');
          setUsernameError(res.reason || 'That username is already taken.');
        }
      } catch {
        if (!active) return;
        setUsernameStatus('idle');
      }
    }, 320);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [username, savedUsername]);

  const handleSaveUsername = async () => {
    if (savingUsername || username === savedUsername) return;
    const err = validateUsername(username);
    if (err) {
      setUsernameError(err);
      return;
    }
    setSavingUsername(true);
    setSaveError(null);
    setSaveSuccess(null);
    try {
      const updated = await profileService.updateSlug(username);
      hydrateProfileForm(updated);
      setUsernameStatus('idle');
      await refreshUser();
      refetchDashboard?.();
      setSaveSuccess(`Public portfolio link updated to /@${updated.slug}.`);
    } catch (e) {
      setSaveError(
        e instanceof ApiClientError ? e.message : 'Unable to update your public username.',
      );
    } finally {
      setSavingUsername(false);
    }
  };

  const toggleActivity = (key: ActivityCategory) => {
    setSelectedActivities((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !visibility) return;

    setSaveError(null);
    setSaveSuccess(null);

    const nameErr = validateFullName(fullName);
    if (nameErr) {
      setSaveError(nameErr);
      return;
    }
    if (!isValidEmail(contactEmail)) {
      setSaveError('Contact email must be a valid email address.');
      return;
    }
    if (phone.trim() && (phone.trim().length < 5 || phone.trim().length > 30)) {
      setSaveError('Phone number must be between 5 and 30 characters.');
      return;
    }

    let parsedGradYear: number | null = null;
    if (graduationYear.trim()) {
      const numericYear = Number(graduationYear.trim());
      if (!Number.isInteger(numericYear) || numericYear < 1950 || numericYear > 2100) {
        setSaveError('Graduation year must be a valid four-digit year (1950–2100).');
        return;
      }
      parsedGradYear = numericYear;
    }

    if (!isValidHttpUrl(website)) {
      setSaveError('Website must be a valid https:// or http:// URL.');
      return;
    }
    if (!isValidHttpUrl(linkedin)) {
      setSaveError('LinkedIn URL must be a valid https:// or http:// URL.');
      return;
    }
    if (!isValidHttpUrl(github)) {
      setSaveError('GitHub URL must be a valid https:// or http:// URL.');
      return;
    }
    for (const item of customLinks) {
      const trimmedLabel = item.label.trim();
      const trimmedUrl = item.url.trim();
      if (!trimmedLabel && !trimmedUrl) {
        continue;
      }
      if (!trimmedLabel) {
        setSaveError(`Please provide a label for additional link "${trimmedUrl}".`);
        return;
      }
      if (trimmedLabel.length > MAX_LINK_LABEL_LENGTH) {
        setSaveError(
          `Additional link label "${trimmedLabel.slice(0, 24)}…" must not exceed ${MAX_LINK_LABEL_LENGTH} characters.`,
        );
        return;
      }
      if (!trimmedUrl) {
        setSaveError(`Please provide a URL for additional link "${trimmedLabel}".`);
        return;
      }
      if (!isValidHttpUrl(trimmedUrl)) {
        setSaveError(
          `Additional link "${trimmedLabel}" must be a valid https:// or http:// URL.`,
        );
        return;
      }
    }

    const cleanedCustomLinks = customLinks
      .filter((l) => l.label.trim() && l.url.trim())
      .map((l) => ({ label: l.label.trim(), url: l.url.trim() }));

    if (cleanedCustomLinks.length > MAX_ADDITIONAL_LINKS) {
      setSaveError(`At most ${MAX_ADDITIONAL_LINKS} additional links are allowed.`);
      return;
    }

    setSaving(true);
    try {
      const activityPayload: CurrentActivityItem[] = selectedActivities.map((key) => ({
        key,
        ...(key === 'other' && otherActivityLabel.trim()
          ? { label: otherActivityLabel.trim() }
          : {}),
        ...(activityDescriptions[key]?.trim()
          ? { description: activityDescriptions[key]!.trim() }
          : {}),
      }));

      const [updatedProfile, updatedVis, updatedComp] = await Promise.all([
        profileService.updateMe({
          full_name: fullName.trim(),
          date_of_birth: dateOfBirth.trim() || null,
          headline: headline.trim() || null,
          bio: bio.trim() || null,
          contact_email: contactEmail.trim() || null,
          phone: phone.trim() || null,
          location: location.trim() || null,
          college: college.trim() || null,
          department: department.trim() || null,
          academic_year: academicYear.trim() || null,
          graduation_year: parsedGradYear,
          website: website.trim() || null,
          links: {
            linkedin: linkedin.trim() || null,
            github: github.trim() || null,
            other: cleanedCustomLinks,
          },
          interests,
          current_activities: activityPayload,
        }),
        profileService.updateVisibility({
          public_enabled: visibility.public_enabled,
          public_sections: visibility.public_sections,
          public_contact: visibility.public_contact,
        }),
        profileService.getCompleteness().catch(() => completeness),
      ]);

      hydrateProfileForm(updatedProfile);
      setVisibility(updatedVis);
      if (updatedComp) setCompleteness(updatedComp);
      await refreshUser();
      refetchDashboard?.();
      setSaveSuccess('Profile saved to database and synchronized across Sharing and QR.');
      setViewMode('dashboard');
    } catch (e) {
      setSaveError(
        e instanceof ApiClientError
          ? e.message
          : 'Unable to save profile changes. Please try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCopyPublicUrl = async () => {
    const url = `${window.location.origin}/@${savedUsername}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      setSaveError('Unable to copy link to clipboard.');
    }
  };

  const handleAvatarSaved = async (newUrl: string) => {
    setAvatarUrl(newUrl);
    setProfile((prev) => (prev ? { ...prev, avatar_url: newUrl } : prev));
    await refreshUser();
    refetchDashboard?.();
    setSaveSuccess('Profile photo updated.');
  };

  const handleAvatarRemoved = async () => {
    setAvatarUrl(null);
    setProfile((prev) => (prev ? { ...prev, avatar_url: null } : prev));
    await refreshUser();
    refetchDashboard?.();
    setSaveSuccess('Profile photo removed.');
  };

  const resolvedAvatarUrl = resolveAvatarUrl(avatarUrl);
  const completionPercent = useMemo(() => {
    if (typeof completeness?.percent === 'number') {
      return Math.min(100, Math.max(0, Math.round(completeness.percent)));
    }
    const dashPct = workspaceCtx?.dashboard?.completeness?.percent;
    if (typeof dashPct === 'number') {
      return Math.min(100, Math.max(0, Math.round(dashPct)));
    }
    return 0;
  }, [completeness?.percent, workspaceCtx?.dashboard?.completeness?.percent]);

  const groupedSkills = useMemo(() => {
    const technical = skills.filter(
      (s) => s.category === 'technical' || s.category === 'tool' || s.category === 'language',
    );
    const soft = skills.filter((s) => s.category === 'soft');
    const categorizedIds = new Set([...technical, ...soft].map((s) => s.id));
    const remaining = skills.filter((s) => !categorizedIds.has(s.id));
    return {
      technical: [...technical, ...remaining],
      soft,
    };
  }, [skills]);

  const primaryEducation = useMemo(
    () => educations.find((e) => e.is_current) ?? educations[0] ?? null,
    [educations],
  );

  const resolvedCollege = college || primaryEducation?.institution || null;
  const resolvedDepartment =
    department || primaryEducation?.branch || primaryEducation?.programme || null;
  const resolvedGradYear =
    graduationYear || (primaryEducation?.end_year ? String(primaryEducation.end_year) : null);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1160px] px-6 py-10 md:px-10">
        <LoadingState label="Loading profile" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-[1160px] px-6 py-10 md:px-10">
        <ErrorState error={error} onRetry={loadProfileData} />
      </div>
    );
  }

  const publicUrl = savedUsername ? `${window.location.origin}/@${savedUsername}` : '';
  const displayEmail = contactEmail || user?.email || '';

  const safeWebsiteUrl = toSafeExternalUrl(profile?.website);
  const safeLinkedinUrl = toSafeExternalUrl(profile?.links?.linkedin);
  const safeGithubUrl = toSafeExternalUrl(profile?.links?.github);
  const safeAdditionalLinks = (profile?.links?.other ?? [])
    .map((item) => {
      const label = item.label?.trim() ?? '';
      const safeUrl = toSafeExternalUrl(item.url);
      if (!label || !safeUrl) return null;
      return { label, url: safeUrl };
    })
    .filter((item): item is { label: string; url: string } => item !== null);
  const hasPortfolioLinks = Boolean(
    safeWebsiteUrl || safeLinkedinUrl || safeGithubUrl || safeAdditionalLinks.length > 0,
  );

  return (
    <div className="mx-auto max-w-[1160px] px-6 py-8 md:px-10 md:py-10">
      {/* Top Bar */}
      <div className="flex flex-col gap-4 border-b border-[var(--border-subtle)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[var(--text-secondary)]">
            PROFILE
          </p>
          <h1 className="mt-2 font-serif text-3xl text-[var(--text-primary)] md:text-4xl">
            Your Personal &amp; Professional Profile
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-full border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50 p-1">
            <button
              type="button"
              onClick={() => setViewMode('dashboard')}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                viewMode === 'dashboard'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Profile Overview
            </button>
            <button
              type="button"
              onClick={() => setViewMode('edit')}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                viewMode === 'edit'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Edit Profile & Privacy
            </button>
          </div>
          {savedUsername && visibility?.public_enabled && (
            <PillButton to={`/@${savedUsername}`} variant="secondary" size="sm">
              <ExternalLink className="h-3.5 w-3.5" />
              Public View
            </PillButton>
          )}
        </div>
      </div>

      {/* Save Feedback */}
      {!hasHost && saveError && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-600 dark:text-red-400">
          <span>{saveError}</span>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}
      {!hasHost && saveSuccess && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          <span>{saveSuccess}</span>
          <button
            type="button"
            onClick={() => setSaveSuccess(null)}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {viewMode === 'dashboard' ? (
        <div className="mt-7 space-y-6">
          {/* A. PROFILE HEADER */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6 shadow-xs md:p-8">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                <div className="relative h-24 w-24 shrink-0">
                  <div className="h-full w-full overflow-hidden rounded-full border-2 border-[var(--border-medium)] bg-[var(--bg-secondary)]">
                    {resolvedAvatarUrl ? (
                      <img
                        src={resolvedAvatarUrl}
                        alt={fullName || 'Profile photo'}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <StrandCanvas variant="dashboard-card" className="h-full w-full" />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditorOpen(true)}
                    title="Edit profile photo"
                    aria-label="Edit profile photo"
                    className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] text-[var(--text-primary)] shadow-sm transition-colors hover:bg-[var(--bg-secondary)]"
                  >
                    <Camera className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="font-serif text-2xl text-[var(--text-primary)] md:text-3xl">
                      {fullName || user?.full_name || 'Your Name'}
                    </h2>
                    {savedUsername && (
                      <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        @{savedUsername}
                      </span>
                    )}
                  </div>

                  <p className="mt-1 text-sm text-[var(--text-secondary)]">
                    {headline || 'Add a headline to highlight your background, role, or areas of focus.'}
                  </p>

                  {(resolvedCollege || resolvedDepartment) && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-[var(--text-primary)]">
                      <GraduationCap className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                      <span>
                        {[resolvedCollege, resolvedDepartment].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--text-secondary)]">
                    {location && (
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {location}
                      </span>
                    )}
                    {displayEmail && (
                      <span className="inline-flex items-center gap-1.5">
                        <Mail className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {displayEmail}
                      </span>
                    )}
                    {phone && (
                      <span className="inline-flex items-center gap-1.5">
                        <Phone className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {phone}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Completion + Quick Actions */}
              <div className="flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4 lg:w-72 shrink-0">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono uppercase tracking-wider text-[var(--text-secondary)]">
                    Profile Completion
                  </span>
                  <span className="font-mono font-semibold text-[var(--text-primary)]">
                    {completionPercent}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-secondary)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                    style={{ width: `${completionPercent}%` }}
                  />
                </div>
                <div className="mt-1 flex flex-wrap gap-2">
                  <PillButton
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setViewMode('edit')}
                    className="flex-1 justify-center"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit Profile
                  </PillButton>
                  <PillButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopyPublicUrl()}
                    disabled={!publicUrl}
                  >
                    {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedUrl ? 'Copied' : 'Copy Link'}
                  </PillButton>
                </div>
              </div>
            </div>
          </section>

          {/* B. PERSONAL INFO + C. ACADEMIC INFO */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* B. Personal Information */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <User className="h-4 w-4 text-[var(--accent)]" />
                  <h3 className="font-serif text-xl text-[var(--text-primary)]">
                    Personal Information
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setViewMode('edit')}
                  className="text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  Edit
                </button>
              </div>

              <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Email
                  </dt>
                  <dd className="mt-1 break-all font-medium text-[var(--text-primary)]">
                    {displayEmail || 'Not set'}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Phone Number
                  </dt>
                  <dd className="mt-1 font-medium text-[var(--text-primary)]">
                    {phone || 'Not set'}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 sm:col-span-2">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Location
                  </dt>
                  <dd className="mt-1 font-medium text-[var(--text-primary)]">
                    {location || 'Not set'}
                  </dd>
                </div>
              </dl>

              <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  About Me / Bio
                </p>
                {bio ? (
                  <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-[var(--text-primary)]">
                    {bio}
                  </p>
                ) : (
                  <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                    No bio added yet. Share a brief overview of your background and goals.
                  </p>
                )}
              </div>

              {hasPortfolioLinks && (
                <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Portfolio Links
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {safeWebsiteUrl && (
                      <a
                        href={safeWebsiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={safeWebsiteUrl}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-medium)] hover:bg-[var(--bg-secondary)]"
                      >
                        <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                        <span className="truncate">Website</span>
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      </a>
                    )}
                    {safeLinkedinUrl && (
                      <a
                        href={safeLinkedinUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={safeLinkedinUrl}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-medium)] hover:bg-[var(--bg-secondary)]"
                      >
                        <svg className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="currentColor"
                            d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77Z"
                          />
                        </svg>
                        <span className="truncate">LinkedIn</span>
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      </a>
                    )}
                    {safeGithubUrl && (
                      <a
                        href={safeGithubUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={safeGithubUrl}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-medium)] hover:bg-[var(--bg-secondary)]"
                      >
                        <svg className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="currentColor"
                            d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-1.05-.01-1.91-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.35 1.12 2.92.85.09-.66.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.72 0 0 .84-.27 2.75 1.05A9.3 9.3 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.76 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z"
                          />
                        </svg>
                        <span className="truncate">GitHub</span>
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      </a>
                    )}
                    {safeAdditionalLinks.map((cl, idx) => (
                      <a
                        key={`${cl.label}-${cl.url}-${idx}`}
                        href={cl.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`${cl.label} — ${cl.url}`}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-medium)] hover:bg-[var(--bg-secondary)]"
                      >
                        <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                        <span className="max-w-[220px] truncate sm:max-w-[280px]">{cl.label}</span>
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* C. Academic Information (No CGPA / SGPA) */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-[var(--accent)]" />
                  <h3 className="font-serif text-xl text-[var(--text-primary)]">
                    Academic Information
                  </h3>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewMode('edit')}
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    Edit
                  </button>
                  <Link
                    to="/workspace/education"
                    className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Education Records →
                  </Link>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 sm:col-span-2">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    College / University
                  </dt>
                  <dd className="mt-1 font-medium text-[var(--text-primary)]">
                    {resolvedCollege || 'Not specified'}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3 sm:col-span-2">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Department / Programme
                  </dt>
                  <dd className="mt-1 font-medium text-[var(--text-primary)]">
                    {resolvedDepartment || 'Not specified'}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Current Semester / Year
                  </dt>
                  <dd className="mt-1 font-medium text-[var(--text-primary)]">
                    {academicYear || 'Not specified'}
                  </dd>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3">
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Expected / Graduation Year
                  </dt>
                  <dd className="mt-1 font-medium text-[var(--text-primary)]">
                    {resolvedGradYear || 'Not specified'}
                  </dd>
                </div>
              </dl>

              {educations.length > 0 && (
                <div className="mt-4 space-y-2 border-t border-[var(--border-subtle)] pt-4">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Recorded Qualifications ({educations.length})
                  </p>
                  {educations.slice(0, 2).map((edu) => (
                    <div
                      key={edu.id}
                      className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[var(--text-primary)]">
                          {edu.degree}
                          {edu.branch ? ` · ${edu.branch}` : ''}
                        </p>
                        <p className="truncate text-[var(--text-secondary)]">{edu.institution}</p>
                      </div>
                      <span className="ml-3 shrink-0 font-mono text-[11px] text-[var(--text-secondary)]">
                        {edu.start_year} – {edu.is_current ? 'Present' : edu.end_year ?? ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* D. SKILLS & INTERESTS */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-[var(--accent)]" />
                <h3 className="font-serif text-xl text-[var(--text-primary)]">
                  Skills & Areas of Interest
                </h3>
              </div>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('edit')}
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  Edit Interests
                </button>
                <Link
                  to="/workspace/skills"
                  className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Manage Skills →
                </Link>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-3">
              {/* Technical Skills */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Technical Skills ({groupedSkills.technical.length})
                </p>
                {groupedSkills.technical.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {groupedSkills.technical.slice(0, 14).map((s) => (
                      <span
                        key={s.id}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                      >
                        {s.name}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-[var(--text-secondary)]">
                    No technical skills recorded yet.{' '}
                    <Link to="/workspace/skills" className="text-[var(--accent)] underline">
                      Add skills
                    </Link>
                  </p>
                )}
              </div>

              {/* Soft Skills */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Soft Skills ({groupedSkills.soft.length})
                </p>
                {groupedSkills.soft.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {groupedSkills.soft.slice(0, 12).map((s) => (
                      <span
                        key={s.id}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                      >
                        {s.name}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-[var(--text-secondary)]">
                    No soft skills listed yet.{' '}
                    <Link to="/workspace/skills" className="text-[var(--accent)] underline">
                      Add soft skills
                    </Link>
                  </p>
                )}
              </div>

              {/* Areas of Interest */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Areas of Interest ({interests.length})
                </p>
                {interests.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {interests.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-2.5 py-1 text-xs text-[var(--text-primary)]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-[var(--text-secondary)]">
                    No interests selected yet. Click Edit Interests to choose focus areas.
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* E. ACHIEVEMENTS & CERTIFICATIONS */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2">
                <Award className="h-4 w-4 text-[var(--accent)]" />
                <h3 className="font-serif text-xl text-[var(--text-primary)]">
                  Achievements & Certifications
                </h3>
              </div>
              <Link
                to="/workspace/certificates"
                className="text-xs font-medium text-[var(--accent)] hover:underline"
              >
                Open Credentials Vault →
              </Link>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
              <div className="space-y-2.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Certificates ({certificates.length})
                </p>
                {certificates.length > 0 ? (
                  certificates.slice(0, 4).map((cert) => (
                    <div
                      key={cert.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {cert.name}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                          {cert.issuer}
                          {cert.issue_date ? ` · ${formatShortDate(cert.issue_date)}` : ''}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] capitalize text-[var(--text-secondary)]">
                        {cert.verification_status}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed border-[var(--border-medium)] bg-[var(--bg-main)] p-5 text-xs text-[var(--text-secondary)]">
                    No certificates stored yet.{' '}
                    <Link to="/workspace/certificates" className="text-[var(--accent)] underline">
                      Add a certificate
                    </Link>
                  </div>
                )}
              </div>

              <div className="space-y-2.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                  Achievements ({achievements.length})
                </p>
                {achievements.length > 0 ? (
                  achievements.slice(0, 4).map((ach) => (
                    <div
                      key={ach.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {ach.title}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                          {[ach.organization, formatShortDate(ach.date)]
                            .filter(Boolean)
                            .join(' · ') || ach.category.replace(/_/g, ' ')}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] capitalize text-[var(--text-secondary)]">
                        {ach.visibility}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="rounded-xl border border-dashed border-[var(--border-medium)] bg-[var(--bg-main)] p-5 text-xs text-[var(--text-secondary)]">
                    No achievements logged yet.{' '}
                    <Link to="/workspace/certificates" className="text-[var(--accent)] underline">
                      Record an achievement
                    </Link>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* F. ACTIVITY & PORTFOLIO */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <h3 className="font-serif text-xl text-[var(--text-primary)]">
                  Activity & Portfolio Highlights
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <Link
                  to="/workspace/projects"
                  className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Projects ({projects.length})
                </Link>
                <Link
                  to="/workspace/experience"
                  className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Experience ({experiences.length})
                </Link>
                <Link
                  to="/workspace/documents"
                  className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Documents ({documents.length})
                </Link>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-3">
              {/* Projects */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Projects
                  </span>
                  <Link
                    to="/workspace/projects"
                    className="text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    View all
                  </Link>
                </div>
                {projects.length > 0 ? (
                  <ul className="mt-3 space-y-2.5">
                    {projects.slice(0, 3).map((proj) => (
                      <li
                        key={proj.id}
                        className="border-b border-[var(--border-subtle)] pb-2 last:border-b-0 last:pb-0"
                      >
                        <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {proj.title}
                        </p>
                        <p className="mt-0.5 line-clamp-1 text-xs text-[var(--text-secondary)]">
                          {proj.summary}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-xs text-[var(--text-secondary)]">
                    No projects added yet. Showcase your personal, academic, or professional work in Projects.
                  </p>
                )}
              </div>

              {/* Experience & Current Focus */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    <Briefcase className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Experience & Focus
                  </span>
                  <Link
                    to="/workspace/experience"
                    className="text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    View all
                  </Link>
                </div>
                {experiences.length > 0 || (profile?.current_activities?.length ?? 0) > 0 ? (
                  <div className="mt-3 space-y-2.5">
                    {experiences.slice(0, 2).map((exp) => (
                      <div
                        key={exp.id}
                        className="border-b border-[var(--border-subtle)] pb-2 last:border-b-0 last:pb-0"
                      >
                        <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                          {exp.role}
                        </p>
                        <p className="truncate text-xs text-[var(--text-secondary)]">
                          {exp.organization}
                        </p>
                      </div>
                    ))}
                    {(profile?.current_activities ?? []).slice(0, 2).map((act, idx) => (
                      <div key={`${act.key}-${idx}`} className="text-xs text-[var(--text-secondary)]">
                        <span className="font-medium capitalize text-[var(--text-primary)]">
                          {act.label || act.key.replace(/_/g, ' ')}
                        </span>
                        {act.description ? ` — ${act.description}` : ''}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-[var(--text-secondary)]">
                    No internships, roles, or current activities logged yet.
                  </p>
                )}
              </div>

              {/* Academic Documents */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Document Vault
                  </span>
                  <Link
                    to="/workspace/documents"
                    className="text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    Open Vault
                  </Link>
                </div>
                {documents.length > 0 ? (
                  <ul className="mt-3 space-y-2.5">
                    {documents.slice(0, 3).map((doc) => (
                      <li
                        key={doc.id}
                        className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2 last:border-b-0 last:pb-0"
                      >
                        <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                          {doc.title}
                        </span>
                        <span className="shrink-0 rounded bg-[var(--bg-secondary)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                          {doc.category}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-xs text-[var(--text-secondary)]">
                    No documents uploaded yet. Files in your Document Vault stay private by default.
                  </p>
                )}
              </div>
            </div>
          </section>

          <CategoryDocumentsSection
            category="identity"
            title="Identity Documents"
            description="Identity documents uploaded to your Document Vault appear here automatically and stay private."
            emptyMessage="No identity documents uploaded yet. Upload a document with category Identity to see it here and in Documents."
          />
        </div>
      ) : (
        /* EDIT PROFILE & PRIVACY VIEW */
        <form onSubmit={handleSaveProfile} className="mt-7 space-y-8">
          {/* Avatar & Public Handle */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
              <div className="flex items-center gap-4">
                <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full border border-[var(--border-medium)] bg-[var(--bg-secondary)]">
                  {resolvedAvatarUrl ? (
                    <img
                      src={resolvedAvatarUrl}
                      alt={fullName || 'Profile picture'}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <StrandCanvas variant="dashboard-card" className="h-full w-full" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                    Profile Photo
                  </p>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    Square avatar synced across your workspace and shared cards.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <PillButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setEditorOpen(true)}
                    >
                      <Camera className="h-3.5 w-3.5" />
                      {resolvedAvatarUrl ? 'Change Photo' : 'Upload Photo'}
                    </PillButton>
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
                Public Portfolio Handle
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <div className="flex min-w-0 flex-1 items-center rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3">
                  <span className="text-xs text-[var(--text-secondary)]">/@</span>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value.toLowerCase().trim())}
                    className="h-10 min-w-0 flex-1 bg-transparent pl-1 text-sm text-[var(--text-primary)] outline-none"
                    placeholder="your_username"
                  />
                </div>
                <PillButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={
                    savingUsername ||
                    username === savedUsername ||
                    usernameStatus === 'taken' ||
                    usernameStatus === 'invalid'
                  }
                  onClick={() => void handleSaveUsername()}
                >
                  {savingUsername ? 'Saving...' : 'Update Handle'}
                </PillButton>
              </div>
              {usernameStatus === 'checking' && (
                <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
                  Checking availability...
                </p>
              )}
              {usernameStatus === 'available' && (
                <p className="mt-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                  Handle @{username} is available.
                </p>
              )}
              {usernameError && (
                <p className="mt-1.5 text-xs text-red-600 dark:text-red-400">{usernameError}</p>
              )}
            </div>
          </div>

          {/* Personal & Contact Fields */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
            <h3 className="font-serif text-xl text-[var(--text-primary)]">
              Personal & Contact Information
            </h3>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Changes saved here update your Profile, Sharing preview, and vCard QR code immediately.
            </p>

            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Professional Headline
                </label>
                <input
                  type="text"
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder="e.g., Software Engineer · Educator · CS Graduate"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Contact Email
                </label>
                <input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Phone Number
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Location
                </label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="e.g., Bengaluru, India"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Date of Birth
                </label>
                <input
                  type="date"
                  value={dateOfBirth}
                  onChange={(e) => setDateOfBirth(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  About Me / Short Bio
                </label>
                <textarea
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Share your background, areas of focus, and what you are building."
                  className="mt-1.5 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] p-3 text-sm text-[var(--text-primary)]"
                />
              </div>
            </div>
          </div>

          {/* Academic Fields (Saved to user_profiles) */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
            <h3 className="font-serif text-xl text-[var(--text-primary)]">
              Academic Information
            </h3>
            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  College / University
                </label>
                <input
                  type="text"
                  value={college}
                  onChange={(e) => setCollege(e.target.value)}
                  placeholder="e.g., RV College of Engineering"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Department / Branch
                </label>
                <input
                  type="text"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  placeholder="e.g., Computer Science & Engineering"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Academic Year / Current Semester
                </label>
                <input
                  type="text"
                  value={academicYear}
                  onChange={(e) => setAcademicYear(e.target.value)}
                  placeholder="e.g., 3rd Year · Semester 6"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Expected / Graduation Year
                </label>
                <input
                  type="number"
                  min={1950}
                  max={2100}
                  value={graduationYear}
                  onChange={(e) => setGraduationYear(e.target.value)}
                  placeholder="e.g., 2027"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
            </div>
          </div>

          {/* Links */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
            <h3 className="font-serif text-xl text-[var(--text-primary)]">Portfolio Links</h3>
            <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Website
                </label>
                <input
                  type="url"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  placeholder="https://yoursite.dev"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  LinkedIn URL
                </label>
                <input
                  type="url"
                  value={linkedin}
                  onChange={(e) => setLinkedin(e.target.value)}
                  placeholder="https://linkedin.com/in/..."
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  GitHub URL
                </label>
                <input
                  type="url"
                  value={github}
                  onChange={(e) => setGithub(e.target.value)}
                  placeholder="https://github.com/..."
                  className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-sm text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="mt-5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Additional Links
                </p>
                <PillButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setCustomLinks((prev) => [...prev, { label: '', url: '' }])}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Link
                </PillButton>
              </div>
              {customLinks.length > 0 && (
                <div className="mt-2.5 space-y-2">
                  {customLinks.map((item, idx) => (
                    <div key={idx} className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={item.label}
                        onChange={(e) =>
                          setCustomLinks((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, label: e.target.value } : l)),
                          )
                        }
                        placeholder="Label (e.g., LeetCode)"
                        className="h-9 w-40 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)]"
                      />
                      <input
                        type="url"
                        value={item.url}
                        onChange={(e) =>
                          setCustomLinks((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, url: e.target.value } : l)),
                          )
                        }
                        placeholder="https://..."
                        className="h-9 min-w-[200px] flex-1 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setCustomLinks((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="rounded-lg p-2 text-red-600 hover:bg-red-500/10"
                        title="Remove link"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Interests & Current Activities */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6 space-y-6">
            <div>
              <h3 className="font-serif text-xl text-[var(--text-primary)]">Areas of Interest</h3>
              <div className="mt-3">
                <InterestsSelector
                  selected={interests}
                  onChange={setInterests}
                  helperText="Search across disciplines, pick by category, or add your own custom tags."
                />
              </div>
            </div>

            <div className="border-t border-[var(--border-subtle)] pt-5">
              <h3 className="font-serif text-xl text-[var(--text-primary)]">Current Activities</h3>
              <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {ACTIVITY_OPTIONS.map((opt) => {
                  const checked = selectedActivities.includes(opt.key);
                  return (
                    <div
                      key={opt.key}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] p-3"
                    >
                      <label className="flex items-center gap-2.5 text-sm font-medium text-[var(--text-primary)]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleActivity(opt.key)}
                        />
                        <span>{opt.label}</span>
                      </label>
                      {checked && (
                        <div className="mt-2 space-y-2">
                          {opt.key === 'other' && (
                            <input
                              type="text"
                              value={otherActivityLabel}
                              onChange={(e) => setOtherActivityLabel(e.target.value)}
                              placeholder="Activity label"
                              className="h-8 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--surface-elevated)] px-2.5 text-xs text-[var(--text-primary)]"
                            />
                          )}
                          <input
                            type="text"
                            value={activityDescriptions[opt.key] ?? ''}
                            onChange={(e) =>
                              setActivityDescriptions((prev) => ({
                                ...prev,
                                [opt.key]: e.target.value,
                              }))
                            }
                            placeholder={opt.placeholder}
                            className="h-8 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--surface-elevated)] px-2.5 text-xs text-[var(--text-primary)]"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Visibility Controls (No CGPA) */}
          {visibility && (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
                <div className="flex items-center gap-2.5">
                  {visibility.public_enabled ? (
                    <Globe className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Lock className="h-4 w-4 text-[var(--text-secondary)]" />
                  )}
                  <div>
                    <h3 className="font-serif text-xl text-[var(--text-primary)]">
                      Public Portfolio Visibility
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Choose which sections and contact fields appear on your public page.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-primary)]">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={visibility.public_enabled}
                      onChange={(e) =>
                        setVisibility((prev) =>
                          prev ? { ...prev, public_enabled: e.target.checked } : prev,
                        )
                      }
                    />
                    Enable Public Portfolio
                  </label>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
                {PUBLIC_SECTION_CONTROLS.map(([key, label]) => (
                  <label
                    key={key}
                    className={`flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs text-[var(--text-primary)] ${
                      !visibility.public_enabled ? 'opacity-60' : ''
                    }`}
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      disabled={!visibility.public_enabled}
                      checked={Boolean(visibility.public_sections[key])}
                      onChange={(e) =>
                        setVisibility((prev) =>
                          prev
                            ? {
                                ...prev,
                                public_sections: {
                                  ...prev.public_sections,
                                  [key]: e.target.checked,
                                },
                              }
                            : prev,
                        )
                      }
                    />
                  </label>
                ))}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    ['show_email', 'Show Email Publicly'],
                    ['show_phone', 'Show Phone Publicly'],
                    ['show_location', 'Show Location Publicly'],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className={`flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs text-[var(--text-primary)] ${
                      !visibility.public_enabled ? 'opacity-60' : ''
                    }`}
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      disabled={!visibility.public_enabled}
                      checked={visibility.public_contact[key]}
                      onChange={(e) =>
                        setVisibility((prev) =>
                          prev
                            ? {
                                ...prev,
                                public_contact: {
                                  ...prev.public_contact,
                                  [key]: e.target.checked,
                                },
                              }
                            : prev,
                        )
                      }
                    />
                  </label>
                ))}
              </div>

              <div className="mt-4 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                Document Vault files remain private unless explicitly shared via private share links.
              </div>
            </div>
          )}

          {/* Save Footer */}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <PillButton
              type="button"
              variant="ghost"
              onClick={() => setViewMode('dashboard')}
              disabled={saving}
            >
              Cancel
            </PillButton>
            <PillButton type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving Profile...' : 'Save Profile Changes'}
            </PillButton>
          </div>
        </form>
      )}

      <ProfilePictureEditorModal
        open={editorOpen}
        currentAvatarUrl={resolvedAvatarUrl}
        onClose={() => setEditorOpen(false)}
        onSaved={handleAvatarSaved}
        onRemoved={handleAvatarRemoved}
      />
    </div>
  );
};
