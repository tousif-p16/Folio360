import { describe, expect, it } from 'vitest';
import {
  ALL_CATALOG_INTERESTS,
  INTEREST_CATEGORIES,
  addCustomInterestItem,
  filterInterestsByCategoryAndQuery,
  isInterestSelected,
  toggleInterestItem,
} from '@/features/profile/interestsCatalog';

describe('Universal Interests Catalog & Helpers', () => {
  it('provides 12 diverse multi-disciplinary categories', () => {
    expect(INTEREST_CATEGORIES).toHaveLength(12);
    expect(ALL_CATALOG_INTERESTS.length).toBeGreaterThan(100);
    expect(ALL_CATALOG_INTERESTS).toContain('Medicine');
    expect(ALL_CATALOG_INTERESTS).toContain('Architecture');
    expect(ALL_CATALOG_INTERESTS).toContain('Public Policy');
    expect(ALL_CATALOG_INTERESTS).toContain('Football');
  });

  it('filters across categories when searching and scopes by category when idle', () => {
    const medMatches = filterInterestsByCategoryAndQuery('medicine', 'all');
    expect(medMatches.some((g) => g.category.id === 'healthcare' && g.items.includes('Medicine'))).toBe(
      true,
    );

    const designOnly = filterInterestsByCategoryAndQuery('', 'design');
    expect(designOnly).toHaveLength(1);
    expect(designOnly[0].items).toContain('Photography');
  });

  it('toggles selections and prevents case-insensitive duplicate custom interests', () => {
    let selected: string[] = ['Artificial Intelligence', 'Legacy Custom Hobby'];
    expect(isInterestSelected(selected, 'artificial intelligence')).toBe(true);

    selected = addCustomInterestItem(selected, 'artificial intelligence');
    expect(selected).toHaveLength(2);

    selected = addCustomInterestItem(selected, 'Astrophotography');
    expect(selected).toContain('Astrophotography');
    expect(selected).toContain('Legacy Custom Hobby');

    selected = toggleInterestItem(selected, 'Artificial Intelligence');
    expect(selected).not.toContain('Artificial Intelligence');
    expect(selected).toContain('Astrophotography');
  });
});
