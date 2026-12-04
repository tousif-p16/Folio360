import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { evaluateResumeQuality } from '@/features/resumes/resumeQuality';
import { ResumeToolsPanel } from '@/features/resumes/ResumeToolsPanel';
import { TemplateSelectorPanel } from '@/features/resumes/TemplateSelectorPanel';
import {
  BUILTIN_RESUME_TEMPLATES,
  buildDefaultSections,
  createEmptyContent,
  normalizeResumeRecord,
} from '@/features/resumes/resumeTemplates';
import type { Resume, ResumeContentPayload } from '@/types/api';

function makeResume(overrides: {
  personal?: Partial<Resume['personal']>;
  summary?: string | null;
  content?: Partial<ResumeContentPayload>;
} = {}): Resume {
  const base = normalizeResumeRecord(
    {
      id: 'res-test-1',
      title: 'Test Resume',
      template_id: BUILTIN_RESUME_TEMPLATES[0].id,
      mode: 'standard',
      personal: {
        show_email: true,
        show_phone: true,
        show_location: true,
        show_links: ['linkedin', 'github', 'website'],
        full_name: '',
        email: '',
        phone: '',
        location: '',
        linkedin: '',
        github: '',
        website: '',
        ...overrides.personal,
      },
      summary: overrides.summary ?? '',
      sections: buildDefaultSections(),
      overrides: {},
      content: {
        ...createEmptyContent(),
        ...overrides.content,
      },
      last_pdf_at: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    },
    null,
  );
  return base;
}

afterEach(() => {
  cleanup();
});

describe('Resume Studio Quality Scoring Model', () => {
  it('scores a completely empty resume at 0 with Insufficient Content and unevaluated quality checks', () => {
    const empty = makeResume();
    const report = evaluateResumeQuality(empty);

    expect(report.score).toBe(0);
    expect(report.tier).toBe('Insufficient Content');
    expect(report.hasSufficientContent).toBe(false);
    expect(report.insufficientContentReason).toBeTruthy();

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId.contact.status).toBe('missing');
    expect(byId.sections.status).toBe('missing');
    expect(byId.dates.status).toBe('not_evaluated');
    expect(byId.dates.points).toBe(0);
    expect(byId.readability.status).toBe('not_evaluated');
    expect(byId.readability.points).toBe(0);
    expect(byId.verbs.status).toBe('not_evaluated');
    expect(byId.verbs.points).toBe(0);
  });

  it('gives a very low score for a name-only resume (fixing the 57/100 bug)', () => {
    const nameOnly = makeResume({ personal: { full_name: 'Prajwal Vasista' } });
    const report = evaluateResumeQuality(nameOnly);

    expect(report.score).toBe(4);
    expect(report.tier).toBe('Insufficient Content');
    expect(report.hasSufficientContent).toBe(false);
    expect(report.checks.every((c) => c.status !== 'pass')).toBe(true);
  });

  it('never awards points for default template placeholders (e.g., Leadership Role — Club / Organization)', () => {
    const placeholderResume = makeResume({
      personal: { full_name: 'jhfbdfjhdf' },
      content: {
        leadership: [
          {
            id: 'lead-1',
            title: 'Leadership Role',
            subtitle: 'Club / Organization',
            start_date: '',
            end_date: '',
            tags: [],
            bullets: [],
          },
        ],
        education: [
          {
            id: 'edu-p',
            title: 'Degree / Program',
            subtitle: 'Institution Name',
            start_date: '',
            end_date: '',
            tags: [],
            bullets: [],
          },
        ],
        experience: [
          {
            id: 'exp-p',
            title: 'Role Title',
            subtitle: 'Company Name',
            start_date: '',
            end_date: '',
            tags: [],
            bullets: ['Key contribution or outcome'],
          },
        ],
      },
    });

    const report = evaluateResumeQuality(placeholderResume);
    expect(report.score).toBe(4); // Only the real name earns 4 pts; all placeholders earn 0
    expect(report.tier).toBe('Insufficient Content');
    expect(report.hasSufficientContent).toBe(false);
    expect(report.insufficientContentReason).toMatch(/placeholder/i);

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId.sections.status).toBe('missing');
    expect(byId.sections.points).toBe(0);
    expect(byId.dates.status).toBe('not_evaluated');
    expect(byId.dates.points).toBe(0);
    expect(byId.readability.status).toBe('not_evaluated');
    expect(byId.readability.points).toBe(0);
    expect(byId.verbs.status).toBe('not_evaluated');
    expect(byId.verbs.points).toBe(0);
  });

  it('gives a low score for contact details only and does not pass unevaluated checks', () => {
    const contactOnly = makeResume({
      personal: {
        full_name: 'Prajwal Vasista',
        email: 'prajwal@example.com',
        linkedin: 'https://linkedin.com/in/prajwal',
        location: 'Bengaluru, IN',
      },
    });
    const report = evaluateResumeQuality(contactOnly);

    expect(report.score).toBe(15);
    expect(report.tier).toBe('Insufficient Content');
    expect(report.hasSufficientContent).toBe(false);

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId.contact.status).toBe('pass');
    expect(byId.dates.status).toBe('not_evaluated');
    expect(byId.readability.status).toBe('not_evaluated');
    expect(byId.verbs.status).toBe('not_evaluated');
  });

  it('gives a low score for a summary-only resume', () => {
    const summaryOnly = makeResume({
      summary:
        'Full-stack software engineer focused on reliable backend APIs and accessible web applications.',
    });
    const report = evaluateResumeQuality(summaryOnly);

    expect(report.score).toBe(20);
    expect(report.tier).toBe('Needs Polish');
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId.dates.status).toBe('not_evaluated');
    expect(byId.readability.status).toBe('not_evaluated');
    expect(byId.verbs.status).toBe('pass');
  });

  it('gives a partial score for education and skills only', () => {
    const eduSkills = makeResume({
      personal: {
        full_name: 'Prajwal Vasista',
        email: 'prajwal@example.com',
        github: 'https://github.com/prajwal',
      },
      content: {
        education: [
          {
            id: 'edu-1',
            title: 'B.E. Computer Science',
            subtitle: 'RV College of Engineering',
            start_date: '2023-08',
            end_date: '2027-05',
            tags: [],
            bullets: [],
          },
        ],
        skills: [
          { id: 's1', name: 'TypeScript', category: 'Languages' },
          { id: 's2', name: 'Python', category: 'Languages' },
          { id: 's3', name: 'PostgreSQL', category: 'Databases' },
          { id: 's4', name: 'FastAPI', category: 'Frameworks' },
        ],
      },
    });
    const report = evaluateResumeQuality(eduSkills);

    expect(report.score).toBeGreaterThanOrEqual(35);
    expect(report.score).toBeLessThan(60);
    expect(report.tier).toBe('Needs Polish');

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId.dates.status).toBe('pass');
    expect(byId.readability.status).toBe('not_evaluated');
  });

  it('scores higher with projects and experience populated and reaches Excellent for a complete quality resume', () => {
    const populated = makeResume({
      personal: {
        full_name: 'Prajwal Vasista',
        email: 'prajwal@example.com',
        linkedin: 'https://linkedin.com/in/prajwal',
        github: 'https://github.com/prajwal',
        location: 'Bengaluru, IN',
      },
      summary:
        'Software engineer building resilient distributed APIs, PostgreSQL data pipelines, and accessible React interfaces.',
      content: {
        education: [
          {
            id: 'edu-1',
            title: 'B.E. Computer Science',
            subtitle: 'RV College of Engineering',
            start_date: '2023-08',
            end_date: '2027-05',
            tags: [],
            bullets: [],
          },
        ],
        skills: [
          { id: 's1', name: 'TypeScript', category: 'Languages' },
          { id: 's2', name: 'Python', category: 'Languages' },
          { id: 's3', name: 'FastAPI', category: 'Frameworks' },
          { id: 's4', name: 'PostgreSQL', category: 'Databases' },
          { id: 's5', name: 'Docker', category: 'Tools' },
        ],
        experience: [
          {
            id: 'exp-1',
            title: 'Software Engineering Intern',
            subtitle: 'Acme Systems',
            start_date: '2026-05',
            end_date: '2026-08',
            tags: ['FastAPI', 'PostgreSQL'],
            bullets: [
              'Designed asynchronous ingestion workers reducing P95 processing latency by 42%.',
              'Implemented role-based audit logging across 14 REST endpoints with 98% test coverage.',
            ],
          },
        ],
        projects: [
          {
            id: 'proj-1',
            title: 'Folio360 Platform',
            subtitle: 'Full-Stack Web Application',
            start_date: '2026-01',
            end_date: 'Present',
            tags: ['React', 'FastAPI'],
            bullets: [
              'Built modular portfolio sharing with scoped tokens and PDF resume generation.',
            ],
          },
        ],
      },
    });

    const withoutCerts = evaluateResumeQuality(populated);
    expect(withoutCerts.score).toBe(95);
    expect(withoutCerts.tier).toBe('Excellent');
    expect(withoutCerts.checks.every((c) => c.status === 'pass')).toBe(true);

    const withCerts = evaluateResumeQuality({
      ...populated,
      content: {
        ...(populated.content ?? createEmptyContent()),
        certificates: [
          {
            id: 'cert-1',
            title: 'AWS Certified Developer',
            subtitle: 'Amazon Web Services',
            start_date: '2026-03',
            end_date: '',
            tags: [],
            bullets: [],
          },
        ],
      },
    });
    expect(withCerts.score).toBe(100);
    expect(withCerts.tier).toBe('Excellent');

    // Deterministic for identical content
    expect(evaluateResumeQuality(withCerts ? populated : populated)).toEqual(withoutCerts);
  });

  it('warns and deducts points for missing dates and invalid/inverted timeline dates', () => {
    const missingDates = makeResume({
      personal: { full_name: 'Alex Doe', email: 'alex@example.com', github: 'https://github.com/alex' },
      content: {
        experience: [
          {
            id: 'exp-1',
            title: 'Backend Developer',
            subtitle: 'Startup Inc',
            start_date: '',
            end_date: '',
            tags: [],
            bullets: ['Architected authentication microservices for 50k active users.'],
          },
        ],
      },
    });
    const missingReport = evaluateResumeQuality(missingDates);
    const missingDateCheck = missingReport.checks.find((c) => c.id === 'dates');
    expect(missingDateCheck?.status).toBe('warning');
    expect(missingDateCheck?.points).toBe(0);
    expect(missingReport.recommendations.some((r) => r.includes('start and end dates'))).toBe(true);

    const invertedDates = makeResume({
      personal: { full_name: 'Alex Doe', email: 'alex@example.com', github: 'https://github.com/alex' },
      content: {
        experience: [
          {
            id: 'exp-1',
            title: 'Backend Developer',
            subtitle: 'Startup Inc',
            start_date: '2026-08',
            end_date: '2024-01',
            tags: [],
            bullets: ['Architected authentication microservices for 50k active users.'],
          },
        ],
        education: [
          {
            id: 'edu-1',
            title: 'B.Sc Computer Science',
            subtitle: 'State University',
            start_date: 'not-a-date',
            end_date: '2026-19',
            tags: [],
            bullets: [],
          },
        ],
      },
    });
    const invertedReport = evaluateResumeQuality(invertedDates);
    const invertedDateCheck = invertedReport.checks.find((c) => c.id === 'dates');
    expect(invertedDateCheck?.status).toBe('warning');
    expect(invertedDateCheck?.points).toBe(0);
    expect(invertedDateCheck?.detail).toContain('invalid or inverted');
  });

  it('recalculates downward when populated content is removed', () => {
    const rich = makeResume({
      personal: {
        full_name: 'Prajwal Vasista',
        email: 'prajwal@example.com',
        linkedin: 'https://linkedin.com/in/prajwal',
      },
      summary: 'Experienced engineer building scalable backend systems and developer tooling.',
      content: {
        education: [
          {
            id: 'edu-1',
            title: 'B.E. CSE',
            subtitle: 'RVCE',
            start_date: '2023-08',
            end_date: '2027-05',
            tags: [],
            bullets: [],
          },
        ],
        skills: [
          { id: 's1', name: 'Python', category: 'Languages' },
          { id: 's2', name: 'TypeScript', category: 'Languages' },
          { id: 's3', name: 'SQL', category: 'Databases' },
        ],
        projects: [
          {
            id: 'p1',
            title: 'Folio360',
            subtitle: 'Web App',
            start_date: '2026-01',
            end_date: 'Present',
            tags: [],
            bullets: [
              'Engineered end-to-end encrypted OAuth sessions with automated rotation.',
              'Created interactive resume preview supporting six responsive templates.',
            ],
          },
        ],
      },
    });

    const richReport = evaluateResumeQuality(rich);
    const strippedReport = evaluateResumeQuality({
      ...rich,
      summary: '',
      content: {
        ...(rich.content ?? createEmptyContent()),
        projects: [],
        skills: [],
      },
    });

    expect(strippedReport.score).toBeLessThan(richReport.score);
    expect(strippedReport.checks.find((c) => c.id === 'readability')?.status).toBe('not_evaluated');
  });

  it('renders Not evaluated badges and insufficient-content guidance in UI panels', () => {
    const empty = makeResume({ personal: { full_name: 'Prajwal Vasista' } });
    const report = evaluateResumeQuality(empty);

    render(
      <div>
        <ResumeToolsPanel
          mode="quality"
          resume={empty}
          jobDescription=""
          onJobDescriptionChange={vi.fn()}
          onApplyResumeUpdate={vi.fn()}
        />
        <TemplateSelectorPanel
          templates={BUILTIN_RESUME_TEMPLATES}
          selectedTemplateId={BUILTIN_RESUME_TEMPLATES[0].id}
          onSelectTemplate={vi.fn()}
          qualityReport={report}
          onOpenQualityTab={vi.fn()}
        />
      </div>,
    );

    expect(screen.getByText('4/100 (Insufficient Content)')).toBeInTheDocument();
    expect(screen.getAllByText('Not evaluated').length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText(/Not enough resume content to evaluate/i).length).toBeGreaterThanOrEqual(1);
  });
});
