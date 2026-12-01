export interface FormattedSegment {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

const MARKUP_TOKEN_RE = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*)/g;

/** Parse lightweight inline markers (**bold**, *italic*, __underline__) without raw HTML injection. */
export function parseFormattedSegments(input: string): FormattedSegment[] {
  if (!input) return [];
  const out: FormattedSegment[] = [];
  let cursor = 0;

  for (const match of input.matchAll(MARKUP_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      out.push({
        text: input.slice(cursor, idx),
        bold: false,
        italic: false,
        underline: false,
      });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      out.push({ text: token.slice(2, -2), bold: true, italic: false, underline: false });
    } else if (token.startsWith('__') && token.endsWith('__')) {
      out.push({ text: token.slice(2, -2), bold: false, italic: false, underline: true });
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out.push({ text: token.slice(1, -1), bold: false, italic: true, underline: false });
    }
    cursor = idx + token.length;
  }

  if (cursor < input.length) {
    out.push({
      text: input.slice(cursor),
      bold: false,
      italic: false,
      underline: false,
    });
  }
  return out;
}

/** Strip inline formatting markers for plain-text checks, ATS scoring, or DOCX plain runs. */
export function stripFormattingMarkup(input: string): string {
  if (!input) return '';
  return parseFormattedSegments(input)
    .map((s) => s.text)
    .join('');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Convert markup text to safe HTML for contentEditable initialization only. */
export function markupToEditableHtml(input: string, multiline: boolean): string {
  const segments = parseFormattedSegments(input);
  const rawHtml = segments
    .map((seg) => {
      let body = escapeHtml(seg.text);
      if (multiline) {
        body = body.replace(/\n/g, '<br>');
      }
      if (seg.bold) body = `<strong>${body}</strong>`;
      if (seg.italic) body = `<em>${body}</em>`;
      if (seg.underline) body = `<u>${body}</u>`;
      return body;
    })
    .join('');
  return rawHtml;
}

/** Serialize live contentEditable DOM nodes back into lightweight markup strings. */
export function serializeEditableDom(root: HTMLElement, multiline: boolean): string {
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent ?? '').replace(/\u00a0/g, ' ');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') return multiline ? '\n' : ' ';

    let inner = '';
    for (const child of Array.from(el.childNodes)) {
      inner += walk(child);
    }

    if (tag === 'strong' || tag === 'b') {
      return inner.trim() ? `**${inner}**` : inner;
    }
    if (tag === 'em' || tag === 'i') {
      return inner.trim() ? `*${inner}*` : inner;
    }
    if (tag === 'u') {
      return inner.trim() ? `__${inner}__` : inner;
    }
    if (tag === 'div' || tag === 'p' || tag === 'li') {
      return multiline ? (inner ? `${inner}\n` : '\n') : inner;
    }
    return inner;
  };

  let result = '';
  for (const child of Array.from(root.childNodes)) {
    result += walk(child);
  }
  result = result.replace(/\r/g, '');
  if (!multiline) {
    result = result.replace(/\n+/g, ' ');
  } else {
    result = result.replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '');
  }
  return result;
}

/** Apply bold/italic/underline formatting to the current DOM selection inside an active editable element. */
export function applyFormatCommand(
  el: HTMLElement,
  format: 'bold' | 'italic' | 'underline',
): void {
  el.focus();
  if (typeof document.execCommand === 'function') {
    document.execCommand(format, false);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer) || range.collapsed) return;
  const tagName = format === 'bold' ? 'strong' : format === 'italic' ? 'em' : 'u';
  const wrapper = document.createElement(tagName);
  wrapper.appendChild(range.extractContents());
  range.insertNode(wrapper);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
