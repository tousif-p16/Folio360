import type { Resume } from '@/types/api';
import { stripFormattingMarkup } from './inlineFormat';
import { SECTION_LABELS } from './resumeTemplates';

function escapeHtml(value: string): string {
  return value.replace(/[<>&"]/g, (ch) =>
    ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : '&quot;',
  );
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildCleanFilename(title: string, ext: 'pdf' | 'docx'): string {
  const base =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'folio360-resume';
  return `${base}.${ext}`;
}

export function exportResumeToPdf(
  previewNode: HTMLElement | null,
  title: string,
): boolean {
  if (!previewNode || typeof window === 'undefined') return false;
  const printWin = window.open('', '_blank', 'width=920,height=1150');
  if (!printWin) {
    window.print();
    return true;
  }

  const cleanTitle = buildCleanFilename(title, 'pdf').replace(/\.pdf$/, '');
  const styleTags = Array.from(
    document.querySelectorAll('link[rel="stylesheet"], style'),
  )
    .map((el) => el.outerHTML)
    .join('\n');

  printWin.document.open();
  printWin.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(cleanTitle)}</title>
  ${styleTags}
  <style>
    @page {
      size: A4 portrait;
      margin: 13mm 15mm;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff !important;
      color: #111827 !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .resume-sheet {
      width: 100% !important;
      min-height: auto !important;
      padding: 0 !important;
      margin: 0 !important;
      border: none !important;
      box-shadow: none !important;
      transform: none !important;
    }
    .resume-sheet a {
      color: inherit;
      text-decoration: none;
    }
    .resume-entry {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .resume-section-heading {
      break-after: avoid;
      page-break-after: avoid;
    }
    .no-print-control {
      display: none !important;
    }
    [contenteditable] {
      outline: none !important;
      background: transparent !important;
      box-shadow: none !important;
    }
    [data-page-pushed="true"] {
      margin-top: 0 !important;
    }
    .resume-sheet {
      background: #ffffff !important;
    }
  </style>
</head>
<body>
  ${previewNode.outerHTML}
  <script>
    window.addEventListener('load', function () {
      setTimeout(function () {
        window.focus();
        window.print();
      }, 250);
    });
  </script>
</body>
</html>`);
  printWin.document.close();
  return true;
}

/* ============================================================================
 * Pure TypeScript OpenXML (.docx) ZIP Exporter (STORE mode + CRC32)
 * ========================================================================== */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createStoreZip(files: { name: string; content: string }[]): Blob {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const dataBytes = enc.encode(file.content);
    const crc = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // STORE
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((u) => u.buffer as ArrayBuffer),
    ...centralParts.map((u) => u.buffer as ArrayBuffer),
    eocd.buffer as ArrayBuffer,
  ];
  return new Blob(blobParts, {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

function wPara(text: string, opts?: { bold?: boolean; sizeHalfPt?: number; spaceAfter?: number; borderBottom?: boolean; bullet?: boolean }): string {
  const sz = opts?.sizeHalfPt ?? 20; // 10pt
  const pPrParts: string[] = [];
  if (opts?.spaceAfter !== undefined) {
    pPrParts.push(`<w:spacing w:after="${opts.spaceAfter}" w:line="260" w:lineRule="auto"/>`);
  }
  if (opts?.borderBottom) {
    pPrParts.push(`<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="374151"/></w:pBdr>`);
  }
  if (opts?.bullet) {
    pPrParts.push(`<w:ind w:left="360" w:hanging="180"/>`);
  }
  const pPr = pPrParts.length ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : '';
  const rPr = `<w:rPr>${opts?.bold ? '<w:b/>' : ''}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  const prefix = opts?.bullet ? '• ' : '';
  return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(prefix + stripFormattingMarkup(text))}</w:t></w:r></w:p>`;
}

export function buildDocxBlob(resume: Resume): Blob {
  const p = resume.personal;
  const paragraphs: string[] = [];

  paragraphs.push(wPara(p.full_name || 'Your Name', { bold: true, sizeHalfPt: 36, spaceAfter: 60 }));
  if (p.headline) {
    paragraphs.push(wPara(p.headline, { sizeHalfPt: 22, spaceAfter: 60 }));
  }

  const contactParts: string[] = [];
  if (p.show_email && p.email) contactParts.push(p.email);
  if (p.show_phone && p.phone) contactParts.push(p.phone);
  if (p.show_location && p.location) contactParts.push(p.location);
  if (p.show_links.includes('linkedin') && p.linkedin) contactParts.push(p.linkedin);
  if (p.show_links.includes('github') && p.github) contactParts.push(p.github);
  if (p.show_links.includes('website') && p.website) contactParts.push(p.website);
  if (contactParts.length > 0) {
    paragraphs.push(wPara(contactParts.join('  |  '), { sizeHalfPt: 18, spaceAfter: 160 }));
  }

  const content = resume.content;
  for (const sec of [...resume.sections].sort((a, b) => a.order - b.order)) {
    if (!sec.enabled) continue;
    const heading = (sec.title_override?.trim() || SECTION_LABELS[sec.type]).toUpperCase();

    if (sec.type === 'summary' && resume.summary?.trim()) {
      paragraphs.push(wPara(heading, { bold: true, sizeHalfPt: 22, spaceAfter: 80, borderBottom: true }));
      paragraphs.push(wPara(resume.summary.trim(), { sizeHalfPt: 20, spaceAfter: 140 }));
    } else if (sec.type === 'skills' && (content?.skills.length ?? 0) > 0) {
      paragraphs.push(wPara(heading, { bold: true, sizeHalfPt: 22, spaceAfter: 80, borderBottom: true }));
      paragraphs.push(
        wPara(content!.skills.map((s) => s.name).join(', '), { sizeHalfPt: 20, spaceAfter: 140 }),
      );
    } else if (
      sec.type === 'education' ||
      sec.type === 'projects' ||
      sec.type === 'experience' ||
      sec.type === 'certificates' ||
      sec.type === 'achievements' ||
      sec.type === 'leadership' ||
      sec.type === 'publications'
    ) {
      const entries = content?.[sec.type] ?? [];
      if (entries.length === 0) continue;
      paragraphs.push(wPara(heading, { bold: true, sizeHalfPt: 22, spaceAfter: 80, borderBottom: true }));
      for (const entry of entries) {
        const dates = [entry.start_date, entry.end_date].filter(Boolean).join(' – ');
        const headerLine = [
          entry.title,
          entry.subtitle ? `— ${entry.subtitle}` : '',
          dates ? `(${dates})` : '',
        ]
          .filter(Boolean)
          .join(' ');
        paragraphs.push(wPara(headerLine, { bold: true, sizeHalfPt: 20, spaceAfter: 40 }));
        if (entry.grade_or_score) {
          paragraphs.push(wPara(entry.grade_or_score, { sizeHalfPt: 19, spaceAfter: 40 }));
        }
        if (entry.description) {
          paragraphs.push(wPara(entry.description, { sizeHalfPt: 20, spaceAfter: 40 }));
        }
        for (const b of entry.bullets ?? []) {
          paragraphs.push(wPara(b, { sizeHalfPt: 20, spaceAfter: 40, bullet: true }));
        }
      }
    }
  }

  for (const csec of [...(resume.custom_sections ?? [])].sort((a, b) => a.order - b.order)) {
    if (!csec.enabled || csec.items.length === 0) continue;
    paragraphs.push(wPara(csec.title.toUpperCase(), { bold: true, sizeHalfPt: 22, spaceAfter: 80, borderBottom: true }));
    for (const item of csec.items) {
      const line = [item.title, item.subtitle ? `— ${item.subtitle}` : '', item.date ? `(${item.date})` : '']
        .filter(Boolean)
        .join(' ');
      paragraphs.push(wPara(line, { bold: true, sizeHalfPt: 20, spaceAfter: 40 }));
      if (item.description) paragraphs.push(wPara(item.description, { sizeHalfPt: 20, spaceAfter: 40 }));
      for (const b of item.bullets) paragraphs.push(wPara(b, { sizeHalfPt: 20, spaceAfter: 40, bullet: true }));
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="900" w:right="960" w:bottom="900" w:left="960"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return createStoreZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

export function exportResumeToDocx(resume: Resume): void {
  const blob = buildDocxBlob(resume);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = buildCleanFilename(resume.title, 'docx');
  a.click();
  URL.revokeObjectURL(url);
}
