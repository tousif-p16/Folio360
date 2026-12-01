import React, { useMemo, useRef, useState } from 'react';
import { Check, Plus, Search, X } from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import {
  INTEREST_CATEGORIES,
  addCustomInterestItem,
  filterInterestsByCategoryAndQuery,
  isInterestSelected,
  toggleInterestItem,
} from './interestsCatalog';

interface InterestsSelectorProps {
  selected: string[];
  onChange: (next: string[]) => void;
  title?: string;
  helperText?: string;
}

export const InterestsSelector: React.FC<InterestsSelectorProps> = ({
  selected,
  onChange,
  title = 'Interests',
  helperText = 'Search across disciplines, pick by category, or add your own custom interests.',
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('technology');
  const [customInput, setCustomInput] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const visibleGroups = useMemo(() => {
    const effectiveCategory = searchQuery.trim() ? 'all' : activeCategory;
    return filterInterestsByCategoryAndQuery(searchQuery, effectiveCategory);
  }, [searchQuery, activeCategory]);

  const handleAddCustom = () => {
    const cleaned = customInput.trim();
    if (!cleaned) return;
    onChange(addCustomInterestItem(selected, cleaned));
    setCustomInput('');
  };

  return (
    <div className="space-y-3">
      <div>
        <span className="block font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
          {title}
        </span>
        {helperText && (
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{helperText}</p>
        )}
      </div>

      {/* Selected interests compact bar (preserves existing & custom values) */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/25 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
            Selected ({selected.length})
          </span>
        </div>
        {selected.length === 0 ? (
          <p className="mt-1.5 text-xs text-[var(--text-secondary)]">
            No interests selected yet. Search below or add your own.
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {selected.map((item) => (
              <span
                key={item}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--btn-primary-bg)] bg-[var(--btn-primary-bg)] px-3 py-1 text-xs text-[var(--btn-primary-text)]"
              >
                <span>{item}</span>
                <button
                  type="button"
                  aria-label={`Remove ${item}`}
                  onClick={() => onChange(toggleInterestItem(selected, item))}
                  className="rounded-full p-0.5 hover:opacity-80 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Searchable Multi-Select Panel */}
      <div className="rounded-xl border border-[var(--border-medium)] bg-[var(--bg-main)] p-3.5 shadow-xs space-y-3">
        {/* Search Input */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search interests across all fields (e.g., Medicine, Architecture, AI, Football)..."
              aria-label="Search interests"
              className="h-9 w-full rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] pl-9 pr-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--text-primary)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear interest search"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Categories Pills */}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setActiveCategory('all')}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                activeCategory === 'all' && !searchQuery.trim()
                  ? 'border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--bg-main)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              All Categories
            </button>
            {INTEREST_CATEGORIES.map((cat) => {
              const isSelectedCat = activeCategory === cat.id && !searchQuery.trim();
              const selectedInCatCount = cat.interests.filter((item) =>
                isInterestSelected(selected, item),
              ).length;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveCategory(cat.id);
                  }}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    isSelectedCat
                      ? 'border-[var(--text-primary)] bg-[var(--text-primary)] text-[var(--bg-main)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{cat.shortLabel}</span>
                  {selectedInCatCount > 0 && (
                    <span className="font-mono text-[10px] opacity-80">
                      ({selectedInCatCount})
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Filtered Category Interest Chips */}
          <div className="max-h-60 overflow-y-auto pr-1 space-y-3">
            {visibleGroups.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-4 text-center text-xs text-[var(--text-secondary)]">
                No predefined interest matched &ldquo;{searchQuery}&rdquo;. Add it below using
                &ldquo;Add Your Own Interest&rdquo;.
              </div>
            ) : (
              visibleGroups.map(({ category, items }) => (
                <div key={category.id}>
                  <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                    {category.label}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {items.map((tag) => {
                      const active = isInterestSelected(selected, tag);
                      return (
                        <button
                          key={`${category.id}-${tag}`}
                          type="button"
                          onClick={() => onChange(toggleInterestItem(selected, tag))}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors cursor-pointer ${
                            active
                              ? 'border-[var(--btn-primary-bg)] bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
                              : 'border-[var(--border-medium)] bg-[var(--bg-secondary)]/40 text-[var(--text-primary)] hover:border-[var(--text-primary)]'
                          }`}
                        >
                          {active && <Check className="h-3 w-3 shrink-0" />}
                          <span>{tag}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

      {/* Retained Custom Interest Input */}
      <div>
        <label className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] mb-1.5">
          Add Your Own Interest
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddCustom();
              }
            }}
            placeholder="Add any custom interest (e.g., Astrophotography, Supply Chain)..."
            aria-label="Add custom interest"
            className="h-9 max-w-sm flex-1 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--text-primary)] focus:outline-none"
          />
          <PillButton variant="secondary" size="sm" onClick={handleAddCustom}>
            <Plus className="h-3.5 w-3.5" />
            Add
          </PillButton>
        </div>
      </div>
    </div>
  );
};
