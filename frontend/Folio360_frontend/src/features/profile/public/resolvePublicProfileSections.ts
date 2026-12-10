import { sortEducationTimeline } from '@/features/education/educationHelpers';
import { ACTIVITY_OPTIONS } from '@/features/profile/profileHelpers';
import type { PublicProfile } from '@/types/api';
import { toSafeExternalUrl } from '@/utils/urlSecurity';

export type PublicSectionId =
  | 'about'
  | 'current_focus'
  | 'experience'
  | 'projects'
  | 'skills'
  | 'education'
  | 'publications'
  | 'credentials'
  | 'contact';

export interface ResolvedCurrentActivity {
  key: string;
  label: string;
  description: string | null;
}

export interface PublicNavSection {
  id: PublicSectionId;
  indexLabel: string;
  label: string;
  count?: number;
}

export interface SafeExternalLink {
  label: string;
  url: string;
  kind: 'linkedin' | 'github' | 'website' | 'other';
}

export interface SkillGroup {
  key: string;
  label: string;
  items: NonNullable<PublicProfile['sections']['skills']>;
}

export interface ResolvedPublicProfile {
  headline: string | null;
  bio: string | null;
  academicLine: string | null;
  academicMeta: string[];
  location: string | null;
  contactEmail: string | null;
  phone: string | null;
  safeLinks: {
    linkedin: string | null;
    github: string | null;
    website: string | null;
    other: { label: string; url: string }[];
    all: SafeExternalLink[];
  };
  currentActivities: ResolvedCurrentActivity[];
  experience: NonNullable<PublicProfile['sections']['experience']>;
  projects: NonNullable<PublicProfile['sections']['projects']>;
  skillGroups: SkillGroup[];
  totalSkills: number;
  education: NonNullable<PublicProfile['sections']['education']>;
  academicsCgpa: number | null;
  publications: NonNullable<PublicProfile['sections']['achievements']>;
  certificates: NonNullable<PublicProfile['sections']['certificates']>;
  achievements: NonNullable<PublicProfile['sections']['achievements']>;
  credentialsTitle: string;
  certificateDocs: NonNullable<PublicProfile['sections']['documents']>;
  educationDocs: NonNullable<PublicProfile['sections']['documents']>;
  experienceDocs: NonNullable<PublicProfile['sections']['documents']>;
  hasContactSection: boolean;
  navSections: PublicNavSection[];
  sectionIndexMap: Partial<Record<PublicSectionId, string>>;
}

function cleanText(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeSkillGroupKey(rawCategory: string): { key: string; label: string; order: number } {
  const normalized = rawCategory.trim().toLowerCase();
  if (normalized === 'technical' || normalized === 'domain' || normalized === 'core') {
    return { key: 'technical', label: 'Domain & Technical Expertise', order: 0 };
  }
  if (normalized === 'tool' || normalized === 'tools' || normalized === 'software') {
    return { key: 'tool', label: 'Tools, Software & Equipment', order: 1 };
  }
  if (normalized === 'soft' || normalized === 'communication' || normalized === 'workplace') {
    return { key: 'soft', label: 'Workplace & Soft Skills', order: 2 };
  }
  const readable = rawCategory
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
  return { key: normalized || 'other', label: readable || 'Additional Skills', order: 3 };
}

export function resolvePublicProfileSections(profile: PublicProfile): ResolvedPublicProfile {
  const headline = cleanText(profile.headline);
  const bio = cleanText(profile.bio);
  const location = cleanText(profile.location);
  const contactEmail = cleanText(profile.contact_email);
  const phone = cleanText(profile.phone);

  const academicLineParts = [cleanText(profile.college), cleanText(profile.department)].filter(
    (part): part is string => Boolean(part),
  );
  const academicLine = academicLineParts.length > 0 ? academicLineParts.join(' · ') : null;
  const academicMeta: string[] = [];
  const academicYear = cleanText(profile.academic_year);
  if (academicYear) academicMeta.push(academicYear);
  if (typeof profile.graduation_year === 'number' && Number.isFinite(profile.graduation_year)) {
    academicMeta.push(`Class of ${profile.graduation_year}`);
  }

  const linkedin = toSafeExternalUrl(profile.links?.linkedin);
  const github = toSafeExternalUrl(profile.links?.github);
  const website = toSafeExternalUrl(profile.links?.website);
  const otherLinks = (profile.links?.other ?? [])
    .map((item) => {
      const safeUrl = toSafeExternalUrl(item.url);
      const label = cleanText(item.label);
      if (!safeUrl || !label) return null;
      return { label, url: safeUrl };
    })
    .filter((item): item is { label: string; url: string } => item !== null);

  const allLinks: SafeExternalLink[] = [];
  if (linkedin) allLinks.push({ label: 'LinkedIn', url: linkedin, kind: 'linkedin' });
  if (github) allLinks.push({ label: 'GitHub', url: github, kind: 'github' });
  if (website) allLinks.push({ label: 'Website', url: website, kind: 'website' });
  for (const item of otherLinks) {
    allLinks.push({ label: item.label, url: item.url, kind: 'other' });
  }

  const currentActivities: ResolvedCurrentActivity[] = (profile.current_activities ?? [])
    .map((item): ResolvedCurrentActivity | null => {
      if (!item || !item.key) return null;
      const option = ACTIVITY_OPTIONS.find((opt) => opt.key === item.key);
      const label =
        item.key === 'other'
          ? (cleanText(item.label) ?? option?.label ?? 'Other')
          : (option?.label ??
            item.key
              .replace(/[_-]+/g, ' ')
              .replace(/\b\w/g, (ch) => ch.toUpperCase()));
      return {
        key: String(item.key),
        label,
        description: cleanText(item.description),
      };
    })
    .filter((item): item is ResolvedCurrentActivity => item !== null);

  const experience = [...(profile.sections?.experience ?? [])];

  const projects = [...(profile.sections?.projects ?? [])].sort((a, b) => {
    if (Boolean(a.featured) !== Boolean(b.featured)) {
      return a.featured ? -1 : 1;
    }
    return 0;
  });

  const rawSkills = (profile.sections?.skills ?? []).filter((sk) => Boolean(cleanText(sk.name)));
  const groupMap = new Map<string, { label: string; order: number; items: typeof rawSkills }>();
  for (const skill of rawSkills) {
    const meta = normalizeSkillGroupKey(skill.category || 'technical');
    const existing = groupMap.get(meta.key);
    if (existing) {
      existing.items.push(skill);
    } else {
      groupMap.set(meta.key, { label: meta.label, order: meta.order, items: [skill] });
    }
  }
  const skillGroups: SkillGroup[] = Array.from(groupMap.entries())
    .sort((a, b) => a[1].order - b[1].order || a[1].label.localeCompare(b[1].label))
    .map(([key, value]) => ({
      key,
      label: value.label,
      items: value.items,
    }));

  // Education sorted chronologically; documents are intentionally never exposed on public profiles.
  const education = sortEducationTimeline(profile.sections?.education ?? []);
  const academicsCgpa =
    typeof profile.sections?.academics?.cgpa === 'number' &&
    Number.isFinite(profile.sections.academics.cgpa)
      ? profile.sections.academics.cgpa
      : null;

  const certificates = [...(profile.sections?.certificates ?? [])];
  const allAchievements = [...(profile.sections?.achievements ?? [])];
  const publications = allAchievements.filter((ach) => ach.category === 'publication');
  const achievements = allAchievements.filter((ach) => ach.category !== 'publication');
  const allPublicDocuments = [...(profile.sections?.documents ?? [])];

  const attachedCertDocIds = new Set(
    certificates.map((cert) => cert.document?.id).filter((id): id is string => Boolean(id)),
  );
  const certificateDocs = allPublicDocuments.filter(
    (doc) => !attachedCertDocIds.has(doc.id) && doc.upload_destination === 'certificates',
  );
  const educationDocs = allPublicDocuments.filter(
    (doc) => doc.upload_destination === 'education',
  );
  const experienceDocs = allPublicDocuments.filter(
    (doc) => doc.upload_destination === 'experience',
  );

  const hasCertsOrCertDocs = certificates.length > 0 || certificateDocs.length > 0;
  const credentialsTitle =
    hasCertsOrCertDocs && achievements.length > 0
      ? 'Credentials & Distinctions'
      : hasCertsOrCertDocs
        ? 'Certificates'
        : 'Achievements & Distinctions';

  const hasContactSection = Boolean(contactEmail || phone || location || allLinks.length > 0);

  const rawNavSections: { id: PublicSectionId; label: string; count?: number }[] = [];
  if (bio) rawNavSections.push({ id: 'about', label: 'About' });
  if (currentActivities.length > 0) {
    rawNavSections.push({
      id: 'current_focus',
      label: 'Current Focus',
      count: currentActivities.length,
    });
  }
  if (experience.length > 0 || experienceDocs.length > 0) {
    rawNavSections.push({
      id: 'experience',
      label: 'Experience',
      count: experience.length + experienceDocs.length,
    });
  }
  if (projects.length > 0) {
    rawNavSections.push({ id: 'projects', label: 'Projects', count: projects.length });
  }
  if (rawSkills.length > 0) {
    rawNavSections.push({ id: 'skills', label: 'Skills', count: rawSkills.length });
  }
  if (education.length > 0 || educationDocs.length > 0) {
    rawNavSections.push({
      id: 'education',
      label: 'Education',
      count: education.length + educationDocs.length,
    });
  }
  if (publications.length > 0) {
    rawNavSections.push({ id: 'publications', label: 'Publications', count: publications.length });
  }
  if (hasCertsOrCertDocs || achievements.length > 0) {
    rawNavSections.push({
      id: 'credentials',
      label: hasCertsOrCertDocs ? 'Credentials' : 'Distinctions',
      count: certificates.length + certificateDocs.length + achievements.length,
    });
  }
  if (hasContactSection) {
    rawNavSections.push({ id: 'contact', label: 'Contact' });
  }

  const sectionIndexMap: Partial<Record<PublicSectionId, string>> = {};
  const navSections: PublicNavSection[] = rawNavSections.map((item, idx) => {
    const indexLabel = String(idx + 1).padStart(2, '0');
    sectionIndexMap[item.id] = indexLabel;
    return { ...item, indexLabel };
  });

  return {
    headline,
    bio,
    academicLine,
    academicMeta,
    location,
    contactEmail,
    phone,
    safeLinks: {
      linkedin,
      github,
      website,
      other: otherLinks,
      all: allLinks,
    },
    currentActivities,
    experience,
    projects,
    skillGroups,
    totalSkills: rawSkills.length,
    education,
    academicsCgpa,
    publications,
    certificates,
    achievements,
    credentialsTitle,
    certificateDocs,
    educationDocs,
    experienceDocs,
    hasContactSection,
    navSections,
    sectionIndexMap,
  };
}
