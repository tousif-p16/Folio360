import { describe, expect, it } from 'vitest';
import {
  parseFormattedSegments,
  stripFormattingMarkup,
} from '@/features/resumes/inlineFormat';
import {
  MAX_SECTION_HEADING_LENGTH,
  clampSectionHeading,
  formatResumeSaveError,
} from '@/features/resumes/resumeErrors';
import { buildCleanFilename, buildDocxBlob } from '@/features/resumes/resumeExport';
import { evaluateResumeQuality } from '@/features/resumes/resumeQuality';
import {
  BUILTIN_RESUME_TEMPLATES,
  buildDefaultSections,
  createEmptyContent,
  normalizeResumeRecord,
  resolveTemplateKey,
} from '@/features/resumes/resumeTemplates';
import type { Resume } from '@/types/api';

describe('Resume Studio 6 templates, quality checker, and DOCX exporter', () => {
  it('provides six built-in templates with ATS Standard as default', () => {
    expect(BUILTIN_RESUME_TEMPLATES).toHaveLength(6);
    expect(BUILTIN_RESUME_TEMPLATES[0].key).toBe('ats_standard');
    expect(BUILTIN_RESUME_TEMPLATES[0].name).toBe('ATS Standard');
    expect(BUILTIN_RESUME_TEMPLATES.map((t) => t.key)).toEqual([
      'ats_standard',
      'modern_split',
      'professional_classic',
      'tech_engineering',
      'student_fresher',
      'executive_profile',
    ]);
  });

  it('resolves template keys safely with fallback to ats_standard', () => {
    expect(
      resolveTemplateKey(BUILTIN_RESUME_TEMPLATES[3].id, BUILTIN_RESUME_TEMPLATES),
    ).toBe('tech_engineering');
    expect(resolveTemplateKey('unknown-id', BUILTIN_RESUME_TEMPLATES)).toBe('ats_standard');
  });

  it('builds default sections including leadership and publications', () => {
    const sections = buildDefaultSections();
    expect(sections.map((s) => s.type)).toContain('summary');
    expect(sections.map((s) => s.type)).toContain('leadership');
    expect(sections.map((s) => s.type)).toContain('publications');
  });

  it('evaluates resume quality and includes disclaimer', () => {
    const sample: Resume = normalizeResumeRecord(
      {
        id: 'r1',
        title: 'Backend Engineer CV',
        template_id: BUILTIN_RESUME_TEMPLATES[0].id,
        mode: 'standard',
        personal: {
          show_email: true,
          show_phone: true,
          show_location: true,
          show_links: ['linkedin', 'github'],
          full_name: 'Tousif Pasha',
          email: 'tousif@example.com',
          linkedin: 'https://linkedin.com/in/tousif',
        },
        summary: 'Backend engineer building scalable FastAPI and PostgreSQL platforms.',
        sections: buildDefaultSections(),
        overrides: {},
        content: {
          ...createEmptyContent(),
          experience: [
            {
              id: 'e1',
              title: 'Software Intern',
              subtitle: 'Tech Solutions',
              start_date: '2026-05',
              end_date: '2026-07',
              tags: [],
              bullets: ['Worked on API endpoints for user authentication.'],
            },
          ],
        },
        last_pdf_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      null,
    );

    const report = evaluateResumeQuality(sample);
    expect(report.score).toBeGreaterThan(0);
    expect(report.disclaimer).toContain('not a real ATS prediction');
    expect(report.checks.some((c) => c.id === 'verbs' && c.status === 'warning')).toBe(true);
  });

  it('generates clean filenames and valid non-empty DOCX blob', () => {
    expect(buildCleanFilename('Software Engineer — 2027!', 'pdf')).toBe(
      'software-engineer-2027.pdf',
    );
    const sample = normalizeResumeRecord(
      {
        id: 'r2',
        title: 'Test Resume',
        template_id: BUILTIN_RESUME_TEMPLATES[0].id,
        mode: 'standard',
        personal: {
          show_email: true,
          show_phone: false,
          show_location: true,
          show_links: ['github'],
          full_name: 'Jane Doe',
          email: 'jane@example.com',
        },
        summary: 'Summary text.',
        sections: buildDefaultSections(),
        overrides: {},
        content: createEmptyContent(),
        last_pdf_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      null,
    );
    const blob = buildDocxBlob(sample);
    expect(blob.size).toBeGreaterThan(200);
  });

  it('parses and strips lightweight inline formatting markup safely', () => {
    const raw = 'Built **FastAPI** APIs with *clean* __architecture__.';
    const segments = parseFormattedSegments(raw);
    expect(segments.some((s) => s.text === 'FastAPI' && s.bold)).toBe(true);
    expect(segments.some((s) => s.text === 'clean' && s.italic)).toBe(true);
    expect(segments.some((s) => s.text === 'architecture' && s.underline)).toBe(true);
    expect(stripFormattingMarkup(raw)).toBe('Built FastAPI APIs with clean architecture.');
  });

  it('clamps section headings to 80 chars and formats raw schema errors cleanly', () => {
    const over = 'A'.repeat(MAX_SECTION_HEADING_LENGTH + 15);
    const clamped = clampSectionHeading(over);
    expect(clamped.truncated).toBe(true);
    expect(clamped.value).toHaveLength(MAX_SECTION_HEADING_LENGTH);

    const friendly = formatResumeSaveError(
      new Error('sections.0.title_override: String should have at most 80 characters'),
    );
    expect(friendly).not.toContain('sections.0.title_override');
    expect(friendly).toContain('80 characters');
  });
});
