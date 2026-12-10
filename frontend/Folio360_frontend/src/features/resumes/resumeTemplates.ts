import type {
  Achievement,
  Certificate,
  Document,
  Education,
  Experience,
  Profile,
  Project,
  Resume,
  ResumeContentPayload,
  ResumeEntryItem,
  ResumeSection,
  ResumeSectionType,
  ResumeSkillEntry,
  ResumeTemplate,
  UUID,
} from '@/types/api';
import type { SkillRecord } from '@/services/api/skills.service';

export type ResumeTemplateKey =
  | 'ats_standard'
  | 'modern_split'
  | 'professional_classic'
  | 'tech_engineering'
  | 'student_fresher'
  | 'executive_profile';

export const BUILTIN_RESUME_TEMPLATES: ResumeTemplate[] = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    key: 'ats_standard',
    name: 'ATS Standard',
    description: 'Clean, single-column ATS-friendly design.',
    preview_image_url: '/templates/ats-standard.png',
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    key: 'modern_split',
    name: 'Modern Split',
    description: 'Two-column layout with skills sidebar.',
    preview_image_url: '/templates/modern-split.png',
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    key: 'professional_classic',
    name: 'Professional Classic',
    description: 'Elegant and timeless editorial design.',
    preview_image_url: '/templates/professional-classic.png',
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    key: 'tech_engineering',
    name: 'Tech & Engineering',
    description: 'Designed for developers and tech roles.',
    preview_image_url: '/templates/tech-engineering.png',
  },
  {
    id: '11111111-1111-4111-8111-111111111105',
    key: 'student_fresher',
    name: 'Student & Fresher',
    description: 'Simple and effective for students and freshers.',
    preview_image_url: '/templates/student-fresher.png',
  },
  {
    id: '11111111-1111-4111-8111-111111111106',
    key: 'executive_profile',
    name: 'Executive Profile',
    description: 'Leadership-first layout for senior candidates.',
    preview_image_url: '/templates/executive-profile.png',
  },
];

export interface ResumePortfolioData {
  profile: Profile | null;
  education: Education[];
  projects: Project[];
  skills: SkillRecord[];
  experience: Experience[];
  certificates: Certificate[];
  achievements: Achievement[];
  documents?: Document[];
}

export const SECTION_LABELS: Record<ResumeSectionType, string> = {
  summary: 'Professional Summary',
  education: 'Education',
  academics: 'Academic Highlights',
  skills: 'Technical Skills',
  projects: 'Projects',
  experience: 'Experience',
  certificates: 'Certifications',
  achievements: 'Achievements & Leadership',
  leadership: 'Leadership & Volunteering',
  publications: 'Publications',
};

export function makeUuid(): UUID {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-' + Math.random().toString(16).slice(2, 14).padEnd(12, '0');
}

export function createEmptyContent(): ResumeContentPayload {
  return {
    education: [],
    skills: [],
    projects: [],
    experience: [],
    certificates: [],
    achievements: [],
    leadership: [],
    publications: [],
  };
}

export function resolveTemplateKey(
  templateId: UUID,
  templates: ResumeTemplate[],
): ResumeTemplateKey {
  const match =
    templates.find((t) => t.id === templateId) ??
    BUILTIN_RESUME_TEMPLATES.find((t) => t.id === templateId);
  const key = match?.key;
  if (
    key === 'ats_standard' ||
    key === 'modern_split' ||
    key === 'professional_classic' ||
    key === 'tech_engineering' ||
    key === 'student_fresher' ||
    key === 'executive_profile'
  ) {
    return key;
  }
  return 'ats_standard';
}

export function buildDefaultSections(): ResumeSection[] {
  return [
    { type: 'summary', enabled: true, order: 0, item_ids: [] },
    { type: 'education', enabled: true, order: 1, item_ids: [] },
    { type: 'skills', enabled: true, order: 2, item_ids: [] },
    { type: 'projects', enabled: true, order: 3, item_ids: [] },
    { type: 'experience', enabled: true, order: 4, item_ids: [] },
    { type: 'certificates', enabled: true, order: 5, item_ids: [] },
    { type: 'achievements', enabled: true, order: 6, item_ids: [] },
    { type: 'leadership', enabled: false, order: 7, item_ids: [] },
    { type: 'publications', enabled: false, order: 8, item_ids: [] },
  ];
}

export function mapEducationToEntry(edu: Education): ResumeEntryItem {
  return {
    id: makeUuid(),
    source_id: edu.id,
    title: [edu.degree, edu.branch].filter(Boolean).join(' — '),
    subtitle: edu.institution,
    location: [edu.state, edu.country].filter(Boolean).join(', ') || null,
    start_date: edu.start_year ? String(edu.start_year) : null,
    end_date: edu.is_current ? 'Present' : edu.end_year ? String(edu.end_year) : null,
    is_current: edu.is_current,
    grade_or_score: edu.result_value
      ? `${edu.result_type === 'cgpa' ? 'CGPA: ' : ''}${edu.result_value}`
      : null,
    tags: [],
    description: edu.description ?? null,
    bullets: edu.achievements ?? [],
  };
}

export function mapProjectToEntry(proj: Project): ResumeEntryItem {
  return {
    id: makeUuid(),
    source_id: proj.id,
    title: proj.title,
    subtitle: proj.category || null,
    start_date: proj.start_date ? proj.start_date.slice(0, 7) : null,
    end_date: proj.end_date ? proj.end_date.slice(0, 7) : null,
    url: proj.github_url || proj.live_url || null,
    secondary_url: proj.live_url || null,
    tags: proj.technologies ?? [],
    description: proj.summary,
    bullets: proj.description
      ? proj.description
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 5)
      : [],
  };
}

export function mapExperienceToEntry(exp: Experience): ResumeEntryItem {
  return {
    id: makeUuid(),
    source_id: exp.id,
    title: exp.role,
    subtitle: exp.organization,
    location: exp.location ?? (exp.is_remote ? 'Remote' : null),
    start_date: exp.start_date ? exp.start_date.slice(0, 7) : null,
    end_date: exp.is_current ? 'Present' : exp.end_date ? exp.end_date.slice(0, 7) : null,
    is_current: exp.is_current,
    url: exp.organization_url ?? null,
    tags: (exp.skills ?? []).map((s) => (typeof s === 'string' ? s : s.name)),
    description: exp.description ?? null,
    bullets: exp.highlights ?? [],
  };
}

export function mapCertificateToEntry(cert: Certificate): ResumeEntryItem {
  return {
    id: makeUuid(),
    source_id: cert.id,
    title: cert.name,
    subtitle: cert.issuer,
    start_date: cert.issue_date ? cert.issue_date.slice(0, 7) : null,
    url: cert.verification_url ?? null,
    tags: [],
    description: cert.credential_id ? `Credential ID: ${cert.credential_id}` : null,
    bullets: [],
  };
}

export function mapAchievementToEntry(ach: Achievement): ResumeEntryItem {
  return {
    id: makeUuid(),
    source_id: ach.id,
    title: ach.title,
    subtitle: ach.organization ?? ach.category ?? null,
    start_date: ach.date ? ach.date.slice(0, 7) : null,
    tags: [],
    description: ach.description ?? null,
    bullets: [],
  };
}

export function mapSkillToEntry(skill: SkillRecord): ResumeSkillEntry {
  return {
    id: makeUuid(),
    source_id: skill.id,
    name: skill.name,
    category: skill.category || 'technical',
  };
}

export function buildContentFromPortfolio(data: ResumePortfolioData): ResumeContentPayload {
  return {
    education: data.education.map(mapEducationToEntry),
    skills: data.skills.map(mapSkillToEntry),
    projects: data.projects.map(mapProjectToEntry),
    experience: data.experience.map(mapExperienceToEntry),
    certificates: data.certificates.map(mapCertificateToEntry),
    achievements: data.achievements.map(mapAchievementToEntry),
    leadership: [],
    publications: [],
  };
}

export function normalizeResumeRecord(
  raw: Resume,
  fallbackProfile: Profile | null,
): Resume {
  const content = raw.content ?? createEmptyContent();
  const normalizedPersonal = {
    show_email: raw.personal?.show_email ?? true,
    show_phone: raw.personal?.show_phone ?? true,
    show_location: raw.personal?.show_location ?? true,
    show_links: raw.personal?.show_links ?? ['linkedin', 'github', 'website'],
    full_name: raw.personal?.full_name ?? fallbackProfile?.full_name ?? '',
    headline: raw.personal?.headline ?? fallbackProfile?.headline ?? '',
    email: raw.personal?.email ?? fallbackProfile?.contact_email ?? '',
    phone: raw.personal?.phone ?? fallbackProfile?.phone ?? '',
    location: raw.personal?.location ?? fallbackProfile?.location ?? '',
    linkedin: raw.personal?.linkedin ?? fallbackProfile?.links?.linkedin ?? '',
    github: raw.personal?.github ?? fallbackProfile?.links?.github ?? '',
    website: raw.personal?.website ?? fallbackProfile?.website ?? '',
  };

  const existingTypes = new Set((raw.sections ?? []).map((s) => s.type));
  const mergedSections = [...(raw.sections ?? [])];
  for (const def of buildDefaultSections()) {
    if (!existingTypes.has(def.type)) {
      mergedSections.push({ ...def, order: mergedSections.length });
    }
  }

  return {
    ...raw,
    status: raw.status ?? 'draft',
    personal: normalizedPersonal,
    sections: mergedSections.sort((a, b) => a.order - b.order),
    custom_sections: raw.custom_sections ?? [],
    content: {
      education: content.education ?? [],
      skills: content.skills ?? [],
      projects: content.projects ?? [],
      experience: content.experience ?? [],
      certificates: content.certificates ?? [],
      achievements: content.achievements ?? [],
      leadership: content.leadership ?? [],
      publications: content.publications ?? [],
    },
  };
}
