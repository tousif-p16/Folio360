import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ExternalLink,
  Eye,
  EyeOff,
  ListPlus,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  Resume,
  ResumeCustomSection,
  ResumeCustomSectionItem,
  ResumeEntryItem,
  ResumeSectionType,
  ResumeTemplate,
} from '@/types/api';
import {
  type ActiveEditableTarget,
  InlineEditableText,
} from './InlineEditableText';
import { MAX_SECTION_HEADING_LENGTH, clampSectionHeading } from './resumeErrors';
import {
  type ResumeTemplateKey,
  SECTION_LABELS,
  createEmptyContent,
  makeUuid,
  resolveTemplateKey,
} from './resumeTemplates';

type EntryArrayKey =
  | 'education'
  | 'projects'
  | 'experience'
  | 'certificates'
  | 'achievements'
  | 'leadership'
  | 'publications';

interface ResumePreviewCanvasProps {
  resume: Resume;
  templates: ResumeTemplate[];
  previewRef?: React.RefObject<HTMLDivElement | null>;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  zoom?: number;
  currentPage?: number;
  editable?: boolean;
  onPageCountChange?: (pages: number) => void;
  onScrollPageChange?: (page: number) => void;
  onSelectSection?: (sectionKey: string) => void;
  onChangeResume?: (updater: (prev: Resume) => Resume) => void;
  onDeleteEntry?: (secKey: EntryArrayKey, entryId: string, label: string) => void;
  onFocusEditable?: (target: ActiveEditableTarget | null) => void;
  onTextSelectionChange?: (selected: string, target: ActiveEditableTarget) => void;
  onValidationWarning?: (message: string) => void;
  onUndoShortcut?: () => void;
  onRedoShortcut?: () => void;
}

const A4_WIDTH_PX = 794; // 210mm @ 96dpi
const A4_HEIGHT_PX = 1123; // 297mm @ 96dpi
const PAGE_GAP_PX = 24;
const PAGE_PITCH_PX = A4_HEIGHT_PX + PAGE_GAP_PX;
const PAGE_TOP_SAFE_PX = 44;
const PAGE_BOTTOM_SAFE_PX = 42;

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Smoothly scroll any resume viewport container directly to the requested A4 page sheet. */
export function scrollResumeToPage(
  scrollContainer: HTMLElement | null,
  pageNumber: number,
): void {
  if (!scrollContainer) return;
  const target = scrollContainer.querySelector<HTMLElement>(
    `[data-resume-page="${pageNumber}"]`,
  );
  if (!target) return;
  const containerRect = scrollContainer.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const offset = targetRect.top - containerRect.top + scrollContainer.scrollTop - 12;
  scrollContainer.scrollTo({
    top: Math.max(0, offset),
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

function safeHref(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.includes('@') && !trimmed.includes(' ')) return `mailto:${trimmed}`;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

function getSectionAlignment(
  resume: Resume,
  sectionKey: string,
): 'left' | 'center' | 'right' | undefined {
  if (sectionKey === 'personal') {
    return resume.personal.text_align ?? undefined;
  }
  const sec = resume.sections.find((s) => s.type === sectionKey);
  return sec?.text_align ?? undefined;
}

function getSectionListStyle(
  resume: Resume,
  sectionKey: string,
): 'disc' | 'decimal' {
  const sec = resume.sections.find((s) => s.type === sectionKey);
  return sec?.list_style === 'decimal' ? 'decimal' : 'disc';
}

const TEMPLATE_META: Record<
  ResumeTemplateKey,
  {
    rootClass: string;
    headerClass: string;
    nameClass: string;
    headlineClass: string;
    contactClass: string;
    sectionHeadingClass: string;
  }
> = {
  ats_standard: {
    rootClass: 'font-sans text-[#111827] bg-white',
    headerClass: 'text-center border-b border-[#d1d5db] pb-3 mb-4',
    nameClass: 'text-[18pt] font-bold uppercase tracking-[0.04em] text-[#111827]',
    headlineClass: 'text-[9.5pt] text-[#374151] mt-0.5',
    contactClass:
      'mt-1.5 flex flex-wrap justify-center gap-x-3 gap-y-0.5 text-[8.75pt] text-[#374151]',
    sectionHeadingClass:
      'resume-section-heading text-[9.5pt] font-bold uppercase tracking-[0.06em] text-[#111827] border-b border-[#9ca3af] pb-0.5 mb-2',
  },
  modern_split: {
    rootClass: 'font-sans text-[#0f172a] bg-white',
    headerClass: 'mb-4',
    nameClass: 'text-[19pt] font-bold tracking-tight text-white',
    headlineClass: 'text-[9.5pt] text-slate-300 mt-0.5',
    contactClass: 'mt-2 space-y-1 text-[8.5pt] text-slate-200',
    sectionHeadingClass:
      'resume-section-heading text-[9.5pt] font-bold uppercase tracking-[0.12em] text-[#1e3a8a] border-b border-[#cbd5e1] pb-0.5 mb-2',
  },
  professional_classic: {
    rootClass: 'font-serif text-[#1c1917] bg-white',
    headerClass: 'text-center border-b-2 border-[#1c1917] pb-3 mb-4',
    nameClass: 'text-[20pt] font-bold tracking-[0.02em] text-[#1c1917]',
    headlineClass: 'text-[10pt] italic text-[#44403c] mt-0.5',
    contactClass:
      'mt-1.5 flex flex-wrap justify-center gap-x-3 gap-y-0.5 text-[8.75pt] text-[#44403c]',
    sectionHeadingClass:
      'resume-section-heading text-[10pt] font-bold uppercase tracking-[0.1em] text-[#1c1917] border-b border-[#78716c] pb-0.5 mb-2',
  },
  tech_engineering: {
    rootClass: 'font-sans text-[#18181b] bg-white',
    headerClass: 'border-l-4 border-[#059669] pl-3.5 pb-1 mb-4',
    nameClass: 'text-[19pt] font-bold tracking-tight text-[#09090b]',
    headlineClass: 'font-mono text-[9pt] text-[#047857] mt-0.5',
    contactClass: 'mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[8pt] text-[#3f3f46]',
    sectionHeadingClass:
      'resume-section-heading font-mono text-[9pt] font-bold uppercase tracking-[0.12em] text-[#09090b] border-b border-[#d4d4d8] pb-0.5 mb-2',
  },
  student_fresher: {
    rootClass: 'font-sans text-[#0f172a] bg-white',
    headerClass: 'rounded-md bg-[#f1f5f9] px-4 py-3 mb-4',
    nameClass: 'text-[18.5pt] font-bold text-[#0f172a]',
    headlineClass: 'text-[9.5pt] text-[#334155] mt-0.5',
    contactClass: 'mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[8.5pt] text-[#475569]',
    sectionHeadingClass:
      'resume-section-heading text-[9.5pt] font-bold uppercase tracking-[0.08em] text-[#1e40af] border-b-2 border-[#1e40af]/30 pb-0.5 mb-2',
  },
  executive_profile: {
    rootClass: 'font-serif text-[#171717] bg-white',
    headerClass: 'border-b-4 border-[#171717] pb-3 mb-4',
    nameClass: 'text-[21pt] font-bold tracking-tight text-[#171717]',
    headlineClass: 'text-[10.5pt] font-sans font-medium text-[#404040] mt-0.5',
    contactClass:
      'mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 font-sans text-[8.5pt] text-[#525252]',
    sectionHeadingClass:
      'resume-section-heading font-sans text-[9.5pt] font-bold uppercase tracking-[0.14em] text-[#171717] border-b border-[#a3a3a3] pb-0.5 mb-2.5',
  },
};

export const ResumePreviewCanvas: React.FC<ResumePreviewCanvasProps> = ({
  resume,
  templates,
  previewRef,
  scrollContainerRef,
  zoom = 100,
  currentPage = 1,
  editable = false,
  onPageCountChange,
  onScrollPageChange,
  onSelectSection,
  onChangeResume,
  onDeleteEntry,
  onFocusEditable,
  onTextSelectionChange,
  onValidationWarning,
  onUndoShortcut,
  onRedoShortcut,
}) => {
  const templateKey = resolveTemplateKey(resume.template_id, templates);
  const meta = TEMPLATE_META[templateKey];
  const p = resume.personal;
  const content = resume.content;
  const outerRef = useRef<HTMLDivElement | null>(null);
  const internalSheetRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [pageCount, setPageCount] = useState<number>(1);
  const [autoFocusKey, setAutoFocusKey] = useState<string | null>(null);
  const [inlineSkillDraft, setInlineSkillDraft] = useState('');
  const [addingSkillInline, setAddingSkillInline] = useState(false);

  const setSheetRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalSheetRef.current = node;
      if (previewRef) {
        (previewRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [previewRef],
  );

  useEffect(() => {
    const outer = outerRef.current;
    if (!outer || typeof ResizeObserver === 'undefined') return;
    const updateWidth = () => setContainerWidth(outer.clientWidth);
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(outer);
    return () => ro.disconnect();
  }, []);

  const requestedScale = zoom / 100;
  const maxFitScale =
    containerWidth > 0 ? Math.max(0.35, containerWidth / A4_WIDTH_PX) : requestedScale;
  const scale = Math.min(requestedScale, maxFitScale);

  const recomputePagination = useCallback(() => {
    const node = internalSheetRef.current;
    if (!node) return;

    // 1. Reset previously applied break spacers so measurements reflect true content flow
    const pushed = node.querySelectorAll<HTMLElement>('[data-page-pushed="true"]');
    pushed.forEach((el) => {
      el.style.marginTop = '';
      el.removeAttribute('data-page-pushed');
    });

    const nodeRect = node.getBoundingClientRect();
    const invScale = node.offsetHeight > 0 && nodeRect.height > 0 ? node.offsetHeight / nodeRect.height : 1;

    // Measure atomic flow items top-to-bottom and push any item crossing a page break onto next page
    const candidates = Array.from(
      node.querySelectorAll<HTMLElement>('.resume-section-heading, .resume-entry, .resume-entry li'),
    );

    for (const el of candidates) {
      // Skip child <li> if whole .resume-entry fits on a single page (< ~700px tall)
      const rect = el.getBoundingClientRect();
      const topUnscaled = (rect.top - nodeRect.top) * invScale;
      const heightUnscaled = rect.height * invScale;
      if (heightUnscaled <= 0) continue;

      if (el.classList.contains('resume-entry') && heightUnscaled > A4_HEIGHT_PX - 140) {
        // Long entry spanning >1 page: let individual <li> items paginate smoothly instead of moving whole block
        continue;
      }

      const pageIndex = Math.max(0, Math.floor(topUnscaled / PAGE_PITCH_PX));
      const pageBottomSafe = pageIndex * PAGE_PITCH_PX + A4_HEIGHT_PX - PAGE_BOTTOM_SAFE_PX;
      const bottomUnscaled = topUnscaled + heightUnscaled;

      if (topUnscaled < pageBottomSafe && bottomUnscaled > pageBottomSafe) {
        const nextPageTop = (pageIndex + 1) * PAGE_PITCH_PX + PAGE_TOP_SAFE_PX;
        const delta = Math.max(0, Math.ceil(nextPageTop - topUnscaled));
        if (delta > 0 && delta < PAGE_PITCH_PX) {
          el.style.marginTop = `${delta}px`;
          el.setAttribute('data-page-pushed', 'true');
        }
      }
    }

    // Re-measure full content bottom cleanly
    let maxBottom = 0;
    const afterRect = node.getBoundingClientRect();
    const flowNodes = node.querySelectorAll<HTMLElement>('header, section');
    flowNodes.forEach((sec) => {
      const r = sec.getBoundingClientRect();
      const b = (r.bottom - afterRect.top) * invScale;
      if (b > maxBottom) maxBottom = b;
    });
    const effectiveHeight = Math.max(A4_HEIGHT_PX, maxBottom + 32);
    const pages = Math.max(
      1,
      Math.ceil((effectiveHeight + PAGE_GAP_PX) / PAGE_PITCH_PX),
    );
    setPageCount((prev) => (prev !== pages ? pages : prev));
    onPageCountChange?.(pages);
  }, [onPageCountChange]);

  useLayoutEffect(() => {
    recomputePagination();
  }, [resume, zoom, templateKey, containerWidth, recomputePagination]);

  useEffect(() => {
    const node = internalSheetRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(recomputePagination);
    });
    ro.observe(node);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [recomputePagination]);

  // Track visible page naturally while scrolling
  useEffect(() => {
    const scrollEl = scrollContainerRef?.current;
    if (!scrollEl || !onScrollPageChange) return;
    const handleScroll = () => {
      const sRect = scrollEl.getBoundingClientRect();
      const triggerY = sRect.top + Math.min(260, sRect.height * 0.35);
      const pageEls = scrollEl.querySelectorAll<HTMLElement>('[data-resume-page]');
      let bestPage = 1;
      for (const pageEl of Array.from(pageEls)) {
        const pRect = pageEl.getBoundingClientRect();
        if (pRect.top <= triggerY) {
          bestPage = Number(pageEl.dataset.resumePage || '1') || 1;
        }
      }
      onScrollPageChange(bestPage);
    };
    scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    return () => scrollEl.removeEventListener('scroll', handleScroll);
  }, [scrollContainerRef, onScrollPageChange, pageCount]);

  const mutateResume = (updater: (prev: Resume) => Resume) => {
    onChangeResume?.(updater);
  };

  const updatePersonalField = (field: string, value: string) => {
    mutateResume((prev) => ({
      ...prev,
      personal: {
        ...prev.personal,
        [field]: value,
      },
    }));
  };

  const updateSectionHeading = (secType: ResumeSectionType, title: string) => {
    const { value, truncated } = clampSectionHeading(title);
    if (truncated) {
      onValidationWarning?.(
        `Section headings are limited to ${MAX_SECTION_HEADING_LENGTH} characters.`,
      );
    }
    mutateResume((prev) => ({
      ...prev,
      sections: prev.sections.map((s) =>
        s.type === secType ? { ...s, title_override: value || null } : s,
      ),
    }));
  };

  const moveSectionOrder = (secType: ResumeSectionType, delta: -1 | 1) => {
    mutateResume((prev) => {
      const sorted = [...prev.sections].sort((a, b) => a.order - b.order);
      const idx = sorted.findIndex((s) => s.type === secType);
      const next = idx + delta;
      if (idx === -1 || next < 0 || next >= sorted.length) return prev;
      [sorted[idx], sorted[next]] = [sorted[next], sorted[idx]];
      return {
        ...prev,
        sections: sorted.map((s, order) => ({ ...s, order })),
      };
    });
  };

  const setSectionEnabled = (secType: ResumeSectionType, enabled: boolean) => {
    mutateResume((prev) => ({
      ...prev,
      sections: prev.sections.map((s) => (s.type === secType ? { ...s, enabled } : s)),
    }));
  };

  const updateEntryField = (
    secKey: EntryArrayKey,
    entryId: string,
    patch: Partial<ResumeEntryItem>,
  ) => {
    mutateResume((prev) => {
      const curr = prev.content ?? createEmptyContent();
      return {
        ...prev,
        content: {
          ...curr,
          [secKey]: (curr[secKey] ?? []).map((item) =>
            item.id === entryId ? { ...item, ...patch } : item,
          ),
        },
      };
    });
  };

  const addEntryToSection = (secKey: EntryArrayKey) => {
    const defaults: Record<EntryArrayKey, { title: string; subtitle: string }> = {
      education: { title: 'Degree / Program', subtitle: 'Institution Name' },
      projects: { title: 'Project Title', subtitle: 'Role or Tech Stack' },
      experience: { title: 'Role Title', subtitle: 'Company Name' },
      certificates: { title: 'Certificate Name', subtitle: 'Issuing Organization' },
      achievements: { title: 'Achievement Title', subtitle: 'Organization / Event' },
      leadership: { title: 'Leadership Role', subtitle: 'Organization / Club' },
      publications: { title: 'Publication Title', subtitle: 'Journal / Conference' },
    };
    const newId = makeUuid();
    const newEntry: ResumeEntryItem = {
      id: newId,
      title: defaults[secKey].title,
      subtitle: defaults[secKey].subtitle,
      location: '',
      start_date: '',
      end_date: '',
      is_current: false,
      grade_or_score: '',
      url: '',
      tags: [],
      description: '',
      bullets: secKey === 'projects' || secKey === 'experience' ? ['Key contribution or outcome'] : [],
    };
    mutateResume((prev) => {
      const curr = prev.content ?? createEmptyContent();
      return {
        ...prev,
        content: {
          ...curr,
          [secKey]: [...(curr[secKey] ?? []), newEntry],
        },
        sections: prev.sections.map((s) =>
          s.type === secKey ? { ...s, enabled: true } : s,
        ),
      };
    });
    setAutoFocusKey(`${secKey}:${newId}:title`);
  };

  const moveEntryOrder = (secKey: EntryArrayKey, idx: number, delta: -1 | 1) => {
    mutateResume((prev) => {
      const curr = prev.content ?? createEmptyContent();
      const list = [...(curr[secKey] ?? [])];
      const target = idx + delta;
      if (target < 0 || target >= list.length) return prev;
      [list[idx], list[target]] = [list[target], list[idx]];
      return {
        ...prev,
        content: {
          ...curr,
          [secKey]: list,
        },
      };
    });
  };

  const handleRemoveEntry = (secKey: EntryArrayKey, entry: ResumeEntryItem) => {
    if (onDeleteEntry) {
      onDeleteEntry(secKey, entry.id, entry.title);
      return;
    }
    mutateResume((prev) => {
      const curr = prev.content ?? createEmptyContent();
      return {
        ...prev,
        content: {
          ...curr,
          [secKey]: (curr[secKey] ?? []).filter((e) => e.id !== entry.id),
        },
      };
    });
  };

  const commitInlineSkillAdd = () => {
    const trimmed = inlineSkillDraft.trim();
    setInlineSkillDraft('');
    setAddingSkillInline(false);
    if (!trimmed) return;
    const currentSkills = content?.skills ?? [];
    if (currentSkills.some((s) => s.name.toLowerCase() === trimmed.toLowerCase())) return;
    mutateResume((prev) => ({
      ...prev,
      content: {
        ...(prev.content ?? createEmptyContent()),
        skills: [...(prev.content?.skills ?? []), { id: makeUuid(), name: trimmed, category: 'technical' }],
      },
    }));
  };

  const addCustomSectionInline = () => {
    const newSec: ResumeCustomSection = {
      id: makeUuid(),
      title: 'Additional Section',
      enabled: true,
      order: 10 + (resume.custom_sections?.length ?? 0),
      items: [
        {
          id: makeUuid(),
          title: 'Entry Title',
          subtitle: '',
          date: '',
          url: '',
          description: '',
          bullets: [],
        },
      ],
    };
    mutateResume((prev) => ({
      ...prev,
      custom_sections: [...(prev.custom_sections ?? []), newSec],
    }));
  };

  interface ContactChipItem {
    key: 'email' | 'phone' | 'location' | 'linkedin' | 'github' | 'website';
    value: string;
    href: string | null;
    placeholder: string;
  }

  const contactItems: ContactChipItem[] = [];
  if (p.show_email && (p.email || editable)) {
    contactItems.push({
      key: 'email',
      value: p.email ?? '',
      href: p.email ? `mailto:${p.email.trim()}` : null,
      placeholder: 'Add email',
    });
  }
  if (p.show_phone && (p.phone || editable)) {
    contactItems.push({
      key: 'phone',
      value: p.phone ?? '',
      href: p.phone ? `tel:${p.phone.trim()}` : null,
      placeholder: 'Add phone',
    });
  }
  if (p.show_location && (p.location || editable)) {
    contactItems.push({
      key: 'location',
      value: p.location ?? '',
      href: null,
      placeholder: 'Add city',
    });
  }
  if (p.show_links.includes('linkedin') && (p.linkedin || editable)) {
    contactItems.push({
      key: 'linkedin',
      value: p.linkedin ?? '',
      href: safeHref(p.linkedin),
      placeholder: 'LinkedIn URL',
    });
  }
  if (p.show_links.includes('github') && (p.github || editable)) {
    contactItems.push({
      key: 'github',
      value: p.github ?? '',
      href: safeHref(p.github),
      placeholder: 'GitHub URL',
    });
  }
  if (p.show_links.includes('website') && (p.website || editable)) {
    contactItems.push({
      key: 'website',
      value: p.website ?? '',
      href: safeHref(p.website),
      placeholder: 'Portfolio URL',
    });
  }

  const visibleContactItems = editable
    ? contactItems.filter((item) => item.value.trim() || item.key === 'email' || item.key === 'phone' || item.key === 'location')
    : contactItems.filter((item) => Boolean(item.value.trim()));

  const renderSectionToolbar = (
    secType: ResumeSectionType,
    secIdx: number,
    totalSections: number,
    onAdd?: () => void,
    addLabel = 'Add',
  ) => {
    if (!editable) return null;
    return (
      <div className="no-print-control opacity-0 group-hover/section:opacity-100 group-focus-within/section:opacity-100 transition-opacity flex items-center gap-0.5 rounded-md border border-[#d1d5db] bg-white/95 px-1 py-0.5 text-[10px] font-sans text-[#374151] shadow-xs">
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            title={`${addLabel} entry`}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium text-[#111827] hover:bg-[#f3f4f6] cursor-pointer"
          >
            <Plus className="h-2.5 w-2.5" />
            {addLabel}
          </button>
        )}
        <button
          type="button"
          disabled={secIdx <= 0}
          onClick={() => moveSectionOrder(secType, -1)}
          title="Move section up"
          className="rounded p-0.5 hover:bg-[#f3f4f6] disabled:opacity-30 cursor-pointer"
        >
          <ArrowUp className="h-2.5 w-2.5" />
        </button>
        <button
          type="button"
          disabled={secIdx >= totalSections - 1}
          onClick={() => moveSectionOrder(secType, 1)}
          title="Move section down"
          className="rounded p-0.5 hover:bg-[#f3f4f6] disabled:opacity-30 cursor-pointer"
        >
          <ArrowDown className="h-2.5 w-2.5" />
        </button>
        <button
          type="button"
          onClick={() => setSectionEnabled(secType, false)}
          title="Hide section"
          className="rounded p-0.5 hover:bg-[#f3f4f6] cursor-pointer"
        >
          <EyeOff className="h-2.5 w-2.5" />
        </button>
      </div>
    );
  };

  const renderEntryList = (entries: ResumeEntryItem[], secKey: EntryArrayKey) => {
    const listStyle = getSectionListStyle(resume, secKey);
    const ListTag = listStyle === 'decimal' ? 'ol' : 'ul';
    const listClass =
      listStyle === 'decimal'
        ? 'mt-1 list-decimal pl-4.5 space-y-0.5 text-[9.25pt] leading-[1.42] text-[#1f2937]'
        : 'mt-1 list-disc pl-4.5 space-y-0.5 text-[9.25pt] leading-[1.42] text-[#1f2937]';

    return (
      <div className="space-y-2.5">
        {entries.map((entry, entryIdx) => {
          const linkUrl = safeHref(entry.url);
          const hasEnd = entry.is_current || Boolean(entry.end_date?.trim());
          return (
            <div
              key={entry.id}
              className={`resume-entry group/entry relative rounded-xs ${
                editable ? 'hover:bg-black/[0.015] px-1 -mx-1 transition-colors' : ''
              }`}
            >
              {editable && (
                <div className="no-print-control opacity-0 group-hover/entry:opacity-100 group-focus-within/entry:opacity-100 transition-opacity absolute right-0 -top-2.5 z-10 flex items-center gap-0.5 rounded-md border border-[#d1d5db] bg-white/95 px-1 py-0.5 text-[10px] font-sans text-[#374151] shadow-xs">
                  <button
                    type="button"
                    title="Add bullet point"
                    onClick={() => {
                      const nextIdx = entry.bullets.length;
                      updateEntryField(secKey, entry.id, {
                        bullets: [...entry.bullets, 'New bullet point'],
                      });
                      setAutoFocusKey(`${secKey}:${entry.id}:bullet:${nextIdx}`);
                    }}
                    className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-[#f3f4f6] cursor-pointer"
                  >
                    <ListPlus className="h-2.5 w-2.5" />
                    Bullet
                  </button>
                  <button
                    type="button"
                    disabled={entryIdx <= 0}
                    title="Move entry up"
                    onClick={() => moveEntryOrder(secKey, entryIdx, -1)}
                    className="rounded p-0.5 hover:bg-[#f3f4f6] disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="h-2.5 w-2.5" />
                  </button>
                  <button
                    type="button"
                    disabled={entryIdx >= entries.length - 1}
                    title="Move entry down"
                    onClick={() => moveEntryOrder(secKey, entryIdx, 1)}
                    className="rounded p-0.5 hover:bg-[#f3f4f6] disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="h-2.5 w-2.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete entry"
                    onClick={() => handleRemoveEntry(secKey, entry)}
                    className="rounded p-0.5 text-red-600 hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              )}

              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0 text-[10pt] leading-snug">
                  <InlineEditableText
                    value={entry.title}
                    editable={editable}
                    allowFormatting
                    placeholder="Title"
                    fieldKey={`${secKey}:${entry.id}:title`}
                    sectionKey={secKey}
                    entryId={entry.id}
                    autoFocusKey={autoFocusKey}
                    className="font-semibold text-[#111827]"
                    onChange={(next) =>
                      updateEntryField(secKey, entry.id, { title: next || 'Untitled' })
                    }
                    onFocusTarget={onFocusEditable}
                    onTextSelectionChange={onTextSelectionChange}
                  />
                  {(entry.subtitle || editable) && (
                    <span
                      className={`${
                        !entry.subtitle?.trim() ? 'no-print-control ' : ''
                      }${
                        templateKey === 'professional_classic'
                          ? 'italic text-[#374151]'
                          : 'text-[#374151]'
                      }`}
                    >
                      {' '}
                      —{' '}
                      <InlineEditableText
                        value={entry.subtitle ?? ''}
                        editable={editable}
                        placeholder="Subtitle / Org"
                        fieldKey={`${secKey}:${entry.id}:subtitle`}
                        sectionKey={secKey}
                        entryId={entry.id}
                        onChange={(next) =>
                          updateEntryField(secKey, entry.id, { subtitle: next })
                        }
                        onFocusTarget={onFocusEditable}
                        onTextSelectionChange={onTextSelectionChange}
                      />
                    </span>
                  )}
                  {(entry.location || editable) && (
                    <span
                      className={`${
                        !entry.location?.trim() ? 'no-print-control ' : ''
                      }text-[8.75pt] text-[#4b5563]`}
                    >
                      {' '}
                      ·{' '}
                      <InlineEditableText
                        value={entry.location ?? ''}
                        editable={editable}
                        placeholder="Location"
                        fieldKey={`${secKey}:${entry.id}:location`}
                        sectionKey={secKey}
                        entryId={entry.id}
                        onChange={(next) =>
                          updateEntryField(secKey, entry.id, { location: next })
                        }
                        onFocusTarget={onFocusEditable}
                        onTextSelectionChange={onTextSelectionChange}
                      />
                    </span>
                  )}
                </div>

                <div className="shrink-0 text-right text-[8.75pt] text-[#374151]">
                  {(entry.start_date?.trim() || hasEnd || editable) && (
                    <div
                      className={
                        !entry.start_date?.trim() && !hasEnd ? 'no-print-control' : ''
                      }
                    >
                      <InlineEditableText
                        value={entry.start_date ?? ''}
                        editable={editable}
                        placeholder="Start"
                        fieldKey={`${secKey}:${entry.id}:start_date`}
                        sectionKey={secKey}
                        entryId={entry.id}
                        onChange={(next) =>
                          updateEntryField(secKey, entry.id, { start_date: next })
                        }
                        onFocusTarget={onFocusEditable}
                      />
                      {(hasEnd || editable) && (
                        <>
                          {' '}
                          –{' '}
                          {entry.is_current ? (
                            <span>Present</span>
                          ) : (
                            <InlineEditableText
                              value={entry.end_date ?? ''}
                              editable={editable}
                              placeholder="End"
                              fieldKey={`${secKey}:${entry.id}:end_date`}
                              sectionKey={secKey}
                              entryId={entry.id}
                              onChange={(next) =>
                                updateEntryField(secKey, entry.id, { end_date: next })
                              }
                              onFocusTarget={onFocusEditable}
                            />
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {(entry.grade_or_score || (editable && secKey === 'education')) && (
                    <div
                      className={`font-medium text-[#111827] ${
                        !entry.grade_or_score?.trim() ? 'no-print-control' : ''
                      }`}
                    >
                      <InlineEditableText
                        value={entry.grade_or_score ?? ''}
                        editable={editable}
                        placeholder="Grade / Honors"
                        fieldKey={`${secKey}:${entry.id}:grade`}
                        sectionKey={secKey}
                        entryId={entry.id}
                        onChange={(next) =>
                          updateEntryField(secKey, entry.id, { grade_or_score: next })
                        }
                        onFocusTarget={onFocusEditable}
                      />
                    </div>
                  )}
                </div>
              </div>

              {((entry.tags && entry.tags.length > 0) || (editable && secKey === 'projects')) && (
                <div
                  className={`${
                    !entry.tags?.length ? 'no-print-control ' : ''
                  }${
                    templateKey === 'tech_engineering'
                      ? 'mt-0.5 font-mono text-[8pt] text-[#047857]'
                      : 'mt-0.5 text-[8.25pt] text-[#4b5563]'
                  }`}
                >
                  <InlineEditableText
                    value={(entry.tags ?? []).join(' · ')}
                    editable={editable}
                    placeholder="Add tech tags (comma or · separated)"
                    fieldKey={`${secKey}:${entry.id}:tags`}
                    sectionKey={secKey}
                    entryId={entry.id}
                    onChange={(next) =>
                      updateEntryField(secKey, entry.id, {
                        tags: next
                          .split(/[·,]/)
                          .map((t) => t.trim())
                          .filter(Boolean),
                      })
                    }
                    onFocusTarget={onFocusEditable}
                  />
                </div>
              )}

              {(entry.description || editable) && (
                <InlineEditableText
                  as="p"
                  value={entry.description ?? ''}
                  editable={editable}
                  multiline
                  allowFormatting
                  placeholder="Click to add description..."
                  fieldKey={`${secKey}:${entry.id}:description`}
                  sectionKey={secKey}
                  entryId={entry.id}
                  className={`mt-0.5 text-[9.25pt] leading-[1.45] text-[#1f2937] whitespace-pre-line ${
                    !entry.description?.trim() ? 'no-print-control' : ''
                  }`}
                  onChange={(next) =>
                    updateEntryField(secKey, entry.id, { description: next })
                  }
                  onFocusTarget={onFocusEditable}
                  onTextSelectionChange={onTextSelectionChange}
                />
              )}

              {entry.bullets && entry.bullets.length > 0 && (
                <ListTag className={listClass}>
                  {entry.bullets.map((b, bIdx) => (
                    <li key={`${entry.id}-b-${bIdx}`}>
                      <InlineEditableText
                        value={b}
                        editable={editable}
                        allowFormatting
                        placeholder="Bullet point..."
                        fieldKey={`${secKey}:${entry.id}:bullet:${bIdx}`}
                        sectionKey={secKey}
                        entryId={entry.id}
                        autoFocusKey={autoFocusKey}
                        className="inline-block min-w-[60px]"
                        onChange={(next) => {
                          const updated = [...entry.bullets];
                          updated[bIdx] = next;
                          updateEntryField(secKey, entry.id, { bullets: updated });
                        }}
                        onEnterNewItem={() => {
                          const updated = [...entry.bullets];
                          updated.splice(bIdx + 1, 0, '');
                          updateEntryField(secKey, entry.id, { bullets: updated });
                          setAutoFocusKey(`${secKey}:${entry.id}:bullet:${bIdx + 1}`);
                        }}
                        onBackspaceEmpty={() => {
                          const updated = entry.bullets.filter((_, idx) => idx !== bIdx);
                          updateEntryField(secKey, entry.id, { bullets: updated });
                          if (bIdx > 0) {
                            setAutoFocusKey(`${secKey}:${entry.id}:bullet:${bIdx - 1}`);
                          }
                        }}
                        onFocusTarget={onFocusEditable}
                        onTextSelectionChange={onTextSelectionChange}
                      />
                    </li>
                  ))}
                </ListTag>
              )}

              {(linkUrl || (editable && (secKey === 'projects' || secKey === 'certificates' || secKey === 'publications'))) && (
                <div
                  className={`mt-0.5 flex items-center gap-1 text-[8.25pt] text-[#1d4ed8] ${
                    !linkUrl ? 'no-print-control' : ''
                  }`}
                >
                  {editable ? (
                    <>
                      <InlineEditableText
                        value={entry.url ?? ''}
                        editable
                        placeholder="Add URL (https://...)"
                        fieldKey={`${secKey}:${entry.id}:url`}
                        sectionKey={secKey}
                        entryId={entry.id}
                        className="underline"
                        onChange={(next) => updateEntryField(secKey, entry.id, { url: next })}
                        onFocusTarget={onFocusEditable}
                      />
                      {linkUrl && (
                        <a
                          href={linkUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open link in new tab"
                          className="no-print-control opacity-60 hover:opacity-100"
                        >
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </>
                  ) : (
                    linkUrl && (
                      <a href={linkUrl} target="_blank" rel="noopener noreferrer" className="underline">
                        {entry.url}
                      </a>
                    )
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const clickableSectionClass =
    !editable && onSelectSection
      ? 'cursor-pointer rounded-xs transition-colors hover:bg-black/[0.025]'
      : '';

  const sortedSections = [...resume.sections].sort((a, b) => a.order - b.order);

  const renderSectionNode = (sec: Resume['sections'][number], secIdx: number) => {
    if (!sec.enabled) return null;
    const heading = sec.title_override?.trim() || SECTION_LABELS[sec.type];
    const align = getSectionAlignment(resume, sec.type);

    const renderHeadingRow = (onAdd?: () => void, addLabel?: string) => (
      <div className="relative flex items-center justify-between gap-2">
        <div className="flex-1 min-w-0">
          {editable ? (
            <h2 className={meta.sectionHeadingClass}>
              <InlineEditableText
                value={heading}
                editable
                maxLength={MAX_SECTION_HEADING_LENGTH}
                placeholder={SECTION_LABELS[sec.type]}
                fieldKey={`section:${sec.type}:heading`}
                sectionKey={sec.type}
                onChange={(next) => updateSectionHeading(sec.type, next)}
                onFocusTarget={onFocusEditable}
                onValidationWarning={onValidationWarning}
                onUndoShortcut={onUndoShortcut}
                onRedoShortcut={onRedoShortcut}
              />
            </h2>
          ) : (
            <h2 className={meta.sectionHeadingClass}>{heading}</h2>
          )}
        </div>
        {renderSectionToolbar(sec.type, secIdx, sortedSections.length, onAdd, addLabel)}
      </div>
    );

    if (sec.type === 'summary' && (resume.summary?.trim() || editable)) {
      return (
        <section
          key="summary"
          onClick={() => !editable && onSelectSection?.('summary')}
          style={{ textAlign: align }}
          className={`group/section relative mb-3.5 ${clickableSectionClass} ${
            !resume.summary?.trim() ? 'no-print-control' : ''
          }`}
        >
          {renderHeadingRow()}
          <InlineEditableText
            as="p"
            value={resume.summary ?? ''}
            editable={editable}
            multiline
            allowFormatting
            placeholder="Click to write your professional summary..."
            fieldKey="summary"
            sectionKey="summary"
            className="text-[9.25pt] leading-[1.48] text-[#1f2937] whitespace-pre-line block w-full"
            onChange={(next) => mutateResume((prev) => ({ ...prev, summary: next }))}
            onFocusTarget={onFocusEditable}
            onTextSelectionChange={onTextSelectionChange}
          />
        </section>
      );
    }

    if (sec.type === 'skills' && ((content?.skills.length ?? 0) > 0 || editable)) {
      const skillsList = content?.skills ?? [];
      return (
        <section
          key="skills"
          onClick={() => !editable && onSelectSection?.('skills')}
          style={{ textAlign: align }}
          className={`group/section relative mb-3.5 ${clickableSectionClass} ${
            skillsList.length === 0 ? 'no-print-control' : ''
          }`}
        >
          {renderHeadingRow(() => setAddingSkillInline(true), 'Skill')}
          {templateKey === 'tech_engineering' ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {skillsList.map((s) => (
                <span
                  key={s.id}
                  className="group/skill inline-flex items-center gap-1 rounded border border-[#d4d4d8] bg-[#f4f4f5] px-1.5 py-0.5 font-mono text-[8pt] text-[#18181b]"
                >
                  <InlineEditableText
                    value={s.name}
                    editable={editable}
                    fieldKey={`skills:${s.id}`}
                    sectionKey="skills"
                    onChange={(next) => {
                      const cleaned = next.trim();
                      if (!cleaned) return;
                      mutateResume((prev) => ({
                        ...prev,
                        content: {
                          ...(prev.content ?? createEmptyContent()),
                          skills: (prev.content?.skills ?? []).map((sk) =>
                            sk.id === s.id ? { ...sk, name: cleaned } : sk,
                          ),
                        },
                      }));
                    }}
                    onFocusTarget={onFocusEditable}
                  />
                  {editable && (
                    <button
                      type="button"
                      aria-label={`Remove ${s.name}`}
                      onClick={() =>
                        mutateResume((prev) => ({
                          ...prev,
                          content: {
                            ...(prev.content ?? createEmptyContent()),
                            skills: (prev.content?.skills ?? []).filter((sk) => sk.id !== s.id),
                          },
                        }))
                      }
                      className="no-print-control hidden group-hover/skill:inline text-[#71717a] hover:text-red-600 cursor-pointer"
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-[9.25pt] leading-[1.5] text-[#1f2937]">
              {skillsList.length === 0 && editable && (
                <span className="no-print-control italic text-[#9ca3af]">
                  Click + Skill above to add skills directly...
                </span>
              )}
              {skillsList.map((s, idx) => (
                <React.Fragment key={s.id}>
                  {idx > 0 ? ', ' : ''}
                  <span className="group/skill inline-flex items-center gap-0.5">
                    <InlineEditableText
                      value={s.name}
                      editable={editable}
                      fieldKey={`skills:${s.id}`}
                      sectionKey="skills"
                      onChange={(next) => {
                        const cleaned = next.trim();
                        if (!cleaned) return;
                        mutateResume((prev) => ({
                          ...prev,
                          content: {
                            ...(prev.content ?? createEmptyContent()),
                            skills: (prev.content?.skills ?? []).map((sk) =>
                              sk.id === s.id ? { ...sk, name: cleaned } : sk,
                            ),
                          },
                        }));
                      }}
                      onFocusTarget={onFocusEditable}
                    />
                    {editable && (
                      <button
                        type="button"
                        aria-label={`Remove ${s.name}`}
                        onClick={() =>
                          mutateResume((prev) => ({
                            ...prev,
                            content: {
                              ...(prev.content ?? createEmptyContent()),
                              skills: (prev.content?.skills ?? []).filter((sk) => sk.id !== s.id),
                            },
                          }))
                        }
                        className="no-print-control opacity-0 group-hover/skill:opacity-100 text-[10px] text-red-600 hover:font-bold cursor-pointer"
                      >
                        ×
                      </button>
                    )}
                  </span>
                </React.Fragment>
              ))}
            </p>
          )}
          {editable && addingSkillInline && (
            <div className="no-print-control mt-1.5 flex items-center gap-1.5 font-sans">
              <input
                type="text"
                autoFocus
                value={inlineSkillDraft}
                onChange={(e) => setInlineSkillDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitInlineSkillAdd();
                  } else if (e.key === 'Escape') {
                    setInlineSkillDraft('');
                    setAddingSkillInline(false);
                  }
                }}
                onBlur={commitInlineSkillAdd}
                placeholder="Type skill and press Enter..."
                className="h-6 rounded border border-[#9ca3af] bg-white px-2 text-[11px] text-[#111827] focus:outline-none"
              />
            </div>
          )}
        </section>
      );
    }

    if (
      sec.type === 'education' ||
      sec.type === 'projects' ||
      sec.type === 'experience' ||
      sec.type === 'certificates' ||
      sec.type === 'achievements' ||
      sec.type === 'leadership' ||
      sec.type === 'publications'
    ) {
      const entries = content?.[sec.type] ?? [];
      if (entries.length === 0 && !editable) return null;
      return (
        <section
          key={sec.type}
          onClick={() => !editable && onSelectSection?.(sec.type)}
          style={{ textAlign: align }}
          className={`group/section relative mb-3.5 ${clickableSectionClass} ${
            entries.length === 0 ? 'no-print-control' : ''
          }`}
        >
          {renderHeadingRow(() => addEntryToSection(sec.type as EntryArrayKey), 'Add')}
          {entries.length === 0 && editable ? (
            <p className="text-[8.75pt] italic text-[#9ca3af]">
              No {heading.toLowerCase()} entries yet. Click + Add above to insert one directly.
            </p>
          ) : (
            renderEntryList(entries, sec.type)
          )}
        </section>
      );
    }

    return null;
  };

  const customNodes = [...(resume.custom_sections ?? [])]
    .sort((a, b) => a.order - b.order)
    .filter((c) => c.enabled && (c.items.length > 0 || editable))
    .map((csec) => (
      <section
        key={`custom-${csec.id}`}
        className={`group/section relative mb-3.5 ${csec.items.length === 0 ? 'no-print-control' : ''}`}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className={`${meta.sectionHeadingClass} flex-1`}>
            <InlineEditableText
              value={csec.title}
              editable={editable}
              placeholder="Custom Section"
              fieldKey={`custom:${csec.id}:title`}
              sectionKey={`custom:${csec.id}`}
              onChange={(next) =>
                mutateResume((prev) => ({
                  ...prev,
                  custom_sections: (prev.custom_sections ?? []).map((c) =>
                    c.id === csec.id ? { ...c, title: next || 'Custom Section' } : c,
                  ),
                }))
              }
              onFocusTarget={onFocusEditable}
            />
          </h2>
          {editable && (
            <div className="no-print-control opacity-0 group-hover/section:opacity-100 flex items-center gap-1 rounded-md border border-[#d1d5db] bg-white/95 px-1 py-0.5 text-[10px] font-sans text-[#374151] shadow-xs">
              <button
                type="button"
                onClick={() => {
                  const newItem: ResumeCustomSectionItem = {
                    id: makeUuid(),
                    title: 'New Entry',
                    subtitle: '',
                    date: '',
                    url: '',
                    description: '',
                    bullets: [],
                  };
                  mutateResume((prev) => ({
                    ...prev,
                    custom_sections: (prev.custom_sections ?? []).map((c) =>
                      c.id === csec.id ? { ...c, items: [...c.items, newItem] } : c,
                    ),
                  }));
                }}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-[#f3f4f6] cursor-pointer"
              >
                <Plus className="h-2.5 w-2.5" />
                Add
              </button>
              <button
                type="button"
                onClick={() =>
                  mutateResume((prev) => ({
                    ...prev,
                    custom_sections: (prev.custom_sections ?? []).filter((c) => c.id !== csec.id),
                  }))
                }
                title="Remove custom section"
                className="rounded p-0.5 text-red-600 hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </div>
          )}
        </div>
        <div className="space-y-2.5">
          {csec.items.map((item) => (
            <div key={item.id} className="resume-entry group/entry relative">
              {editable && (
                <button
                  type="button"
                  title="Delete custom entry"
                  onClick={() =>
                    mutateResume((prev) => ({
                      ...prev,
                      custom_sections: (prev.custom_sections ?? []).map((c) =>
                        c.id === csec.id
                          ? { ...c, items: c.items.filter((it) => it.id !== item.id) }
                          : c,
                      ),
                    }))
                  }
                  className="no-print-control opacity-0 group-hover/entry:opacity-100 absolute right-0 -top-2 rounded border border-[#d1d5db] bg-white px-1 py-0.5 text-[10px] text-red-600 shadow-xs cursor-pointer"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              )}
              <div className="flex items-baseline justify-between gap-3 text-[10pt]">
                <div>
                  <InlineEditableText
                    value={item.title}
                    editable={editable}
                    allowFormatting
                    fieldKey={`custom:${csec.id}:${item.id}:title`}
                    sectionKey={`custom:${csec.id}`}
                    className="font-semibold text-[#111827]"
                    onChange={(next) =>
                      mutateResume((prev) => ({
                        ...prev,
                        custom_sections: (prev.custom_sections ?? []).map((c) =>
                          c.id === csec.id
                            ? {
                                ...c,
                                items: c.items.map((it) =>
                                  it.id === item.id ? { ...it, title: next || 'Untitled' } : it,
                                ),
                              }
                            : c,
                        ),
                      }))
                    }
                    onFocusTarget={onFocusEditable}
                  />
                  {(item.subtitle || editable) && (
                    <span className={!item.subtitle?.trim() ? 'no-print-control text-[#374151]' : 'text-[#374151]'}>
                      {' '}
                      —{' '}
                      <InlineEditableText
                        value={item.subtitle ?? ''}
                        editable={editable}
                        placeholder="Subtitle"
                        fieldKey={`custom:${csec.id}:${item.id}:subtitle`}
                        sectionKey={`custom:${csec.id}`}
                        onChange={(next) =>
                          mutateResume((prev) => ({
                            ...prev,
                            custom_sections: (prev.custom_sections ?? []).map((c) =>
                              c.id === csec.id
                                ? {
                                    ...c,
                                    items: c.items.map((it) =>
                                      it.id === item.id ? { ...it, subtitle: next } : it,
                                    ),
                                  }
                                : c,
                            ),
                          }))
                        }
                        onFocusTarget={onFocusEditable}
                      />
                    </span>
                  )}
                </div>
                {(item.date || editable) && (
                  <span
                    className={`text-[8.75pt] text-[#374151] ${
                      !item.date?.trim() ? 'no-print-control' : ''
                    }`}
                  >
                    <InlineEditableText
                      value={item.date ?? ''}
                      editable={editable}
                      placeholder="Date"
                      fieldKey={`custom:${csec.id}:${item.id}:date`}
                      sectionKey={`custom:${csec.id}`}
                      onChange={(next) =>
                        mutateResume((prev) => ({
                          ...prev,
                          custom_sections: (prev.custom_sections ?? []).map((c) =>
                            c.id === csec.id
                              ? {
                                  ...c,
                                  items: c.items.map((it) =>
                                    it.id === item.id ? { ...it, date: next } : it,
                                  ),
                                }
                              : c,
                          ),
                        }))
                      }
                      onFocusTarget={onFocusEditable}
                    />
                  </span>
                )}
              </div>
              {(item.description || editable) && (
                <InlineEditableText
                  as="p"
                  value={item.description ?? ''}
                  editable={editable}
                  multiline
                  allowFormatting
                  placeholder="Click to add details..."
                  fieldKey={`custom:${csec.id}:${item.id}:description`}
                  sectionKey={`custom:${csec.id}`}
                  className={`mt-0.5 text-[9.25pt] leading-[1.45] text-[#1f2937] ${
                    !item.description?.trim() ? 'no-print-control' : ''
                  }`}
                  onChange={(next) =>
                    mutateResume((prev) => ({
                      ...prev,
                      custom_sections: (prev.custom_sections ?? []).map((c) =>
                        c.id === csec.id
                          ? {
                              ...c,
                              items: c.items.map((it) =>
                                it.id === item.id ? { ...it, description: next } : it,
                              ),
                            }
                          : c,
                      ),
                    }))
                  }
                  onFocusTarget={onFocusEditable}
                  onTextSelectionChange={onTextSelectionChange}
                />
              )}
              {item.bullets.length > 0 && (
                <ul className="mt-1 list-disc pl-4.5 space-y-0.5 text-[9.25pt] leading-[1.42] text-[#1f2937]">
                  {item.bullets.map((b, i) => (
                    <li key={i}>
                      <InlineEditableText
                        value={b}
                        editable={editable}
                        allowFormatting
                        fieldKey={`custom:${csec.id}:${item.id}:bullet:${i}`}
                        sectionKey={`custom:${csec.id}`}
                        onChange={(next) =>
                          mutateResume((prev) => ({
                            ...prev,
                            custom_sections: (prev.custom_sections ?? []).map((c) =>
                              c.id === csec.id
                                ? {
                                    ...c,
                                    items: c.items.map((it) =>
                                      it.id === item.id
                                        ? {
                                            ...it,
                                            bullets: it.bullets.map((old, idx) =>
                                              idx === i ? next : old,
                                            ),
                                          }
                                        : it,
                                    ),
                                  }
                                : c,
                            ),
                          }))
                        }
                        onFocusTarget={onFocusEditable}
                        onTextSelectionChange={onTextSelectionChange}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {safeHref(item.url) && (
                <div className="mt-0.5 text-[8.25pt] text-[#111827]">
                  <a
                    href={safeHref(item.url)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {item.url}
                  </a>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    ));

  const sidebarTypes = new Set(['skills', 'certificates', 'achievements']);
  const hiddenSections = sortedSections.filter((s) => !s.enabled);
  const headerAlign = getSectionAlignment(resume, 'personal');
  const totalCanvasHeight = pageCount * A4_HEIGHT_PX + (pageCount - 1) * PAGE_GAP_PX;

  return (
    <div ref={outerRef} className="w-full flex justify-center">
      <div
        className="relative transition-[width,height] duration-200 motion-reduce:transition-none"
        style={{
          width: `${A4_WIDTH_PX * scale}px`,
          height: `${totalCanvasHeight * scale}px`,
        }}
      >
        <div
          className="relative"
          style={{
            width: `${A4_WIDTH_PX}px`,
            height: `${totalCanvasHeight}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          {/* Visual A4 White Sheet Frames + Clear Page Boundaries */}
          <div className="no-print-control pointer-events-none absolute inset-0 z-0">
            {Array.from({ length: pageCount }, (_, pageIdx) => {
              const pageNum = pageIdx + 1;
              const isActive = pageCount > 1 && currentPage === pageNum;
              return (
                <React.Fragment key={`page-frame-${pageNum}`}>
                  <div
                    data-resume-page={pageNum}
                    className={`resume-page-backdrop absolute left-0 right-0 rounded-sm border bg-white transition-shadow duration-200 motion-reduce:transition-none ${
                      isActive
                        ? 'border-[#111827]/45 shadow-lg'
                        : 'border-[#d1d5db] shadow-md'
                    }`}
                    style={{
                      top: `${pageIdx * PAGE_PITCH_PX}px`,
                      height: `${A4_HEIGHT_PX}px`,
                    }}
                  />
                  {pageNum < pageCount && (
                    <div
                      className="absolute left-0 right-0 flex items-center justify-center"
                      style={{
                        top: `${pageIdx * PAGE_PITCH_PX + A4_HEIGHT_PX}px`,
                        height: `${PAGE_GAP_PX}px`,
                      }}
                    >
                      <span className="rounded-full border border-[#d1d5db] bg-[#f9fafb] px-2.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[#6b7280] shadow-2xs">
                        Page {pageNum + 1} of {pageCount}
                      </span>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>

          <div
            ref={setSheetRef}
            data-resume-canvas="true"
            className={`resume-sheet relative z-10 select-text bg-transparent ${meta.rootClass.replace('bg-white', '')}`}
            style={{
              width: `${A4_WIDTH_PX}px`,
              minHeight: `${totalCanvasHeight}px`,
              padding: templateKey === 'modern_split' ? '0' : '48px 54px',
            }}
          >
          {templateKey === 'modern_split' ? (
            <div className="flex min-h-[1123px]">
              <aside className="w-[32%] bg-[#0f172a] px-5 py-8 text-white">
                <h1 className={meta.nameClass}>
                  <InlineEditableText
                    value={p.full_name || ''}
                    editable={editable}
                    placeholder="Your Name"
                    fieldKey="personal:full_name"
                    sectionKey="personal"
                    onChange={(next) => updatePersonalField('full_name', next)}
                    onFocusTarget={onFocusEditable}
                  />
                </h1>
                {(p.headline || editable) && (
                  <p className={`${meta.headlineClass} ${!p.headline?.trim() ? 'no-print-control' : ''}`}>
                    <InlineEditableText
                      value={p.headline ?? ''}
                      editable={editable}
                      placeholder="Headline / Target Role"
                      fieldKey="personal:headline"
                      sectionKey="personal"
                      onChange={(next) => updatePersonalField('headline', next)}
                      onFocusTarget={onFocusEditable}
                    />
                  </p>
                )}
                {visibleContactItems.length > 0 && (
                  <div className={meta.contactClass}>
                    {visibleContactItems.map((c) => (
                      <div
                        key={c.key}
                        className={`break-all ${!c.value.trim() ? 'no-print-control' : ''}`}
                      >
                        {editable ? (
                          <InlineEditableText
                            value={c.value}
                            editable
                            placeholder={c.placeholder}
                            fieldKey={`personal:${c.key}`}
                            sectionKey="personal"
                            onChange={(next) => updatePersonalField(c.key, next)}
                            onFocusTarget={onFocusEditable}
                          />
                        ) : c.href ? (
                          <a href={c.href} target="_blank" rel="noopener noreferrer" className="underline">
                            {c.value}
                          </a>
                        ) : (
                          c.value
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {((content?.skills.length ?? 0) > 0 || editable) && (
                  <div className="mt-6">
                    <div className="flex items-center justify-between border-b border-slate-700 pb-1 mb-2">
                      <h2 className="text-[8.5pt] font-bold uppercase tracking-[0.14em] text-slate-300">
                        Skills
                      </h2>
                      {editable && (
                        <button
                          type="button"
                          onClick={() => setAddingSkillInline(true)}
                          className="no-print-control text-[10px] text-slate-300 hover:text-white cursor-pointer"
                        >
                          + Add
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(content?.skills ?? []).map((s) => (
                        <span
                          key={s.id}
                          className="rounded bg-slate-800 px-2 py-0.5 text-[8pt] text-slate-100"
                        >
                          <InlineEditableText
                            value={s.name}
                            editable={editable}
                            fieldKey={`skills:${s.id}`}
                            sectionKey="skills"
                            onChange={(next) => {
                              const cleaned = next.trim();
                              if (!cleaned) return;
                              mutateResume((prev) => ({
                                ...prev,
                                content: {
                                  ...(prev.content ?? createEmptyContent()),
                                  skills: (prev.content?.skills ?? []).map((sk) =>
                                    sk.id === s.id ? { ...sk, name: cleaned } : sk,
                                  ),
                                },
                              }));
                            }}
                            onFocusTarget={onFocusEditable}
                          />
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {(content?.certificates.length ?? 0) > 0 && (
                  <div className="mt-6">
                    <h2 className="text-[8.5pt] font-bold uppercase tracking-[0.14em] text-slate-300 border-b border-slate-700 pb-1 mb-2">
                      Certifications
                    </h2>
                    <div className="space-y-1.5 text-[8.25pt] text-slate-200">
                      {content!.certificates.map((c) => (
                        <div key={c.id}>
                          <InlineEditableText
                            value={c.title}
                            editable={editable}
                            fieldKey={`certificates:${c.id}:title`}
                            sectionKey="certificates"
                            className="font-semibold text-white block"
                            onChange={(next) =>
                              updateEntryField('certificates', c.id, { title: next || 'Certificate' })
                            }
                            onFocusTarget={onFocusEditable}
                          />
                          {c.subtitle && (
                            <InlineEditableText
                              value={c.subtitle}
                              editable={editable}
                              fieldKey={`certificates:${c.id}:subtitle`}
                              sectionKey="certificates"
                              className="text-slate-300 block"
                              onChange={(next) =>
                                updateEntryField('certificates', c.id, { subtitle: next })
                              }
                              onFocusTarget={onFocusEditable}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </aside>
              <div className="flex-1 px-7 py-8">
                {sortedSections
                  .filter((s) => !sidebarTypes.has(s.type) || s.type === 'achievements')
                  .map((s, idx) => renderSectionNode(s, idx))}
                {customNodes}
              </div>
            </div>
          ) : (
            <>
              <header
                onClick={() => !editable && onSelectSection?.('personal')}
                style={{ textAlign: headerAlign }}
                className={`${meta.headerClass} ${clickableSectionClass}`}
              >
                <h1 className={meta.nameClass}>
                  <InlineEditableText
                    value={p.full_name || ''}
                    editable={editable}
                    placeholder="Your Name"
                    fieldKey="personal:full_name"
                    sectionKey="personal"
                    onChange={(next) => updatePersonalField('full_name', next)}
                    onFocusTarget={onFocusEditable}
                  />
                </h1>
                {(p.headline || editable) && (
                  <p className={`${meta.headlineClass} ${!p.headline?.trim() ? 'no-print-control' : ''}`}>
                    <InlineEditableText
                      value={p.headline ?? ''}
                      editable={editable}
                      placeholder="Headline / Target Role"
                      fieldKey="personal:headline"
                      sectionKey="personal"
                      onChange={(next) => updatePersonalField('headline', next)}
                      onFocusTarget={onFocusEditable}
                    />
                  </p>
                )}
                {visibleContactItems.length > 0 && (
                  <div className={meta.contactClass}>
                    {visibleContactItems.map((c, idx) => (
                      <span
                        key={c.key}
                        className={!c.value.trim() ? 'no-print-control' : ''}
                      >
                        {idx > 0 ? ' · ' : ''}
                        {editable ? (
                          <InlineEditableText
                            value={c.value}
                            editable
                            placeholder={c.placeholder}
                            fieldKey={`personal:${c.key}`}
                            sectionKey="personal"
                            onChange={(next) => updatePersonalField(c.key, next)}
                            onFocusTarget={onFocusEditable}
                          />
                        ) : c.href ? (
                          <a
                            href={c.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                          >
                            {c.value}
                          </a>
                        ) : (
                          c.value
                        )}
                      </span>
                    ))}
                  </div>
                )}
              </header>

              {sortedSections.map((s, idx) => renderSectionNode(s, idx))}
              {customNodes}

              {editable && (
                <div className="no-print-control mt-6 border-t border-dashed border-[#e5e7eb] pt-3 flex flex-wrap items-center gap-1.5 font-sans text-[10px] text-[#6b7280] opacity-75 hover:opacity-100 transition-opacity">
                  {hiddenSections.map((hs) => (
                    <button
                      key={hs.type}
                      type="button"
                      onClick={() => setSectionEnabled(hs.type, true)}
                      className="inline-flex items-center gap-1 rounded-full border border-[#d1d5db] px-2 py-0.5 hover:border-[#111827] hover:text-[#111827] cursor-pointer"
                    >
                      <Eye className="h-2.5 w-2.5" />
                      Show {SECTION_LABELS[hs.type]}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={addCustomSectionInline}
                    className="inline-flex items-center gap-1 rounded-full border border-[#d1d5db] px-2 py-0.5 hover:border-[#111827] hover:text-[#111827] cursor-pointer"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    Add Custom Section
                  </button>
                </div>
              )}
            </>
          )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const ResumeThumbnailMini: React.FC<{
  title: string;
  targetRole?: string | null;
  templateKey: string;
}> = ({ title, targetRole, templateKey }) => {
  const isSplit = templateKey === 'modern_split';
  return (
    <div className="relative h-36 w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-white p-3 text-[#111827] shadow-2xs select-none">
      {isSplit ? (
        <div className="flex h-full gap-2">
          <div className="w-[30%] rounded-xs bg-slate-900 p-1.5 space-y-1">
            <div className="h-2 w-4/5 rounded-xs bg-white/80" />
            <div className="h-1 w-3/5 bg-white/40" />
            <div className="pt-2 space-y-1">
              <div className="h-1 w-full bg-white/30" />
              <div className="h-1 w-4/5 bg-white/30" />
            </div>
          </div>
          <div className="flex-1 space-y-1.5">
            <div className="text-[9px] font-bold truncate">{title}</div>
            {targetRole && <div className="text-[7px] text-slate-500 truncate">{targetRole}</div>}
            <div className="h-1 w-2/5 bg-slate-800" />
            <div className="h-1 w-full bg-slate-200" />
            <div className="h-1 w-5/6 bg-slate-200" />
            <div className="h-1 w-1/2 bg-slate-800 pt-1" />
            <div className="h-1 w-full bg-slate-200" />
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="border-b border-neutral-300 pb-1.5 text-center">
            <div className="truncate text-[9.5px] font-bold uppercase tracking-wide">
              {title}
            </div>
            <div className="truncate text-[7px] text-neutral-500">
              {targetRole || 'ATS Standard Document'}
            </div>
          </div>
          <div className="space-y-1">
            <div className="h-1 w-1/3 bg-neutral-800" />
            <div className="h-1 w-full bg-neutral-200" />
            <div className="h-1 w-5/6 bg-neutral-200" />
          </div>
          <div className="space-y-1 pt-1">
            <div className="h-1 w-2/5 bg-neutral-800" />
            <div className="h-1 w-full bg-neutral-200" />
            <div className="h-1 w-3/4 bg-neutral-200" />
          </div>
        </div>
      )}
    </div>
  );
};
