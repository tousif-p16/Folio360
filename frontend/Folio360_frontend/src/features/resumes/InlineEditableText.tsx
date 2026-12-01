import React, { useEffect, useRef, useState } from 'react';
import {
  applyFormatCommand,
  markupToEditableHtml,
  parseFormattedSegments,
  serializeEditableDom,
  stripFormattingMarkup,
} from './inlineFormat';

export interface ActiveEditableTarget {
  fieldKey: string;
  sectionKey: string;
  entryId?: string;
  allowFormatting: boolean;
  maxLength?: number;
  element: HTMLElement;
  applyFormat: (fmt: 'bold' | 'italic' | 'underline') => void;
  getCurrentText: () => string;
  replaceText: (nextText: string) => void;
}

interface InlineEditableTextProps {
  value: string;
  editable?: boolean;
  multiline?: boolean;
  allowFormatting?: boolean;
  maxLength?: number;
  placeholder?: string;
  as?: 'span' | 'p' | 'div' | 'h1' | 'h2';
  className?: string;
  style?: React.CSSProperties;
  fieldKey: string;
  sectionKey: string;
  entryId?: string;
  autoFocusKey?: string | null;
  onChange?: (next: string) => void;
  onFocusTarget?: (target: ActiveEditableTarget | null) => void;
  onTextSelectionChange?: (selected: string, target: ActiveEditableTarget) => void;
  onValidationWarning?: (message: string) => void;
  onUndoShortcut?: () => void;
  onRedoShortcut?: () => void;
  onEnterNewItem?: () => void;
  onBackspaceEmpty?: () => void;
  ariaLabel?: string;
}

export const FormattedTextView: React.FC<{ value: string }> = ({ value }) => {
  const segments = parseFormattedSegments(value);
  if (segments.length === 0) return null;
  return (
    <>
      {segments.map((seg, idx) => {
        if (!seg.bold && !seg.italic && !seg.underline) {
          return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
        }
        return (
          <span
            key={idx}
            className={`${seg.bold ? 'font-bold' : ''} ${seg.italic ? 'italic' : ''} ${
              seg.underline ? 'underline' : ''
            }`.trim()}
          >
            {seg.text}
          </span>
        );
      })}
    </>
  );
};

export const InlineEditableText: React.FC<InlineEditableTextProps> = ({
  value,
  editable = false,
  multiline = false,
  allowFormatting = false,
  maxLength,
  placeholder = '',
  as = 'span',
  className = '',
  style,
  fieldKey,
  sectionKey,
  entryId,
  autoFocusKey,
  onChange,
  onFocusTarget,
  onTextSelectionChange,
  onValidationWarning,
  onUndoShortcut,
  onRedoShortcut,
  onEnterNewItem,
  onBackspaceEmpty,
  ariaLabel,
}) => {
  const ref = useRef<HTMLElement | null>(null);
  const [focused, setFocused] = useState(false);
  const focusedRef = useRef(false);

  const clampValue = (candidate: string): string => {
    if (maxLength && candidate.length > maxLength) {
      onValidationWarning?.(`Maximum length is ${maxLength} characters.`);
      return candidate.slice(0, maxLength);
    }
    return candidate;
  };

  const buildTarget = (el: HTMLElement): ActiveEditableTarget => ({
    fieldKey,
    sectionKey,
    entryId,
    allowFormatting,
    maxLength,
    element: el,
    applyFormat: (fmt) => applyFormatCommand(el, fmt),
    getCurrentText: () => stripFormattingMarkup(value),
    replaceText: (nextText: string) => {
      const clamped = clampValue(nextText);
      onChange?.(clamped);
      if (focusedRef.current && ref.current) {
        ref.current.innerHTML = markupToEditableHtml(clamped, multiline);
      }
    },
  });

  useEffect(() => {
    if (!editable || !autoFocusKey || autoFocusKey !== fieldKey) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
  }, [editable, autoFocusKey, fieldKey]);

  // Synchronize external updates (e.g. left editor or Undo/Redo) when NOT typing,
  // and also update focused DOM cleanly if Undo/Redo restored a previous snapshot externally.
  useEffect(() => {
    const el = ref.current;
    if (!el || !editable || focusedRef.current) return;
    const expectedHtml = markupToEditableHtml(value || '', multiline);
    if (el.innerHTML !== expectedHtml) {
      el.innerHTML = expectedHtml;
    }
  }, [value, editable, multiline]);

  if (!editable) {
    const Tag = as;
    return (
      <Tag className={className} style={style}>
        <FormattedTextView value={value} />
      </Tag>
    );
  }

  const Tag = as;
  const isEmpty = !value.trim();

  return (
    <Tag
      ref={ref as React.Ref<never>}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={ariaLabel || placeholder || fieldKey}
      aria-multiline={multiline}
      data-placeholder={placeholder}
      data-field-key={fieldKey}
      data-resume-inline-editable="true"
      style={style}
      className={`${className} outline-none transition-[background-color,box-shadow] rounded-[2px] cursor-text ${
        focused
          ? 'bg-amber-500/[0.06] ring-1 ring-[#111827]/35 px-0.5 -mx-0.5'
          : 'hover:bg-black/[0.03]'
      } ${
        isEmpty && placeholder
          ? 'empty:before:content-[attr(data-placeholder)] empty:before:text-[#9ca3af] empty:before:italic'
          : ''
      }`.trim()}
      onFocus={(e) => {
        const el = e.currentTarget as HTMLElement;
        focusedRef.current = true;
        setFocused(true);
        el.innerHTML = markupToEditableHtml(value || '', multiline);
        onFocusTarget?.(buildTarget(el));
      }}
      onBlur={(e) => {
        const el = e.currentTarget as HTMLElement;
        const serialized = clampValue(serializeEditableDom(el, multiline));
        focusedRef.current = false;
        setFocused(false);
        if (serialized !== value) {
          onChange?.(serialized);
        }
        el.innerHTML = markupToEditableHtml(serialized, multiline);
      }}
      onInput={(e) => {
        const el = e.currentTarget as HTMLElement;
        const rawSerialized = serializeEditableDom(el, multiline);
        if (maxLength && rawSerialized.length > maxLength) {
          const clamped = rawSerialized.slice(0, maxLength);
          onValidationWarning?.(`Maximum length is ${maxLength} characters.`);
          el.innerHTML = markupToEditableHtml(clamped, multiline);
          // Move caret cleanly to end of clamped field
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          onChange?.(clamped);
          return;
        }
        onChange?.(rawSerialized);
      }}
      onMouseUp={(e) => {
        const el = e.currentTarget as HTMLElement;
        const sel = window.getSelection();
        const text = sel ? sel.toString().trim() : '';
        if (text && onTextSelectionChange) {
          onTextSelectionChange(text, buildTarget(el));
        }
      }}
      onKeyUp={(e) => {
        const el = e.currentTarget as HTMLElement;
        const sel = window.getSelection();
        const text = sel ? sel.toString().trim() : '';
        if (onTextSelectionChange) {
          onTextSelectionChange(text, buildTarget(el));
        }
      }}
      onPaste={(e) => {
        e.preventDefault();
        const plain = e.clipboardData?.getData('text/plain') ?? '';
        let sanitized = multiline ? plain : plain.replace(/[\r\n]+/g, ' ');
        if (maxLength) {
          const currentLen = (e.currentTarget as HTMLElement).innerText.length;
          const remaining = Math.max(0, maxLength - currentLen);
          if (sanitized.length > remaining) {
            onValidationWarning?.(`Maximum length is ${maxLength} characters.`);
            sanitized = sanitized.slice(0, remaining);
          }
        }
        if (typeof document.execCommand === 'function') {
          document.execCommand('insertText', false, sanitized);
        } else {
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            range.insertNode(document.createTextNode(sanitized));
          }
        }
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === 'z' && !e.shiftKey && onUndoShortcut) {
            e.preventDefault();
            focusedRef.current = false;
            (e.currentTarget as HTMLElement).blur();
            onUndoShortcut();
            return;
          }
          if (((key === 'z' && e.shiftKey) || key === 'y') && onRedoShortcut) {
            e.preventDefault();
            focusedRef.current = false;
            (e.currentTarget as HTMLElement).blur();
            onRedoShortcut();
            return;
          }
          if (allowFormatting && (key === 'b' || key === 'i' || key === 'u')) {
            e.preventDefault();
            applyFormatCommand(
              e.currentTarget as HTMLElement,
              key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline',
            );
            return;
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          (e.currentTarget as HTMLElement).blur();
          onFocusTarget?.(null);
          return;
        }
        if (e.key === 'Enter' && onEnterNewItem && !e.shiftKey) {
          e.preventDefault();
          onEnterNewItem();
          return;
        }
        if (e.key === 'Enter' && !multiline) {
          e.preventDefault();
          (e.currentTarget as HTMLElement).blur();
          return;
        }
        if (e.key === 'Backspace' && onBackspaceEmpty) {
          const current = (e.currentTarget as HTMLElement).innerText.trim();
          if (!current) {
            e.preventDefault();
            onBackspaceEmpty();
          }
        }
      }}
    />
  );
};
