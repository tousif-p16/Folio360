import type { Resume, ResumeEntryItem } from '@/types/api';

export type QualityCheckStatus = 'pass' | 'warning' | 'missing' | 'not_evaluated';

export type QualityTier = 'Excellent' | 'Good' | 'Needs Polish' | 'Insufficient Content';

export interface QualityCheckItem {
  id: string;
  category: 'contact' | 'sections' | 'formatting' | 'readability' | 'verbs' | 'keywords';
  status: QualityCheckStatus;
  title: string;
  detail: string;
  points?: number;
  maxPoints?: number;
}

export interface ResumeQualityReport {
  score: number;
  tier: QualityTier;
  hasSufficientContent: boolean;
  insufficientContentReason?: string;
  checks: QualityCheckItem[];
  recommendations: string[];
  disclaimer: string;
}

const WEAK_VERBS = [
  'worked on',
  'helped with',
  'responsible for',
  'assisted with',
  'assisted in',
  'did',
  'made',
];

const COMMON_TYPOS: Record<string, string> = {
  teh: 'the',
  recieve: 'receive',
  seperate: 'separate',
  occured: 'occurred',
  managment: 'management',
  experiance: 'experience',
  acheivement: 'achievement',
  langauge: 'language',
  databse: 'database',
  developement: 'development',
};

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const PLACEHOLDER_TITLES = new Set([
  'degree / program',
  'project title',
  'role title',
  'certificate name',
  'achievement title',
  'leadership role',
  'publication title',
  'new entry',
  'entry title',
]);

const PLACEHOLDER_SUBTITLES = new Set([
  'institution name',
  'role or category',
  'role or tech stack',
  'company name',
  'issuing organization',
  'organization / event',
  'club / organization',
  'organization / club',
  'journal / conference',
]);

const PLACEHOLDER_BULLETS = new Set([
  'key contribution or outcome',
  'new bullet point',
  'add bullet point',
]);

const PLACEHOLDER_NAMES = new Set(['your name', 'full name', 'student name']);

const PLACEHOLDER_SKILLS = new Set(['skill name', 'new skill']);

function normalizeText(raw?: string | null): string {
  return (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function getRealTitle(entry: ResumeEntryItem): string {
  const trimmed = (entry.title ?? '').trim();
  if (!trimmed || PLACEHOLDER_TITLES.has(normalizeText(trimmed))) return '';
  return trimmed;
}

function getRealSubtitle(entry: ResumeEntryItem): string {
  const trimmed = (entry.subtitle ?? '').trim();
  if (!trimmed || PLACEHOLDER_SUBTITLES.has(normalizeText(trimmed))) return '';
  return trimmed;
}

function getRealDescription(entry: ResumeEntryItem): string {
  const trimmed = (entry.description ?? '').trim();
  if (!trimmed || PLACEHOLDER_BULLETS.has(normalizeText(trimmed))) return '';
  return trimmed;
}

function getRealBullets(entry: ResumeEntryItem): string[] {
  return (entry.bullets ?? [])
    .map((b) => b.trim())
    .filter((b) => b.length > 0 && !PLACEHOLDER_BULLETS.has(normalizeText(b)));
}

function isPopulatedEntry(entry: ResumeEntryItem): boolean {
  return Boolean(
    getRealTitle(entry) ||
      getRealSubtitle(entry) ||
      getRealDescription(entry) ||
      getRealBullets(entry).length > 0,
  );
}

function isPlaceholderOnlyEntry(entry: ResumeEntryItem): boolean {
  const hasAnyRawText = Boolean(
    entry.title?.trim() ||
      entry.subtitle?.trim() ||
      entry.description?.trim() ||
      (entry.bullets ?? []).some((b) => b.trim().length > 0),
  );
  return hasAnyRawText && !isPopulatedEntry(entry);
}

interface ParsedDate {
  valid: boolean;
  isPresent?: boolean;
  sortKey?: number; // YYYYMM
}

function parseResumeDate(raw?: string | null): ParsedDate {
  const value = (raw ?? '').trim();
  if (!value) return { valid: false };

  const lower = value.toLowerCase();
  if (lower === 'present' || lower === 'current' || lower === 'ongoing' || lower === 'now') {
    return { valid: true, isPresent: true, sortKey: 999912 };
  }

  // Strip optional "Expected " prefix
  const normalized = lower.replace(/^expected\s+/, '');

  // YYYY
  const yearOnly = /^(\d{4})$/.exec(normalized);
  if (yearOnly) {
    const year = Number(yearOnly[1]);
    if (year >= 1950 && year <= 2100) {
      return { valid: true, sortKey: year * 100 + 1 };
    }
    return { valid: false };
  }

  // YYYY-MM or YYYY/MM or YYYY-MM-DD
  const iso = /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?$/.exec(normalized);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = iso[3] ? Number(iso[3]) : 1;
    if (year >= 1950 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { valid: true, sortKey: year * 100 + month };
    }
    return { valid: false };
  }

  // "Mon YYYY" or "Month YYYY"
  const monthYear = /^([a-z]+)\.?\s+(\d{4})$/.exec(normalized);
  if (monthYear) {
    const month = MONTH_INDEX[monthYear[1]];
    const year = Number(monthYear[2]);
    if (month && year >= 1950 && year <= 2100) {
      return { valid: true, sortKey: year * 100 + month };
    }
    return { valid: false };
  }

  return { valid: false };
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deterministic, content-sensitive internal resume quality evaluator (0–100).
 *
 * Weight breakdown (100 pts total):
 * - Part A: Identity & Section Completeness (65 pts)
 *   1. Contact & Identity          : 15 pts (name 4, email 4, link 4, phone/location 3)
 *   2. Professional Summary        : 10 pts
 *   3. Education                   : 10 pts
 *   4. Skills                      : 10 pts
 *   5. Experience & Projects       : 15 pts
 *   6. Supporting Sections         :  5 pts (certifications, achievements, leadership, publications, custom)
 * - Part B: Content Quality & Formatting (35 pts — only evaluated when content exists; never vacuously passed)
 *   7. Timeline Dates & Consistency: 10 pts
 *   8. Bullet Readability & Depth  : 15 pts
 *   9. Action Verbs & Spelling     : 10 pts
 */
export function evaluateResumeQuality(
  resume: Resume,
  jobDescription?: string,
): ResumeQualityReport {
  const checks: QualityCheckItem[] = [];
  const recommendations: string[] = [];
  let score = 0;

  // 1. Contact & Identity (15 pts)
  const p = resume.personal;
  const cleanedName = (p.full_name ?? '').trim();
  const hasName = Boolean(cleanedName && !PLACEHOLDER_NAMES.has(normalizeText(cleanedName)));
  const hasEmail = Boolean(p.email?.trim() && p.email.includes('@'));
  const hasLink = Boolean(p.linkedin?.trim() || p.github?.trim() || p.website?.trim());
  const hasLocationOrPhone = Boolean(p.location?.trim() || p.phone?.trim());

  const contactPoints =
    (hasName ? 4 : 0) +
    (hasEmail ? 4 : 0) +
    (hasLink ? 4 : 0) +
    (hasLocationOrPhone ? 3 : 0);
  score += contactPoints;

  if (contactPoints === 0) {
    checks.push({
      id: 'contact',
      category: 'contact',
      status: 'missing',
      title: 'Contact details missing',
      detail: 'Add your full name, email, and at least one professional link.',
      points: 0,
      maxPoints: 15,
    });
    recommendations.push('Add your full name, email, and a professional link to the header.');
  } else if (hasName && hasEmail && hasLink) {
    checks.push({
      id: 'contact',
      category: 'contact',
      status: 'pass',
      title: 'Contact details complete',
      detail: hasLocationOrPhone
        ? 'Name, email, professional link, and location/phone are present.'
        : 'Name, email, and professional link are present (location or phone optional).',
      points: contactPoints,
      maxPoints: 15,
    });
    if (!hasLocationOrPhone) {
      recommendations.push('Consider adding your location or phone number to your contact header.');
    }
  } else {
    const missing = [
      !hasName && 'full name',
      !hasEmail && 'email',
      !hasLink && 'LinkedIn/GitHub/website link',
    ].filter(Boolean);
    checks.push({
      id: 'contact',
      category: 'contact',
      status: 'warning',
      title: 'Incomplete contact header',
      detail: `Missing: ${missing.join(', ')}.`,
      points: contactPoints,
      maxPoints: 15,
    });
    recommendations.push(`Add ${missing.join(' and ')} to your Personal Information header.`);
  }

  // Gather populated section data (strictly excluding template placeholders)
  const content = resume.content;
  const summaryText = (resume.summary ?? '').trim();
  const rawAllEntries: ResumeEntryItem[] = [
    ...(content?.education ?? []),
    ...(content?.projects ?? []),
    ...(content?.experience ?? []),
    ...(content?.certificates ?? []),
    ...(content?.achievements ?? []),
    ...(content?.leadership ?? []),
    ...(content?.publications ?? []),
  ];
  const placeholderEntryCount = rawAllEntries.filter(isPlaceholderOnlyEntry).length;

  const populatedEducation = (content?.education ?? []).filter(isPopulatedEntry);
  const populatedSkills = (content?.skills ?? []).filter((s) => {
    const cleaned = (s.name ?? '').trim();
    return Boolean(cleaned && !PLACEHOLDER_SKILLS.has(normalizeText(cleaned)));
  });
  const populatedProjects = (content?.projects ?? []).filter(isPopulatedEntry);
  const populatedExperience = (content?.experience ?? []).filter(isPopulatedEntry);
  const populatedSupporting = [
    ...(content?.certificates ?? []),
    ...(content?.achievements ?? []),
    ...(content?.leadership ?? []),
    ...(content?.publications ?? []),
  ].filter(isPopulatedEntry);

  const hasAnyCoreSection = Boolean(
    summaryText.length > 0 ||
      populatedEducation.length > 0 ||
      populatedSkills.length > 0 ||
      populatedProjects.length > 0 ||
      populatedExperience.length > 0 ||
      populatedSupporting.length > 0,
  );

  // 2. Professional Summary (10 pts)
  let summaryPoints = 0;
  let summaryStatus: QualityCheckStatus = 'missing';
  if (!summaryText) {
    summaryPoints = 0;
    summaryStatus = 'missing';
  } else if (summaryText.length < 40) {
    summaryPoints = 4;
    summaryStatus = 'warning';
  } else if (summaryText.length > 500) {
    summaryPoints = 7;
    summaryStatus = 'warning';
  } else {
    summaryPoints = 10;
    summaryStatus = 'pass';
  }
  score += summaryPoints;

  // 3. Education (10 pts)
  let educationPoints = 0;
  if (populatedEducation.length > 0) {
    const hasDetailedEdu = populatedEducation.some(
      (e) => Boolean(getRealTitle(e)) && Boolean(getRealSubtitle(e)),
    );
    educationPoints = hasDetailedEdu ? 10 : 6;
  }
  score += educationPoints;

  // 4. Skills (10 pts)
  let skillsPoints = 0;
  if (populatedSkills.length >= 5) {
    skillsPoints = 10;
  } else if (populatedSkills.length >= 3) {
    skillsPoints = 8;
  } else if (populatedSkills.length >= 1) {
    skillsPoints = 4;
  }
  score += skillsPoints;

  // 5. Experience & Projects (15 pts)
  const expAndProjCount = populatedExperience.length + populatedProjects.length;
  let expProjPoints = 0;
  if (expAndProjCount >= 3 || (populatedExperience.length >= 1 && populatedProjects.length >= 1)) {
    expProjPoints = 15;
  } else if (expAndProjCount === 2) {
    expProjPoints = 11;
  } else if (expAndProjCount === 1) {
    expProjPoints = 7;
  }
  score += expProjPoints;

  // 6. Supporting Sections (5 pts)
  const supportingPoints = populatedSupporting.length > 0 ? 5 : 0;
  score += supportingPoints;

  const coreSectionPoints =
    summaryPoints + educationPoints + skillsPoints + expProjPoints + supportingPoints;

  const coreGaps = [
    summaryStatus !== 'pass' &&
      (summaryText.length > 500
        ? 'a more concise Summary (under 500 chars)'
        : 'Professional Summary (40+ chars)'),
    populatedEducation.length === 0 && 'Education',
    populatedSkills.length < 3 && 'at least 3 Skills',
    expAndProjCount === 0 && 'Projects or Experience',
  ].filter(Boolean);

  if (!hasAnyCoreSection) {
    checks.push({
      id: 'sections',
      category: 'sections',
      status: 'missing',
      title: 'Core sections are empty',
      detail: 'Add a summary, education, skills, and projects or experience to build your resume.',
      points: 0,
      maxPoints: 50,
    });
    recommendations.push(
      'Populate Professional Summary, Education, Skills, and Projects or Experience.',
    );
  } else if (coreGaps.length === 0) {
    checks.push({
      id: 'sections',
      category: 'sections',
      status: 'pass',
      title: 'Core sections populated',
      detail:
        supportingPoints > 0
          ? 'Summary, education, skills, projects/experience, and supporting credentials are populated.'
          : 'Summary, education, skills, and projects/experience are populated.',
      points: coreSectionPoints,
      maxPoints: 50,
    });
  } else {
    checks.push({
      id: 'sections',
      category: 'sections',
      status: 'warning',
      title: 'Core sections need content',
      detail: `Add: ${coreGaps.join(', ')}.`,
      points: coreSectionPoints,
      maxPoints: 50,
    });
    recommendations.push(`Populate ${coreGaps.join(', ')} for a complete resume.`);
  }

  // Gather all populated entries for content quality checks
  const allEntries: { section: string; entry: ResumeEntryItem }[] = [
    ...populatedEducation.map((e) => ({ section: 'Education', entry: e })),
    ...populatedProjects.map((e) => ({ section: 'Projects', entry: e })),
    ...populatedExperience.map((e) => ({ section: 'Experience', entry: e })),
    ...populatedSupporting.map((e) => ({ section: 'Supporting', entry: e })),
  ];

  // 7. Timeline Dates & Consistency (10 pts — NOT evaluated when no education/experience entries exist)
  const datedEntries = [...populatedEducation, ...populatedExperience];
  if (datedEntries.length === 0) {
    checks.push({
      id: 'dates',
      category: 'formatting',
      status: 'not_evaluated',
      title: 'Timeline dates not evaluated',
      detail: 'Add education or experience entries to evaluate timeline consistency.',
      points: 0,
      maxPoints: 10,
    });
  } else {
    let missingDateCount = 0;
    let invalidDateCount = 0;
    let validEntryCount = 0;

    for (const entry of datedEntries) {
      const startRaw = entry.start_date?.trim() ?? '';
      const endRaw = entry.end_date?.trim() ?? '';
      if (!startRaw && !endRaw) {
        missingDateCount += 1;
        continue;
      }
      if (!startRaw && endRaw) {
        missingDateCount += 1;
        continue;
      }
      const startParsed = parseResumeDate(startRaw);
      const endParsed = endRaw ? parseResumeDate(endRaw) : { valid: true, isPresent: true, sortKey: 999912 };

      if (!startParsed.valid || (endRaw && !endParsed.valid)) {
        invalidDateCount += 1;
        continue;
      }
      if (
        startParsed.sortKey !== undefined &&
        endParsed.sortKey !== undefined &&
        !endParsed.isPresent &&
        startParsed.sortKey > endParsed.sortKey
      ) {
        invalidDateCount += 1;
        continue;
      }
      validEntryCount += 1;
    }

    if (missingDateCount === 0 && invalidDateCount === 0) {
      score += 10;
      checks.push({
        id: 'dates',
        category: 'formatting',
        status: 'pass',
        title: 'Consistent timeline dates',
        detail: `All ${datedEntries.length} education/experience ${datedEntries.length === 1 ? 'entry includes' : 'entries include'} valid dates.`,
        points: 10,
        maxPoints: 10,
      });
    } else {
      const datePoints = Math.round((validEntryCount / datedEntries.length) * 10);
      score += datePoints;
      const issues: string[] = [];
      if (missingDateCount > 0) {
        issues.push(`${missingDateCount} item(s) missing start/end dates`);
      }
      if (invalidDateCount > 0) {
        issues.push(`${invalidDateCount} item(s) have invalid or inverted date ranges`);
      }
      checks.push({
        id: 'dates',
        category: 'formatting',
        status: 'warning',
        title: invalidDateCount > 0 ? 'Invalid or missing timeline dates' : 'Missing dates detected',
        detail: issues.join('; ') + '.',
        points: datePoints,
        maxPoints: 10,
      });
      if (missingDateCount > 0) {
        recommendations.push('Add start and end dates to all education and experience entries.');
      }
      if (invalidDateCount > 0) {
        recommendations.push(
          'Fix invalid or inverted dates (ensure start date precedes end date, e.g., YYYY-MM or Mon YYYY).',
        );
      }
    }
  }

  // 8. Readability & Bullet Quality (15 pts — NOT evaluated when no meaningful bullet points exist)
  const allBullets = allEntries.flatMap((x) => getRealBullets(x.entry));

  if (allBullets.length === 0) {
    checks.push({
      id: 'readability',
      category: 'readability',
      status: 'not_evaluated',
      title: 'Readability & bullets not evaluated',
      detail: 'Add bullet points to experience or project entries to evaluate readability.',
      points: 0,
      maxPoints: 15,
    });
  } else {
    const longBullets = allBullets.filter((b) => b.length > 210 || countWords(b) > 34);
    const shortBullets = allBullets.filter((b) => countWords(b) < 4);
    const firstWords = allBullets
      .map((b) => b.split(/\s+/)[0]?.toLowerCase().replace(/[^a-z]/g, ''))
      .filter(Boolean);
    const repeatedStarter = firstWords.find(
      (w, i) => firstWords.filter((x) => x === w).length >= 3 && firstWords.indexOf(w) === i,
    );

    const issues: string[] = [];
    let readabilityPoints = allBullets.length >= 2 ? 15 : 10;

    if (longBullets.length > 0) {
      readabilityPoints -= Math.min(6, longBullets.length * 3);
      issues.push(`${longBullets.length} bullet(s) exceed 34 words`);
    }
    if (shortBullets.length > 0) {
      readabilityPoints -= Math.min(5, shortBullets.length * 2);
      issues.push(`${shortBullets.length} bullet(s) are too brief (under 4 words)`);
    }
    if (repeatedStarter) {
      readabilityPoints -= 3;
      issues.push(`"${repeatedStarter}" starts 3+ bullets`);
    }
    if (allBullets.length === 1 && issues.length === 0) {
      issues.push('Add at least 2 bullet points for fuller impact detail');
    }

    readabilityPoints = Math.max(3, readabilityPoints);
    score += readabilityPoints;

    if (issues.length === 0) {
      checks.push({
        id: 'readability',
        category: 'readability',
        status: 'pass',
        title: 'Strong readability & bullet length',
        detail: `${allBullets.length} concise, varied bullet points evaluated.`,
        points: readabilityPoints,
        maxPoints: 15,
      });
    } else {
      checks.push({
        id: 'readability',
        category: 'readability',
        status: 'warning',
        title: 'Bullet conciseness & variety',
        detail: issues.join('; ') + '.',
        points: readabilityPoints,
        maxPoints: 15,
      });
      if (longBullets.length > 0) {
        recommendations.push('Shorten bullets over ~34 words using the AI Assistant "Make Concise" tool.');
      }
      if (shortBullets.length > 0) {
        recommendations.push('Expand brief bullets to include concrete actions and outcomes.');
      }
      if (repeatedStarter) {
        recommendations.push(`Vary starting verbs instead of repeating "${repeatedStarter}".`);
      }
    }
  }

  // 9. Action-Oriented Language & Spelling (10 pts — NOT evaluated when insufficient prose exists)
  const combinedText = [
    summaryText,
    ...allEntries.map(
      (x) =>
        `${getRealTitle(x.entry)} ${getRealDescription(x.entry)} ${getRealBullets(x.entry).join(' ')}`,
    ),
  ]
    .join(' ')
    .trim();
  const totalWords = countWords(combinedText);

  if (totalWords < 8) {
    checks.push({
      id: 'verbs',
      category: 'verbs',
      status: 'not_evaluated',
      title: 'Language & spelling not evaluated',
      detail: 'Add a summary or experience/project descriptions to evaluate phrasing and spelling.',
      points: 0,
      maxPoints: 10,
    });
  } else {
    const lowerText = combinedText.toLowerCase();
    const foundWeak = WEAK_VERBS.filter((v) =>
      new RegExp(`\\b${escapeRegExp(v)}\\b`, 'i').test(lowerText),
    );
    const foundTypos = Object.keys(COMMON_TYPOS).filter((typo) =>
      new RegExp(`\\b${escapeRegExp(typo)}\\b`, 'i').test(lowerText),
    );

    if (foundWeak.length === 0 && foundTypos.length === 0) {
      score += 10;
      checks.push({
        id: 'verbs',
        category: 'verbs',
        status: 'pass',
        title: 'Action-oriented language & clean spelling',
        detail: 'No passive starter phrases or common typos detected.',
        points: 10,
        maxPoints: 10,
      });
    } else {
      const verbPoints = Math.max(2, 10 - foundWeak.length * 3 - foundTypos.length * 3);
      score += verbPoints;
      const msgs: string[] = [];
      if (foundWeak.length > 0) msgs.push(`Passive phrases: ${foundWeak.join(', ')}`);
      if (foundTypos.length > 0) {
        msgs.push(
          `Possible typos: ${foundTypos.map((t) => `"${t}" -> "${COMMON_TYPOS[t]}"`).join(', ')}`,
        );
      }
      checks.push({
        id: 'verbs',
        category: 'verbs',
        status: 'warning',
        title: 'Language & spelling suggestions',
        detail: msgs.join(' · '),
        points: verbPoints,
        maxPoints: 10,
      });
      if (foundWeak.length > 0) {
        recommendations.push(
          `Replace passive phrasing (${foundWeak.join(', ')}) with direct action verbs.`,
        );
      }
      if (foundTypos.length > 0) {
        recommendations.push(
          `Fix spelling: ${foundTypos.map((t) => `${t} → ${COMMON_TYPOS[t]}`).join(', ')}.`,
        );
      }
    }
  }

  // 10. Optional job keyword alignment check (informational; does not inflate base score)
  if (jobDescription && jobDescription.trim().length >= 20) {
    if (!hasAnyCoreSection) {
      checks.push({
        id: 'keywords',
        category: 'keywords',
        status: 'not_evaluated',
        title: 'Job keyword alignment not evaluated',
        detail: 'Add resume content before comparing against the target job description.',
      });
    } else {
      const lowerText = combinedText.toLowerCase();
      const jdTokens = Array.from(
        new Set(
          jobDescription
            .toLowerCase()
            .match(/[a-z][a-z0-9+#.-]{2,20}/g)
            ?.filter((t) => t.length >= 4) ?? [],
        ),
      ).slice(0, 15);
      const matched = jdTokens.filter(
        (t) =>
          lowerText.includes(t) ||
          populatedSkills.some((s) => s.name.toLowerCase().includes(t)),
      );
      checks.push({
        id: 'keywords',
        category: 'keywords',
        status: matched.length >= Math.ceil(jdTokens.length * 0.4) ? 'pass' : 'warning',
        title: 'Job keyword alignment',
        detail: `${matched.length} of ${jdTokens.length} sampled job terms appear in your current resume.`,
      });
    }
  }

  const boundedScore = Math.max(0, Math.min(100, Math.round(score)));
  const hasSufficientContent = hasAnyCoreSection;

  let tier: QualityTier;
  if (!hasSufficientContent || boundedScore === 0) {
    tier = 'Insufficient Content';
  } else if (boundedScore >= 85 && expAndProjCount >= 1) {
    tier = 'Excellent';
  } else if (boundedScore >= 65 && expAndProjCount >= 1 && populatedSkills.length >= 1) {
    tier = 'Good';
  } else {
    tier = 'Needs Polish';
  }

  const insufficientContentReason = !hasSufficientContent
    ? placeholderEntryCount > 0
      ? 'Only default template placeholders were detected. Replace placeholder entries and add real summary, education, skills, projects, or experience to unlock full scoring.'
      : 'Not enough resume content to evaluate quality checks yet. Add a summary, education, skills, projects, or experience to unlock full scoring.'
    : undefined;

  return {
    score: boundedScore,
    tier,
    hasSufficientContent,
    insufficientContentReason,
    checks,
    recommendations,
    disclaimer:
      'Internal quality checklist score based on completeness, formatting, and readability — not a real ATS prediction.',
  };
}
