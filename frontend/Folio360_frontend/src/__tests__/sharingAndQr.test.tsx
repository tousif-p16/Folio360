import { describe, expect, it } from 'vitest';
import { generateQrMatrix, qrMatrixToSvg } from '@/features/sharing/qrGenerator';

describe('Sharing & QR generator', () => {
  it('generates a square QR matrix with standard finder patterns', () => {
    const matrix = generateQrMatrix('https://folio360.in/@prajwal?src=qr');
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    expect(matrix.length).toBe(matrix[0].length);
    // Top-left finder pattern corner must be dark
    expect(matrix[0][0]).toBe(true);
    expect(matrix[6][6]).toBe(true);
    expect(matrix[1][1]).toBe(false);
  });

  it('renders valid SVG output containing rect modules', () => {
    const matrix = generateQrMatrix('https://folio360.in/@test');
    const svg = qrMatrixToSvg(matrix, 200);
    expect(svg).toContain('<svg');
    expect(svg).toContain('width="200"');
    expect(svg).toContain('<rect');
  });

  it('scales cleanly to larger QR versions for multi-line vCard payloads', () => {
    const vcard = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Alex Mercer',
      'ORG:Folio360 Institute of Technology; Computer Science & Engineering',
      'TITLE:Undergraduate Researcher & Full-Stack Developer',
      'EMAIL:alex.mercer@example.com',
      'TEL:+91 98765 43210',
      'ADR:;;Bengaluru, India',
      'URL:https://folio360.in/@alex_mercer',
      'END:VCARD',
    ].join('\n');
    const matrix = generateQrMatrix(vcard);
    expect(matrix.length).toBeGreaterThanOrEqual(53);
    expect(matrix.length).toBe(matrix[0].length);
  });
});
