import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  AddSkillModal,
  SKILL_CATEGORY_OPTIONS,
  SKILL_CATEGORY_PLACEHOLDERS,
} from '@/features/skills/AddSkillModal';
import type { SkillRecord } from '@/services/api/skills.service';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AddSkillModal — Category-Specific Profession-Neutral Placeholders', () => {
  it('preserves the three existing categories and provides profession-neutral placeholders for each', () => {
    expect(SKILL_CATEGORY_OPTIONS.map((o) => o.label)).toEqual([
      'Domain & Technical Expertise',
      'Tools, Software & Equipment',
      'Workplace & Soft Skills',
    ]);

    for (const placeholder of Object.values(SKILL_CATEGORY_PLACEHOLDERS)) {
      expect(placeholder).not.toMatch(/python|autocad|kubernetes|react/i);
    }
  });

  it('shows the matching placeholder for each category and updates immediately when category changes', () => {
    render(
      <AddSkillModal
        open={true}
        initialCategory="technical"
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    );

    const nameInput = screen.getByLabelText(/Skill Name/i);
    const categorySelect = screen.getByLabelText(/Category/i);

    expect(nameInput).toHaveAttribute('placeholder', SKILL_CATEGORY_PLACEHOLDERS.technical);

    fireEvent.change(categorySelect, { target: { value: 'tool' } });
    expect(nameInput).toHaveAttribute('placeholder', SKILL_CATEGORY_PLACEHOLDERS.tool);

    fireEvent.change(categorySelect, { target: { value: 'soft' } });
    expect(nameInput).toHaveAttribute('placeholder', SKILL_CATEGORY_PLACEHOLDERS.soft);

    fireEvent.change(categorySelect, { target: { value: 'technical' } });
    expect(nameInput).toHaveAttribute('placeholder', SKILL_CATEGORY_PLACEHOLDERS.technical);
  });

  it('uses category-specific placeholders when editing an existing skill and updates on category change', () => {
    const existingSkill: SkillRecord = {
      id: 'skill-1',
      name: 'Salesforce',
      category: 'tool',
      proficiency: 'Advanced',
      created_at: '2026-12-01T00:00:00Z',
    };

    render(
      <AddSkillModal
        open={true}
        editingSkill={existingSkill}
        onClose={vi.fn()}
        onCreated={vi.fn()}
        onUpdated={vi.fn()}
      />,
    );

    const nameInput = screen.getByLabelText(/Skill Name/i);
    const categorySelect = screen.getByLabelText(/Category/i);

    expect(nameInput).toHaveValue('Salesforce');
    expect(nameInput).toHaveAttribute('placeholder', SKILL_CATEGORY_PLACEHOLDERS.tool);

    fireEvent.change(categorySelect, { target: { value: 'soft' } });
    expect(nameInput).toHaveAttribute('placeholder', SKILL_CATEGORY_PLACEHOLDERS.soft);
  });
});
