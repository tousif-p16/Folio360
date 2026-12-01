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
});
