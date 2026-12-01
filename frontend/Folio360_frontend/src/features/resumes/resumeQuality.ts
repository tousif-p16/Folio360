import type { Resume, ResumeEntryItem } from '@/types/api';

export interface QualityCheckItem {
  id: string;
  category: 'contact' | 'sections' | 'formatting' | 'readability' | 'verbs' | 'keywords';
  status: 'pass' | 'warning' | 'missing';
  title: string;
  detail: string;
}

export interface ResumeQualityReport {
  score: number;
  tier: 'Excellent' | 'Good' | 'Needs Polish';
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

export function evaluateResumeQuality(
  resume: Resume,
  jobDescription?: string,
): ResumeQualityReport {
  const checks: QualityCheckItem[] = [];
  const recommendations: string[] = [];
  let score = 0;

  // 1. Contact completeness (20 pts)
  const p = resume.personal;
  const hasName = Boolean(p.full_name?.trim());
  const hasEmail = Boolean(p.email?.trim());
  const hasLink = Boolean(p.linkedin?.trim() || p.github?.trim() || p.website?.trim());
  if (hasName && hasEmail && hasLink) {
    score += 20;
    checks.push({
      id: 'contact',
      category: 'contact',
      status: 'pass',
      title: 'Contact details complete',
      detail: 'Name, email, and professional link are present.',
    });
  } else {
    const missing = [
      !hasName && 'full name',
      !hasEmail && 'email',
      !hasLink && 'LinkedIn/GitHub link',
    ].filter(Boolean);
    score += Math.round(([hasName, hasEmail, hasLink].filter(Boolean).length / 3) * 20);
    checks.push({
      id: 'contact',
      category: 'contact',
      status: 'warning',
      title: 'Incomplete contact header',
      detail: `Missing: ${missing.join(', ')}.`,
    });
    recommendations.push(`Add ${missing.join(' and ')} to your Personal Information header.`);
  }

  // 2. Section completeness (30 pts)
  const content = resume.content;
  const hasSummary = Boolean(resume.summary?.trim() && resume.summary.trim().length >= 40);
  const hasEducation = (content?.education.length ?? 0) > 0;
  const hasSkills = (content?.skills.length ?? 0) >= 3;
  const hasWorkOrProjects =
    (content?.projects.length ?? 0) + (content?.experience.length ?? 0) > 0;

  if (hasSummary) score += 8;
  if (hasEducation) score += 8;
  if (hasSkills) score += 7;
  if (hasWorkOrProjects) score += 7;

  if (hasSummary && hasEducation && hasSkills && hasWorkOrProjects) {
    checks.push({
      id: 'sections',
      category: 'sections',
      status: 'pass',
      title: 'All essential sections present',
      detail: 'Summary, education, skills, and projects/experience are populated.',
    });
  } else {
    const gaps = [
      !hasSummary && 'Professional Summary (40+ chars)',
      !hasEducation && 'Education',
      !hasSkills && 'at least 3 Skills',
      !hasWorkOrProjects && 'Projects or Experience',
    ].filter(Boolean);
    checks.push({
      id: 'sections',
      category: 'sections',
      status: 'warning',
      title: 'Core sections need content',
      detail: `Add: ${gaps.join(', ')}.`,
    });
    recommendations.push(`Populate ${gaps.join(', ')} for a complete resume.`);
  }

  // Gather entries for formatting, dates, bullets, verbs, spelling
  const allEntries: { section: string; entry: ResumeEntryItem }[] = [
    ...(content?.education ?? []).map((e) => ({ section: 'Education', entry: e })),
    ...(content?.projects ?? []).map((e) => ({ section: 'Projects', entry: e })),
    ...(content?.experience ?? []).map((e) => ({ section: 'Experience', entry: e })),
    ...(content?.certificates ?? []).map((e) => ({ section: 'Certifications', entry: e })),
    ...(content?.achievements ?? []).map((e) => ({ section: 'Achievements', entry: e })),
    ...(content?.leadership ?? []).map((e) => ({ section: 'Leadership', entry: e })),
  ];

  // 3. Missing dates (15 pts)
  const datedEntries = [
    ...(content?.education ?? []),
    ...(content?.experience ?? []),
  ];
  const missingDateCount = datedEntries.filter(
    (e) => !e.start_date?.trim() && !e.end_date?.trim(),
  ).length;
  if (missingDateCount === 0) {
    score += 15;
    checks.push({
      id: 'dates',
      category: 'formatting',
      status: 'pass',
      title: 'Consistent timeline dates',
      detail: 'Education and experience entries include dates.',
    });
  } else {
    score += Math.max(5, 15 - missingDateCount * 5);
    checks.push({
      id: 'dates',
      category: 'formatting',
      status: 'warning',
      title: 'Missing dates detected',
      detail: `${missingDateCount} education/experience item(s) lack start or end dates.`,
    });
    recommendations.push('Add start and end dates to all education and experience entries.');
  }

  // 4. Readability, long bullets, repeated phrases (15 pts)
  const allBullets = allEntries.flatMap((x) => x.entry.bullets ?? []);
  const longBullets = allBullets.filter((b) => b.length > 210 || b.split(/\s+/).length > 34);
  const firstWords = allBullets
    .map((b) => b.trim().split(/\s+/)[0]?.toLowerCase())
    .filter(Boolean);
  const repeatedStarter = firstWords.find(
    (w, i) => firstWords.filter((x) => x === w).length >= 3 && firstWords.indexOf(w) === i,
  );

  if (longBullets.length === 0 && !repeatedStarter) {
    score += 15;
    checks.push({
      id: 'readability',
      category: 'readability',
      status: 'pass',
      title: 'Strong readability & bullet length',
      detail: 'Bullets are concise and varied.',
    });
  } else {
    score += 8;
    const issues: string[] = [];
    if (longBullets.length > 0) issues.push(`${longBullets.length} bullet(s) exceed 34 words`);
    if (repeatedStarter) issues.push(`"${repeatedStarter}" starts 3+ bullets`);
    checks.push({
      id: 'readability',
      category: 'readability',
      status: 'warning',
      title: 'Bullet conciseness & variety',
      detail: issues.join('; '),
    });
    if (longBullets.length > 0) {
      recommendations.push('Shorten bullets over ~34 words using the AI Assistant "Make Concise" tool.');
    }
    if (repeatedStarter) {
      recommendations.push(`Vary starting verbs instead of repeating "${repeatedStarter}".`);
    }
  }

  // 5. Weak action verbs & spelling (20 pts)
  const combinedText = [
    resume.summary ?? '',
    ...allEntries.map((x) => `${x.entry.title} ${x.entry.description ?? ''} ${x.entry.bullets.join(' ')}`),
  ]
    .join(' ')
    .toLowerCase();

  const foundWeak = WEAK_VERBS.filter((v) => combinedText.includes(v));
  const foundTypos = Object.keys(COMMON_TYPOS).filter((typo) =>
    new RegExp(`\\b${typo}\\b`, 'i').test(combinedText),
  );

  if (foundWeak.length === 0 && foundTypos.length === 0) {
    score += 20;
    checks.push({
      id: 'verbs',
      category: 'verbs',
      status: 'pass',
      title: 'Action-oriented language & clean spelling',
      detail: 'No passive starter phrases or common typos detected.',
    });
  } else {
    score += Math.max(8, 20 - foundWeak.length * 4 - foundTypos.length * 4);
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
    });
    if (foundWeak.length > 0) {
      recommendations.push(`Replace passive phrasing (${foundWeak.join(', ')}) with direct action verbs.`);
    }
    if (foundTypos.length > 0) {
      recommendations.push(`Fix spelling: ${foundTypos.map((t) => `${t} → ${COMMON_TYPOS[t]}`).join(', ')}.`);
    }
  }

  // 6. Optional job keyword alignment check
  if (jobDescription && jobDescription.trim().length >= 20) {
    const jdTokens = Array.from(
      new Set(
        jobDescription
          .toLowerCase()
          .match(/[a-z][a-z0-9+#.-]{2,20}/g)
          ?.filter((t) => t.length >= 4) ?? [],
      ),
    ).slice(0, 15);
    const matched = jdTokens.filter((t) => combinedText.includes(t) || (content?.skills ?? []).some((s) => s.name.toLowerCase().includes(t)));
    checks.push({
      id: 'keywords',
      category: 'keywords',
      status: matched.length >= Math.ceil(jdTokens.length * 0.4) ? 'pass' : 'warning',
      title: 'Job keyword alignment',
      detail: `${matched.length} of ${jdTokens.length} sampled job terms appear in your current resume.`,
    });
  }

  const boundedScore = Math.max(0, Math.min(100, score));
  const tier =
    boundedScore >= 85 ? 'Excellent' : boundedScore >= 60 ? 'Good' : 'Needs Polish';

  return {
    score: boundedScore,
    tier,
    checks,
    recommendations,
    disclaimer:
      'Internal quality checklist score based on formatting and completeness — not a real ATS prediction.',
  };
}
