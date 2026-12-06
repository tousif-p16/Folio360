import { sortEducationTimeline } from '@/features/education/educationHelpers';
import { ApiClientError, registerMockHandler, tokenStore, type RequestOptions } from '@/services/http';
import type {
  CurrentUser,
  Document,
  DocumentAnalysisResponse,
  DocumentCategory,
  DocumentExtractionPayload,
  DocumentRef,
  Education,
  EducationCreate,
  GithubConnection,
  GithubRepo,
  Paginated,
  Preferences,
  Profile,
  ProfileUpdate,
  Project,
  ProjectCreate,
  ProjectImage,
  PublicSettings,
} from '@/types/api';
import {
  MOCK_ACTIVITY,
  MOCK_CERTIFICATES,
  MOCK_COMPLETENESS,
  MOCK_DASHBOARD,
  MOCK_DOCUMENT_ANALYSES,
  MOCK_DOCUMENT_CATEGORIES,
  MOCK_DOCUMENTS,
  MOCK_EDUCATION,
  MOCK_EXPERIENCE,
  MOCK_PREFERENCES,
  MOCK_PROFILE,
  MOCK_PROJECTS,
  MOCK_PUBLIC_PROFILE,
  MOCK_RESUMES,
  MOCK_SHARE_LINKS,
  MOCK_SKILLS,
  MOCK_USER,
  MOCK_VISIBILITY,
} from './mockData';

interface MockAccountRecord {
  user: CurrentUser;
  password: string;
}

const MOCK_SESSION_FLAG_KEY = 'f360_mock_session';
const MOCK_ACCOUNTS_KEY = 'f360_mock_accounts';
const MOCK_PROFILES_KEY = 'f360_mock_profiles';
const MOCK_VISIBILITIES_KEY = 'f360_mock_visibilities';
const MOCK_EDUCATIONS_KEY = 'f360_mock_educations';
const MOCK_DOCUMENTS_KEY = 'f360_mock_documents';
const MOCK_ANALYSES_KEY = 'f360_mock_document_analyses';
const MOCK_PROJECTS_KEY = 'f360_mock_projects';
const MOCK_GITHUB_KEY = 'f360_mock_github';

function readMockSessionFlag(): string | null {
  try {
    return sessionStorage.getItem(MOCK_SESSION_FLAG_KEY);
  } catch {
    return null;
  }
}

function writeMockSessionFlag(email: string | null): void {
  try {
    if (email) {
      sessionStorage.setItem(MOCK_SESSION_FLAG_KEY, email);
    } else {
      sessionStorage.removeItem(MOCK_SESSION_FLAG_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

function loadMockAccounts(): Map<string, MockAccountRecord> {
  const map = new Map<string, MockAccountRecord>([
    [
      MOCK_USER.email.toLowerCase(),
      {
        user: structuredClone(MOCK_USER),
        password: 'password1234',
      },
    ],
  ]);
  try {
    const raw = sessionStorage.getItem(MOCK_ACCOUNTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, MockAccountRecord][];
      for (const [k, v] of parsed) {
        map.set(k, v);
      }
    }
  } catch {
    // Ignore storage parse/access errors
  }
  return map;
}

function saveMockAccounts(map: Map<string, MockAccountRecord>): void {
  try {
    sessionStorage.setItem(MOCK_ACCOUNTS_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage write errors
  }
}

const mockAccounts = loadMockAccounts();

function loadMockProfiles(): Map<string, Profile> {
  const map = new Map<string, Profile>([[MOCK_USER.id, structuredClone(MOCK_PROFILE)]]);
  try {
    const raw = sessionStorage.getItem(MOCK_PROFILES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, Profile][];
      for (const [k, v] of parsed) {
        map.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockProfiles(map: Map<string, Profile>): void {
  try {
    sessionStorage.setItem(MOCK_PROFILES_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage quota/write errors
  }
}

function loadMockVisibilities(): Map<string, PublicSettings> {
  const map = new Map<string, PublicSettings>([
    [MOCK_USER.id, structuredClone(MOCK_VISIBILITY)],
  ]);
  try {
    const raw = sessionStorage.getItem(MOCK_VISIBILITIES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, PublicSettings][];
      for (const [k, v] of parsed) {
        map.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockVisibilities(map: Map<string, PublicSettings>): void {
  try {
    sessionStorage.setItem(MOCK_VISIBILITIES_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage write errors
  }
}

function loadMockEducations(): Map<string, Education[]> {
  const map = new Map<string, Education[]>([[MOCK_USER.id, structuredClone(MOCK_EDUCATION)]]);
  try {
    const raw = sessionStorage.getItem(MOCK_EDUCATIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, Education[]][];
      for (const [k, v] of parsed) {
        map.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockEducations(map: Map<string, Education[]>): void {
  try {
    sessionStorage.setItem(MOCK_EDUCATIONS_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage write errors
  }
}

function loadMockDocuments(): Map<string, Document[]> {
  const map = new Map<string, Document[]>([[MOCK_USER.id, structuredClone(MOCK_DOCUMENTS)]]);
  try {
    const raw = sessionStorage.getItem(MOCK_DOCUMENTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, Document[]][];
      for (const [k, v] of parsed) {
        map.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockDocuments(map: Map<string, Document[]>): void {
  try {
    sessionStorage.setItem(MOCK_DOCUMENTS_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage write errors
  }
}

function loadMockAnalyses(): Map<string, Record<string, DocumentAnalysisResponse>> {
  const map = new Map<string, Record<string, DocumentAnalysisResponse>>([
    [MOCK_USER.id, structuredClone(MOCK_DOCUMENT_ANALYSES)],
  ]);
  try {
    const raw = sessionStorage.getItem(MOCK_ANALYSES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, Record<string, DocumentAnalysisResponse>][];
      for (const [k, v] of parsed) {
        map.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockAnalyses(map: Map<string, Record<string, DocumentAnalysisResponse>>): void {
  try {
    sessionStorage.setItem(MOCK_ANALYSES_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage write errors
  }
}

const mockProfiles = loadMockProfiles();
const mockVisibilities = loadMockVisibilities();
const mockEducations = loadMockEducations();
const mockDocuments = loadMockDocuments();
const mockAnalyses = loadMockAnalyses();

function loadMockProjects(): Map<string, Project[]> {
  const map = new Map<string, Project[]>([[MOCK_USER.id, structuredClone(MOCK_PROJECTS)]]);
  try {
    const raw = sessionStorage.getItem(MOCK_PROJECTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, Project[]][];
      for (const [k, v] of parsed) map.set(k, v);
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockProjects(map: Map<string, Project[]>): void {
  try {
    sessionStorage.setItem(MOCK_PROJECTS_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage errors
  }
}

function loadMockGithub(): Map<string, GithubConnection> {
  const map = new Map<string, GithubConnection>();
  try {
    const raw = sessionStorage.getItem(MOCK_GITHUB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as [string, GithubConnection][];
      for (const [k, v] of parsed) map.set(k, v);
    }
  } catch {
    // Ignore storage errors
  }
  return map;
}

function saveMockGithub(map: Map<string, GithubConnection>): void {
  try {
    sessionStorage.setItem(MOCK_GITHUB_KEY, JSON.stringify(Array.from(map.entries())));
  } catch {
    // Ignore storage errors
  }
}

const mockProjects = loadMockProjects();
const mockGithub = loadMockGithub();

const MOCK_GITHUB_REPOS_CATALOG: Omit<GithubRepo, 'already_imported'>[] = [
  {
    full_name: 'alex-dev/neural-search-engine',
    name: 'neural-search-engine',
    description: 'Semantic vector search microservice built with FastAPI and pgvector.',
    html_url: 'https://github.com/alex-dev/neural-search-engine',
    homepage: 'https://search.alex.dev',
    languages: { Python: 42000, TypeScript: 12000 },
    topics: ['fastapi', 'pgvector', 'semantic-search'],
    stars: 34,
    private: false,
    updated_at: '2026-11-18T10:00:00Z',
  },
  {
    full_name: 'alex-dev/folio-cli',
    name: 'folio-cli',
    description: 'Terminal helper for exporting academic portfolios to Markdown and PDF.',
    html_url: 'https://github.com/alex-dev/folio-cli',
    homepage: null,
    languages: { TypeScript: 18500 },
    topics: ['cli', 'typescript'],
    stars: 12,
    private: true,
    updated_at: '2026-11-10T15:30:00Z',
  },
];

function getOrCreateProjects(userId: string): Project[] {
  const existing = mockProjects.get(userId);
  if (existing) return existing;
  const fresh: Project[] = [];
  mockProjects.set(userId, fresh);
  saveMockProjects(mockProjects);
  return fresh;
}

function getOrCreateEducations(userId: string): Education[] {
  const existing = mockEducations.get(userId);
  if (existing) return existing;
  const fresh: Education[] = [];
  mockEducations.set(userId, fresh);
  saveMockEducations(mockEducations);
  return fresh;
}

function getOrCreateDocuments(userId: string): Document[] {
  const existing = mockDocuments.get(userId);
  if (existing) return existing;
  const fresh: Document[] = [];
  mockDocuments.set(userId, fresh);
  saveMockDocuments(mockDocuments);
  return fresh;
}

function getOrCreateAnalyses(userId: string): Record<string, DocumentAnalysisResponse> {
  const existing = mockAnalyses.get(userId);
  if (existing) return existing;
  const fresh: Record<string, DocumentAnalysisResponse> = {};
  mockAnalyses.set(userId, fresh);
  saveMockAnalyses(mockAnalyses);
  return fresh;
}

function resolveDocumentRefs(userId: string, documentIds?: string[]): DocumentRef[] {
  if (!documentIds || documentIds.length === 0) return [];
  const docs = getOrCreateDocuments(userId);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const refs: DocumentRef[] = [];
  const seen = new Set<string>();
  for (const id of documentIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const doc = byId.get(id);
    if (!doc) {
      throw new ApiClientError(
        422,
        'INVALID_REFERENCE',
        'One or more referenced documents were not found.',
      );
    }
    if (doc.processing_status !== 'ready') {
      throw new ApiClientError(
        422,
        'DOCUMENT_NOT_READY',
        'Only scanned and verified documents can be attached to education records.',
      );
    }
    refs.push({
      id: doc.id,
      title: doc.title,
      category: doc.category,
      mime_type: doc.mime_type,
    });
  }
  return refs;
}

function syncDocumentAttachments(userId: string): void {
  const edus = getOrCreateEducations(userId);
  const docs = getOrCreateDocuments(userId);
  const nextDocs = docs.map((doc) => ({
    ...doc,
    attached_to: edus
      .filter((edu) => (edu.documents ?? []).some((ref) => ref.id === doc.id))
      .map((edu) => ({
        entity_type: 'education' as const,
        entity_id: edu.id,
        label: edu.degree ? `${edu.degree} · ${edu.institution}` : edu.institution,
      })),
  }));
  mockDocuments.set(userId, nextDocs);
  saveMockDocuments(mockDocuments);
}

const MOCK_PDF_ENCODER = new TextEncoder();
const MOCK_SIGNED_URL_TTL_MS = 300_000;
const mockDocumentBlobs = new Map<string, Blob>();
const mockDocumentObjectUrls = new Map<string, Set<string>>();

function escapePdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildValidMockPdf(doc: Document): Blob {
  const safeTitle = escapePdfText(doc.title).slice(0, 80);
  const safeFilename = escapePdfText(doc.original_filename).slice(0, 80);
  const safeCategory = escapePdfText(doc.category);
  const safeNotes = escapePdfText(doc.notes ?? 'Mock Document Vault preview').slice(0, 90);
  const contentStream = [
    'BT',
    '/F1 16 Tf',
    '54 740 Td',
    `(${safeTitle}) Tj`,
    '/F1 11 Tf',
    '0 -26 Td',
    `(Filename: ${safeFilename}   Category: ${safeCategory}) Tj`,
    '0 -20 Td',
    `(Uploaded: ${escapePdfText(doc.uploaded_at)}) Tj`,
    '0 -24 Td',
    `(${safeNotes}) Tj`,
    '0 -28 Td',
    '(Folio360 Mock Document Storage Preview) Tj',
    'ET',
  ].join('\n');
  const streamBytes = MOCK_PDF_ENCODER.encode(contentStream);

  const header = '%PDF-1.4\n';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  const parts: string[] = [header];
  const offsets: number[] = [];
  let byteOffset = MOCK_PDF_ENCODER.encode(header).length;
  for (const obj of objects) {
    offsets.push(byteOffset);
    parts.push(obj);
    byteOffset += MOCK_PDF_ENCODER.encode(obj).length;
  }

  const xrefOffset = byteOffset;
  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.map((off) => `${String(off).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`,
    `startxref\n${xrefOffset}\n%%EOF\n`,
  ];
  return new Blob([...parts, ...xrefLines], { type: 'application/pdf' });
}

function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, payload: Uint8Array): ArrayBuffer {
  const chunk = new Uint8Array(new ArrayBuffer(12 + payload.length));
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(payload, 8);
  const crc = crc32Bytes(chunk.subarray(4, 8 + payload.length));
  view.setUint32(8 + payload.length, crc, false);
  return chunk.buffer;
}

function buildFallbackPngBlob(): Blob {
  const sig = new Uint8Array(new ArrayBuffer(8));
  sig.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const rawScanline = new Uint8Array([0x00, 0x20, 0x45, 0x35]);
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < rawScanline.length; i += 1) {
    s1 = (s1 + rawScanline[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  const zlibStream = new Uint8Array(2 + 5 + rawScanline.length + 4);
  zlibStream[0] = 0x78;
  zlibStream[1] = 0x01;
  zlibStream[2] = 0x01;
  zlibStream[3] = rawScanline.length;
  zlibStream[4] = 0x00;
  zlibStream[5] = rawScanline.length ^ 0xff;
  zlibStream[6] = 0xff;
  zlibStream.set(rawScanline, 7);
  new DataView(zlibStream.buffer).setUint32(7 + rawScanline.length, adler, false);
  return new Blob(
    [sig.buffer, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlibStream), pngChunk('IEND', new Uint8Array(0))],
    { type: 'image/png' },
  );
}

const FALLBACK_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xda, 0x00, 0x08,
  0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
]);

function getMockDocumentBlob(userId: string, doc: Document): Blob {
  const existing = mockDocumentBlobs.get(`${userId}:${doc.id}`);
  if (existing) return existing;
  if (doc.mime_type === 'image/png') return buildFallbackPngBlob();
  if (doc.mime_type === 'image/jpeg') {
    return new Blob([FALLBACK_JPEG_BYTES], { type: 'image/jpeg' });
  }
  return buildValidMockPdf(doc);
}

function revokeMockDocumentUrls(storageKey: string): void {
  const urls = mockDocumentObjectUrls.get(storageKey);
  if (!urls) return;
  for (const url of urls) {
    URL.revokeObjectURL(url);
  }
  mockDocumentObjectUrls.delete(storageKey);
}

function issueMockDocumentBlobUrl(
  userId: string,
  doc: Document,
  ttlMs = MOCK_SIGNED_URL_TTL_MS,
): { url: string; expiresAt: string } {
  const storageKey = `${userId}:${doc.id}`;
  const blob = getMockDocumentBlob(userId, doc);
  const url = URL.createObjectURL(blob);
  let activeSet = mockDocumentObjectUrls.get(storageKey);
  if (!activeSet) {
    activeSet = new Set<string>();
    mockDocumentObjectUrls.set(storageKey, activeSet);
  }
  activeSet.add(url);
  const timer = setTimeout(() => {
    URL.revokeObjectURL(url);
    activeSet?.delete(url);
    if (activeSet && activeSet.size === 0) {
      mockDocumentObjectUrls.delete(storageKey);
    }
  }, ttlMs);
  (timer as { unref?: () => void }).unref?.();
  return {
    url,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
  };
}

function assertMockDocumentReady(doc: Document): void {
  if (doc.processing_status === 'rejected') {
    throw new ApiClientError(
      403,
      'DOCUMENT_REJECTED',
      'This document was rejected during security scanning and cannot be accessed.',
    );
  }
  if (doc.processing_status === 'scan_failed') {
    throw new ApiClientError(
      409,
      'DOCUMENT_SCAN_FAILED',
      'Security scanning failed for this document. Please rescan or re-upload.',
    );
  }
  if (doc.processing_status !== 'ready') {
    throw new ApiClientError(
      409,
      'DOCUMENT_NOT_READY',
      'Document is still undergoing security validation and is not yet available.',
    );
  }
}

function buildMockExtractionPayload(doc: Document): DocumentExtractionPayload {
  if (doc.category === 'marksheet') {
    return {
      document_type: 'marksheet',
      is_verified: false,
      summary: `Extracted unverified marksheet summary for "${doc.title}".`,
      confidence: 0.91,
      uncertain_fields: [],
      extracted_text_excerpt: `Academic Record: ${doc.original_filename}`,
      marksheet: {
        institution_name: 'Mock University Institute',
        student_name: null,
        program_or_course: 'B.E. Computer Science & Engineering',
        semester_or_exam: doc.title,
        academic_year: null,
        subjects: [
          {
            subject_name: 'Core Computer Science',
            subject_code: 'CS501',
            marks_obtained: 88,
            max_marks: 100,
            grade: 'A',
            raw_mark_text: '88/100',
            uncertain: false,
          },
        ],
        total_marks_obtained: 88,
        total_max_marks: 100,
        result_status: 'PASS',
      },
      certificate: null,
    };
  }
  if (doc.category === 'certificate') {
    return {
      document_type: 'certificate',
      is_verified: false,
      summary: `Extracted unverified certificate details for "${doc.title}".`,
      confidence: 0.89,
      uncertain_fields: [],
      extracted_text_excerpt: `Certificate: ${doc.original_filename}`,
      marksheet: null,
      certificate: {
        certificate_title: doc.title,
        issuing_institution: 'Mock Academic Board',
        recipient_name: null,
        award_or_qualification: 'Certificate of Achievement',
        issue_date: null,
      },
    };
  }
  return {
    document_type: 'other',
    is_verified: false,
    summary: `Analyzed "${doc.title}" (${doc.category}); structured fields not applicable.`,
    confidence: 0.85,
    uncertain_fields: [],
    extracted_text_excerpt: null,
    marksheet: null,
    certificate: null,
  };
}

function getOrCreateProfile(user: CurrentUser): Profile {
  const existing = mockProfiles.get(user.id);
  if (existing) {
    return {
      ...existing,
      slug: user.slug,
      public_url: user.slug ? `https://folio360.in/@${user.slug}` : '',
      avatar_url: user.avatar_url,
    };
  }
  const fresh: Profile = {
    user_id: user.id,
    slug: user.slug,
    public_url: user.slug ? `https://folio360.in/@${user.slug}` : '',
    full_name: user.full_name,
    date_of_birth: null,
    headline: null,
    bio: null,
    avatar_url: user.avatar_url,
    location: null,
    contact_email: null,
    phone: null,
    website: null,
    links: { other: [] },
    interests: [],
    current_activities: [],
    profile_completed: Boolean(user.profile_completed),
    updated_at: new Date().toISOString(),
  };
  mockProfiles.set(user.id, fresh);
  saveMockProfiles(mockProfiles);
  return fresh;
}

function getOrCreateVisibility(userId: string): PublicSettings {
  const existing = mockVisibilities.get(userId);
  if (existing) return existing;
  const fresh: PublicSettings = {
    public_enabled: false,
    public_sections: {
      education: true,
      projects: true,
      skills: true,
      certificates: true,
      experience: true,
      achievements: true,
      academics_cgpa: false,
    },
    public_contact: {
      show_email: false,
      show_phone: false,
      show_location: false,
    },
  };
  mockVisibilities.set(userId, fresh);
  saveMockVisibilities(mockVisibilities);
  return fresh;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

let activeMockEmail: string | null = readMockSessionFlag();
let mockPreferences: Preferences = structuredClone(MOCK_PREFERENCES);

function delay(ms = 140): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function paginate<T>(items: T[], options: RequestOptions): Paginated<T> {
  const page = Number(options.query?.page ?? 1) || 1;
  const pageSize = Number(options.query?.page_size ?? 20) || 20;
  const start = (page - 1) * pageSize;
  const slice = items.slice(start, start + pageSize);
  return {
    items: slice,
    page,
    page_size: pageSize,
    total: items.length,
    total_pages: Math.max(1, Math.ceil(items.length / pageSize)),
  };
}

function getSignedInAccount(): MockAccountRecord | null {
  if (!activeMockEmail) return null;
  return mockAccounts.get(activeMockEmail.toLowerCase()) ?? null;
}

function requireMockAuth(options: RequestOptions): MockAccountRecord {
  if (options.skipAuth) {
    return mockAccounts.get(MOCK_USER.email.toLowerCase())!;
  }
  const acct = getSignedInAccount();
  if (!tokenStore.getAccessToken() || !acct) {
    throw new ApiClientError(401, 'UNAUTHENTICATED', 'Authentication required.');
  }
  return acct;
}

async function handleMockRequest(
  method: string,
  path: string,
  options: RequestOptions,
): Promise<unknown> {
  await delay();

  // --- Health ---
  if (method === 'GET' && path === '/health') {
    return { status: 'ok', db: 'mock', storage: 'mock' };
  }

  // --- Auth ---
  if (method === 'POST' && path === '/auth/register') {
    const body = (options.body ?? {}) as {
      email?: string;
      password?: string;
      full_name?: string;
    };
    const email = (body.email ?? '').trim().toLowerCase();
    const fullName = (body.full_name ?? '').trim();
    const password = body.password ?? '';

    if (!fullName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiClientError(422, 'VALIDATION_ERROR', 'Please provide a valid name and email.', [
        { field: 'email', issue: 'Invalid email format.' },
      ]);
    }
    if (password.length < 12 || password.length > 128) {
      throw new ApiClientError(422, 'VALIDATION_ERROR', 'Password must be 12–128 characters.', [
        { field: 'password', issue: 'Password must be between 12 and 128 characters.' },
      ]);
    }
    if (mockAccounts.has(email)) {
      throw new ApiClientError(409, 'EMAIL_TAKEN', 'An account with this email already exists.', [
        { field: 'email', issue: 'Email address is already registered.' },
      ]);
    }

    const newUser: CurrentUser = {
      id: crypto.randomUUID(),
      email,
      email_verified: false,
      full_name: fullName,
      slug: '',
      avatar_url: null,
      has_password: true,
      linked_providers: [],
      profile_completed: false,
      created_at: new Date().toISOString(),
    };

    mockAccounts.set(email, { user: newUser, password });
    saveMockAccounts(mockAccounts);

    // Unverified accounts do not receive an active workspace session
    return {
      access_token: '',
      token_type: 'bearer',
      expires_in: 0,
      user: newUser,
    };
  }

  if (method === 'POST' && path === '/auth/login') {
    const body = (options.body ?? {}) as { email?: string; password?: string };
    const email = (body.email ?? '').trim().toLowerCase();
    const password = body.password ?? '';

    if (!email || !password) {
      throw new ApiClientError(422, 'VALIDATION_ERROR', 'Email and password are required.');
    }

    const acct = mockAccounts.get(email);
    if (!acct || acct.password !== password) {
      throw new ApiClientError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (!acct.user.email_verified) {
      throw new ApiClientError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Please verify your email address before signing in.',
      );
    }

    activeMockEmail = email;
    writeMockSessionFlag(email);

    return {
      access_token: 'mock-access-token-web',
      token_type: 'bearer',
      expires_in: 900,
      user: acct.user,
    };
  }

  if (method === 'POST' && path === '/auth/verify-email') {
    const body = (options.body ?? {}) as { token?: string };
    const token = (body.token ?? '').trim();

    if (!token) {
      throw new ApiClientError(400, 'BAD_REQUEST', 'Verification token is missing.');
    }
    if (token === 'expired' || token === 'mock-verify-expired') {
      throw new ApiClientError(
        400,
        'TOKEN_EXPIRED',
        'This verification link has expired. Request a new verification email below.',
      );
    }
    if (token === 'invalid' || token === 'mock-verify-invalid') {
      throw new ApiClientError(
        400,
        'BAD_REQUEST',
        'This verification link is invalid.',
      );
    }
    if (token === 'used' || token === 'mock-verify-used') {
      throw new ApiClientError(
        409,
        'TOKEN_ALREADY_USED',
        'This verification link has already been used.',
      );
    }

    if (token === 'valid' || token === 'mock-verify-valid') {
      // Verify the most recently created unverified user, or fallback to MOCK_USER
      let target: MockAccountRecord | undefined;
      for (const acct of mockAccounts.values()) {
        if (!acct.user.email_verified) {
          target = acct;
        }
      }
      if (!target) {
        target = mockAccounts.get(MOCK_USER.email.toLowerCase());
      }
      if (target) {
        target.user = { ...target.user, email_verified: true };
        saveMockAccounts(mockAccounts);
        return target.user;
      }
    }

    throw new ApiClientError(
      400,
      'BAD_REQUEST',
      'Verification token could not be recognized.',
    );
  }

  if (method === 'POST' && path === '/auth/resend-verification') {
    return undefined;
  }

  if (method === 'POST' && path === '/auth/forgot-password') {
    // Always succeed neutrally regardless of whether email exists
    return undefined;
  }

  if (method === 'POST' && path === '/auth/reset-password') {
    const body = (options.body ?? {}) as { token?: string; new_password?: string };
    const token = (body.token ?? '').trim();
    const newPassword = body.new_password ?? '';

    if (!token) {
      throw new ApiClientError(400, 'BAD_REQUEST', 'Reset token is missing.');
    }
    if (token === 'expired' || token === 'mock-reset-expired') {
      throw new ApiClientError(
        400,
        'TOKEN_EXPIRED',
        'This password reset link has expired. Request a new reset link.',
      );
    }
    if (token === 'invalid' || token === 'mock-reset-invalid') {
      throw new ApiClientError(
        400,
        'BAD_REQUEST',
        'This password reset link is invalid or has already been used.',
      );
    }
    if (newPassword.length < 12 || newPassword.length > 128) {
      throw new ApiClientError(422, 'VALIDATION_ERROR', 'Password must be 12–128 characters.', [
        { field: 'new_password', issue: 'Password must be between 12 and 128 characters.' },
      ]);
    }
    if (token === 'valid' || token === 'mock-reset-valid') {
      const demo = mockAccounts.get(MOCK_USER.email.toLowerCase());
      if (demo) {
        demo.password = newPassword;
        saveMockAccounts(mockAccounts);
      }
      return undefined;
    }

    throw new ApiClientError(400, 'BAD_REQUEST', 'Reset token could not be recognized.');
  }

  if (method === 'POST' && path === '/auth/oauth/exchange') {
    // Never fake OAuth success without backend OAuth endpoints
    throw new ApiClientError(
      503,
      'OAUTH_UNAVAILABLE',
      'OAuth authentication requires the Folio360 backend OAuth endpoints, which are unavailable in mock mode.',
    );
  }

  if (method === 'POST' && path === '/auth/refresh') {
    const acct = getSignedInAccount();
    if (!acct) {
      throw new ApiClientError(401, 'UNAUTHENTICATED', 'No active session.');
    }
    return {
      access_token: 'mock-access-token-refreshed',
      token_type: 'bearer',
      expires_in: 900,
    };
  }

  if (method === 'POST' && path === '/auth/logout') {
    activeMockEmail = null;
    writeMockSessionFlag(null);
    return undefined;
  }

  if (method === 'POST' && path === '/auth/sessions/revoke-others') {
    requireMockAuth(options);
    return undefined;
  }

  if (method === 'GET' && path === '/auth/me') {
    const acct = requireMockAuth(options);
    return acct.user;
  }

  // All remaining routes except /public/* and /sharing/access/* require auth
  if (!path.startsWith('/public/') && !path.startsWith('/sharing/access/')) {
    requireMockAuth(options);
  }

  // --- Analytics & Activity ---
  if (method === 'GET' && path === '/analytics/dashboard') {
    const acct = getSignedInAccount();
    const firstName = acct?.user.full_name.split(' ')[0] || MOCK_DASHBOARD.first_name;
    const docsCount = acct ? getOrCreateDocuments(acct.user.id).length : MOCK_DOCUMENTS.length;
    const eduCount = acct ? getOrCreateEducations(acct.user.id).length : MOCK_EDUCATION.length;
    return {
      ...MOCK_DASHBOARD,
      first_name: firstName,
      counts: {
        ...MOCK_DASHBOARD.counts,
        documents: docsCount,
        education: eduCount,
      },
    };
  }

  if (method === 'GET' && path === '/activity') {
    return paginate(MOCK_ACTIVITY, options);
  }

  // --- Profile & Preferences ---
  if (method === 'GET' && path === '/profile/me') {
    const acct = requireMockAuth(options);
    return getOrCreateProfile(acct.user);
  }

  if (method === 'PATCH' && path === '/profile/me') {
    const acct = requireMockAuth(options);
    const current = getOrCreateProfile(acct.user);
    const patch = options.body as ProfileUpdate;
    const updated: Profile = {
      ...current,
      ...patch,
      links: patch.links
        ? {
            linkedin: patch.links.linkedin,
            github: patch.links.github,
            other: patch.links.other ?? current.links.other,
          }
        : current.links,
      updated_at: new Date().toISOString(),
    };
    mockProfiles.set(acct.user.id, updated);
    saveMockProfiles(mockProfiles);
    if (
      (patch.full_name && patch.full_name !== acct.user.full_name) ||
      (typeof patch.profile_completed === 'boolean' &&
        patch.profile_completed !== acct.user.profile_completed)
    ) {
      acct.user = {
        ...acct.user,
        full_name: patch.full_name ?? acct.user.full_name,
        profile_completed:
          typeof patch.profile_completed === 'boolean'
            ? patch.profile_completed
            : acct.user.profile_completed,
      };
      saveMockAccounts(mockAccounts);
    }
    return updated;
  }

  if (method === 'POST' && path === '/profile/me/avatar') {
    const acct = requireMockAuth(options);
    const formData = options.body;
    if (!(formData instanceof FormData)) {
      throw new ApiClientError(400, 'BAD_REQUEST', 'Expected multipart/form-data upload.');
    }
    const file = formData.get('file');
    if (!(file instanceof File)) {
      throw new ApiClientError(422, 'VALIDATION_ERROR', 'Avatar image file is required.');
    }
    const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowedTypes.has(file.type)) {
      throw new ApiClientError(
        415,
        'UNSUPPORTED_FILE_TYPE',
        'Unsupported image format. Use JPEG, PNG, or WebP.',
      );
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new ApiClientError(413, 'FILE_TOO_LARGE', 'Image exceeds the 5 MB maximum limit.');
    }

    const avatarUrl = await fileToDataUrl(file);
    acct.user = { ...acct.user, avatar_url: avatarUrl };
    saveMockAccounts(mockAccounts);
    const current = getOrCreateProfile(acct.user);
    const updated: Profile = {
      ...current,
      avatar_url: avatarUrl,
      updated_at: new Date().toISOString(),
    };
    mockProfiles.set(acct.user.id, updated);
    saveMockProfiles(mockProfiles);
    return { avatar_url: avatarUrl };
  }

  if (method === 'DELETE' && path === '/profile/me/avatar') {
    const acct = requireMockAuth(options);
    acct.user = { ...acct.user, avatar_url: null };
    saveMockAccounts(mockAccounts);
    const current = getOrCreateProfile(acct.user);
    const updated: Profile = {
      ...current,
      avatar_url: null,
      updated_at: new Date().toISOString(),
    };
    mockProfiles.set(acct.user.id, updated);
    saveMockProfiles(mockProfiles);
    return undefined;
  }

  if (method === 'GET' && path === '/profile/me/completeness') {
    return MOCK_COMPLETENESS;
  }

  if (method === 'GET' && path === '/profile/me/preferences') {
    return mockPreferences;
  }

  if (method === 'PATCH' && path === '/profile/me/preferences') {
    mockPreferences = { ...mockPreferences, ...(options.body as Partial<Preferences>) };
    return mockPreferences;
  }

  if (method === 'GET' && path === '/profile/me/visibility') {
    const acct = requireMockAuth(options);
    return getOrCreateVisibility(acct.user.id);
  }

  if (method === 'PATCH' && path === '/profile/me/visibility') {
    const acct = requireMockAuth(options);
    const current = getOrCreateVisibility(acct.user.id);
    const patch = options.body as Partial<PublicSettings>;
    const updated: PublicSettings = {
      ...current,
      ...patch,
      public_sections: patch.public_sections
        ? { ...current.public_sections, ...patch.public_sections }
        : current.public_sections,
      public_contact: patch.public_contact
        ? { ...current.public_contact, ...patch.public_contact }
        : current.public_contact,
    };
    mockVisibilities.set(acct.user.id, updated);
    saveMockVisibilities(mockVisibilities);
    return updated;
  }

  if (method === 'GET' && path === '/profile/slug-availability') {
    const slug = String(options.query?.slug ?? '');
    const reserved = new Set([
      'api',
      'login',
      'register',
      'auth',
      'explore',
      'settings',
      'admin',
      'workspace',
      'onboarding',
      'share',
    ]);
    if (!slug || slug.length < 3 || slug.length > 30) {
      return { slug, available: false, reason: 'Username must be 3–30 characters.' };
    }
    if (!/^[a-z0-9_]{3,30}$/.test(slug)) {
      return {
        slug,
        available: false,
        reason: 'Use only lowercase letters, numbers, and underscores.',
      };
    }
    if (reserved.has(slug)) {
      return { slug, available: false, reason: 'This username is reserved.' };
    }
    const current = getSignedInAccount();
    for (const acct of mockAccounts.values()) {
      if (acct.user.slug === slug && acct.user.id !== current?.user.id) {
        return { slug, available: false, reason: 'This username is already taken.' };
      }
    }
    return { slug, available: true };
  }

  if (method === 'PATCH' && path === '/profile/me/slug') {
    const acct = requireMockAuth(options);
    const body = (options.body ?? {}) as { slug?: string };
    const slug = (body.slug ?? '').trim();
    if (!/^[a-z0-9_]{3,30}$/.test(slug)) {
      throw new ApiClientError(
        422,
        'VALIDATION_ERROR',
        'Use 3–30 lowercase letters, numbers, and underscores only.',
        [{ field: 'slug', issue: 'Invalid username format.' }],
      );
    }
    for (const other of mockAccounts.values()) {
      if (other.user.slug === slug && other.user.id !== acct.user.id) {
        throw new ApiClientError(409, 'SLUG_TAKEN', 'This username is already taken.');
      }
    }
    acct.user = { ...acct.user, slug };
    saveMockAccounts(mockAccounts);
    const current = getOrCreateProfile(acct.user);
    const updated: Profile = {
      ...current,
      slug,
      public_url: `https://folio360.in/@${slug}`,
      updated_at: new Date().toISOString(),
    };
    mockProfiles.set(acct.user.id, updated);
    saveMockProfiles(mockProfiles);
    return updated;
  }

  // --- Education ---
  if (path === '/education') {
    const acct = requireMockAuth(options);
    const items = getOrCreateEducations(acct.user.id);
    if (method === 'GET') {
      return paginate(sortEducationTimeline(items), options);
    }
    if (method === 'POST') {
      const body = (options.body ?? {}) as Partial<EducationCreate>;
      const startYear = Number(body.start_year);
      const startMonth = body.start_month ?? null;
      const isCurrent = Boolean(body.is_current);
      const endYear = isCurrent ? null : body.end_year ?? null;
      const endMonth = isCurrent ? null : body.end_month ?? null;

      if (!body.institution?.trim() || !body.degree?.trim() || !Number.isInteger(startYear)) {
        throw new ApiClientError(
          422,
          'VALIDATION_ERROR',
          'Institution, degree, and valid start year are required.',
        );
      }
      if (!isCurrent && endYear != null) {
        if (
          endYear < startYear ||
          (endYear === startYear && (endMonth ?? 12) < (startMonth ?? 1))
        ) {
          throw new ApiClientError(422, 'VALIDATION_ERROR', 'End date cannot precede start date.');
        }
      }

      const now = new Date().toISOString();
      const created: Education = {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `ed-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
        institution: body.institution.trim(),
        university_or_board: body.university_or_board?.trim() || null,
        education_level: body.education_level ?? 'undergraduate',
        degree: body.degree.trim(),
        programme: body.programme ?? undefined,
        branch: body.branch?.trim() || undefined,
        specialization: body.specialization?.trim() || undefined,
        country: body.country?.trim() || null,
        state: body.state?.trim() || null,
        start_month: startMonth,
        start_year: startYear,
        end_month: endMonth,
        end_year: endYear,
        is_current: isCurrent,
        description: body.description?.trim() || null,
        scheme_id: body.scheme_id ?? null,
        result_type: body.result_type ?? 'none',
        result_value: body.result_value ?? null,
        result_source: 'manual',
        computed_cgpa: null,
        show_result_publicly: Boolean(body.show_result_publicly),
        achievements: body.achievements ?? [],
        documents: resolveDocumentRefs(acct.user.id, body.document_ids),
        visibility: body.visibility ?? 'public',
        created_at: now,
        updated_at: now,
      };
      const updatedList = [created, ...items];
      mockEducations.set(acct.user.id, updatedList);
      saveMockEducations(mockEducations);
      syncDocumentAttachments(acct.user.id);
      return created;
    }
  }

  if (path.startsWith('/education/')) {
    const acct = requireMockAuth(options);
    const eduId = decodeURIComponent(path.replace('/education/', ''));
    const items = getOrCreateEducations(acct.user.id);
    const index = items.findIndex((item) => item.id === eduId);
    if (index === -1) {
      throw new ApiClientError(404, 'NOT_FOUND', 'Education record not found.');
    }
    if (method === 'GET') {
      return items[index];
    }
    if (method === 'PATCH') {
      const body = (options.body ?? {}) as Partial<EducationCreate>;
      const existing = items[index];
      const nextCurrent = body.is_current ?? existing.is_current;
      const nextStartYear = body.start_year ?? existing.start_year;
      const nextStartMonth = body.start_month !== undefined ? body.start_month : existing.start_month;
      const nextEndYear = nextCurrent
        ? null
        : body.end_year !== undefined
          ? body.end_year
          : existing.end_year;
      const nextEndMonth = nextCurrent
        ? null
        : body.end_month !== undefined
          ? body.end_month
          : existing.end_month;

      if (!nextCurrent && nextEndYear != null && nextStartYear != null) {
        if (
          nextEndYear < nextStartYear ||
          (nextEndYear === nextStartYear && (nextEndMonth ?? 12) < (nextStartMonth ?? 1))
        ) {
          throw new ApiClientError(422, 'VALIDATION_ERROR', 'End date cannot precede start date.');
        }
      }

      const updated: Education = {
        ...existing,
        ...body,
        institution: body.institution !== undefined ? body.institution.trim() : existing.institution,
        university_or_board:
          body.university_or_board !== undefined
            ? body.university_or_board?.trim() || null
            : existing.university_or_board,
        degree: body.degree !== undefined ? body.degree.trim() : existing.degree,
        branch: body.branch !== undefined ? body.branch?.trim() || undefined : existing.branch,
        specialization:
          body.specialization !== undefined
            ? body.specialization?.trim() || undefined
            : existing.specialization,
        country: body.country !== undefined ? body.country?.trim() || null : existing.country,
        state: body.state !== undefined ? body.state?.trim() || null : existing.state,
        description:
          body.description !== undefined
            ? body.description?.trim() || null
            : existing.description,
        is_current: nextCurrent,
        start_month: nextStartMonth,
        start_year: nextStartYear,
        end_month: nextEndMonth,
        end_year: nextEndYear,
        documents:
          body.document_ids !== undefined
            ? resolveDocumentRefs(acct.user.id, body.document_ids)
            : existing.documents,
        updated_at: new Date().toISOString(),
      };
      const nextList = items.map((item) => (item.id === eduId ? updated : item));
      mockEducations.set(acct.user.id, nextList);
      saveMockEducations(mockEducations);
      syncDocumentAttachments(acct.user.id);
      return updated;
    }
    if (method === 'DELETE') {
      const nextList = items.filter((item) => item.id !== eduId);
      mockEducations.set(acct.user.id, nextList);
      saveMockEducations(mockEducations);
      syncDocumentAttachments(acct.user.id);
      return undefined;
    }
  }

  // --- Documents ---
  if (path === '/documents/categories' && method === 'GET') {
    requireMockAuth(options);
    return { items: MOCK_DOCUMENT_CATEGORIES };
  }

  if (path === '/documents') {
    const acct = requireMockAuth(options);
    const docs = getOrCreateDocuments(acct.user.id);
    if (method === 'GET') {
      const q = String(options.query?.q ?? '').trim().toLowerCase();
      const cat = options.query?.category ? String(options.query.category) : '';
      const filtered = docs.filter((d) => {
        if (cat && d.category !== cat) return false;
        if (
          q &&
          !d.title.toLowerCase().includes(q) &&
          !d.original_filename.toLowerCase().includes(q) &&
          !(d.notes ?? '').toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
      return paginate(filtered, options);
    }
    if (method === 'POST') {
      const formData = options.body;
      if (!(formData instanceof FormData)) {
        throw new ApiClientError(400, 'BAD_REQUEST', 'Expected multipart/form-data upload.');
      }
      const file = formData.get('file');
      if (!(file instanceof File)) {
        throw new ApiClientError(422, 'VALIDATION_ERROR', 'Document file is required.');
      }
      if (file.size === 0) {
        throw new ApiClientError(422, 'VALIDATION_ERROR', 'Uploaded file must not be empty.');
      }
      const allowed = new Set(['application/pdf', 'image/jpeg', 'image/png']);
      if (!allowed.has(file.type)) {
        throw new ApiClientError(
          415,
          'UNSUPPORTED_FILE_TYPE',
          'Unsupported document format. Upload PDF, JPEG, or PNG.',
        );
      }
      if (file.size > 10 * 1024 * 1024) {
        throw new ApiClientError(413, 'FILE_TOO_LARGE', 'File exceeds the 10 MB maximum limit.');
      }

      const rawCategory = String(formData.get('category') ?? 'other') as DocumentCategory;
      const rawTitle = String(formData.get('title') ?? '').trim();
      const rawNotes = formData.get('notes');
      const notes =
        typeof rawNotes === 'string' && rawNotes.trim() ? rawNotes.trim() : null;
      const rawShowInEdu = formData.get('show_in_education');
      const showInEducation =
        rawShowInEdu !== null ? String(rawShowInEdu) !== 'false' : true;
      const fallbackTitle = file.name.replace(/\.[^.]+$/, '') || file.name;
      const now = new Date().toISOString();
      const created: Document = {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `doc-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
        user_id: acct.user.id,
        title: rawTitle || fallbackTitle,
        original_filename: file.name,
        category: rawCategory || 'other',
        mime_type: file.type as Document['mime_type'],
        size_bytes: file.size,
        page_count: null,
        sha256: Date.now().toString(16).padStart(64, '0'),
        notes,
        processing_status: 'ready',
        failure_reason: null,
        show_in_education: showInEducation,
        attached_to: [],
        uploaded_at: now,
        updated_at: now,
      };
      const nextDocs = [created, ...docs];
      mockDocuments.set(acct.user.id, nextDocs);
      saveMockDocuments(mockDocuments);
      mockDocumentBlobs.set(`${acct.user.id}:${created.id}`, file);
      return { document: created, processing_job: null };
    }
  }

  if (path.startsWith('/documents/') && path !== '/documents/categories') {
    const acct = requireMockAuth(options);
    const subParts = path.slice('/documents/'.length).split('/');
    const docId = decodeURIComponent(subParts[0] ?? '');
    const action = subParts[1];
    const subAction = subParts[2];
    const docs = getOrCreateDocuments(acct.user.id);
    const idx = docs.findIndex((d) => d.id === docId);
    if (idx === -1) {
      throw new ApiClientError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
    }
    const targetDoc = docs[idx];

    if (action === 'preview' && method === 'GET') {
      assertMockDocumentReady(targetDoc);
      const { url, expiresAt } = issueMockDocumentBlobUrl(acct.user.id, targetDoc);
      return {
        url,
        expires_at: expiresAt,
        mime_type: targetDoc.mime_type,
      };
    }

    if (action === 'download' && method === 'GET') {
      assertMockDocumentReady(targetDoc);
      const { url, expiresAt } = issueMockDocumentBlobUrl(acct.user.id, targetDoc);
      return {
        url,
        expires_at: expiresAt,
      };
    }

    if (action === 'rescan' && method === 'POST') {
      if (
        targetDoc.processing_status !== 'pending_scan' &&
        targetDoc.processing_status !== 'scan_failed'
      ) {
        throw new ApiClientError(
          409,
          'DOCUMENT_RESCAN_NOT_ALLOWED',
          'Only pending or failed documents can be rescanned.',
        );
      }
      const updated: Document = {
        ...targetDoc,
        processing_status: 'ready',
        failure_reason: null,
        updated_at: new Date().toISOString(),
      };
      mockDocuments.set(
        acct.user.id,
        docs.map((d) => (d.id === docId ? updated : d)),
      );
      saveMockDocuments(mockDocuments);
      return updated;
    }

    if (action === 'analysis') {
      const userAnalyses = getOrCreateAnalyses(acct.user.id);

      if (subAction === 'retry' && method === 'POST') {
        assertMockDocumentReady(targetDoc);
        const existing = userAnalyses[docId];
        if (!existing) {
          throw new ApiClientError(
            404,
            'ANALYSIS_NOT_FOUND',
            'No analysis record found for this document.',
          );
        }
        if (existing.status !== 'pending' && existing.status !== 'failed') {
          throw new ApiClientError(
            409,
            'ANALYSIS_RETRY_NOT_ALLOWED',
            'Only pending or failed document analyses can be retried.',
          );
        }
        if (existing.attempts >= 3) {
          throw new ApiClientError(
            409,
            'ANALYSIS_RETRIES_EXHAUSTED',
            'Maximum AI analysis retry attempts reached for this document.',
          );
        }
        const now = new Date().toISOString();
        const extraction = buildMockExtractionPayload(targetDoc);
        const retried: DocumentAnalysisResponse = {
          ...existing,
          status: 'completed',
          document_type: extraction.document_type,
          is_verified: false,
          attempts: existing.attempts + 1,
          summary: extraction.summary,
          extracted_data: extraction,
          confidence: extraction.confidence,
          uncertain_fields: extraction.uncertain_fields,
          failure_reason: null,
          started_at: now,
          completed_at: now,
          updated_at: now,
        };
        userAnalyses[docId] = retried;
        saveMockAnalyses(mockAnalyses);
        return retried;
      }

      if (!subAction && method === 'GET') {
        const existing = userAnalyses[docId];
        if (!existing) {
          throw new ApiClientError(
            404,
            'ANALYSIS_NOT_FOUND',
            'No analysis record found for this document.',
          );
        }
        return existing;
      }

      if (!subAction && method === 'POST') {
        assertMockDocumentReady(targetDoc);
        const existing = userAnalyses[docId];
        if (existing) {
          if (existing.status === 'processing') {
            throw new ApiClientError(
              409,
              'ANALYSIS_IN_PROGRESS',
              'Document analysis is currently in progress.',
            );
          }
          if (existing.status === 'completed') {
            throw new ApiClientError(
              409,
              'ANALYSIS_ALREADY_COMPLETED',
              'Document analysis has already completed.',
            );
          }
          throw new ApiClientError(
            409,
            'ANALYSIS_ALREADY_EXISTS',
            'An analysis record already exists for this document. Use retry to re-run it.',
          );
        }

        const now = new Date().toISOString();
        const extraction = buildMockExtractionPayload(targetDoc);
        const createdAnalysis: DocumentAnalysisResponse = {
          id:
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `da-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
          document_id: docId,
          status: 'completed',
          document_type: extraction.document_type,
          is_verified: false,
          provider_name: 'mock',
          model_name: 'mock-academic-v1',
          analyzer_version: 'stage6-v1',
          attempts: 1,
          summary: extraction.summary,
          extracted_data: extraction,
          confidence: extraction.confidence,
          uncertain_fields: extraction.uncertain_fields,
          failure_reason: null,
          started_at: now,
          completed_at: now,
          created_at: now,
          updated_at: now,
        };
        userAnalyses[docId] = createdAnalysis;
        saveMockAnalyses(mockAnalyses);
        return createdAnalysis;
      }
    }

    if (!action && method === 'GET') return targetDoc;
    if (!action && method === 'PATCH') {
      const body = (options.body ?? {}) as {
        title?: string;
        category?: DocumentCategory;
        notes?: string | null;
        show_in_education?: boolean;
      };
      const updated: Document = {
        ...targetDoc,
        title: body.title !== undefined ? body.title.trim() || targetDoc.title : targetDoc.title,
        category: body.category ?? targetDoc.category,
        notes: body.notes !== undefined ? body.notes : targetDoc.notes,
        show_in_education:
          body.show_in_education !== undefined
            ? body.show_in_education
            : targetDoc.show_in_education,
        updated_at: new Date().toISOString(),
      };
      const nextDocs = docs.map((d) => (d.id === docId ? updated : d));
      mockDocuments.set(acct.user.id, nextDocs);
      saveMockDocuments(mockDocuments);
      return updated;
    }
    if (!action && method === 'DELETE') {
      const userEducations = getOrCreateEducations(acct.user.id);
      const linkedEdus = userEducations.filter((edu) =>
        (edu.documents ?? []).some((ref) => ref.id === docId),
      );
      const linkedCount = Math.max(linkedEdus.length, targetDoc.attached_to.length);
      const force = Boolean(options.query?.force);
      if (linkedCount > 0 && !force) {
        throw new ApiClientError(
          409,
          'DOCUMENT_IN_USE',
          'Document is attached to an education record. Unlink it or confirm forced deletion.',
        );
      }
      if (force && linkedEdus.length > 0) {
        const unlinkedEdus = userEducations.map((edu) => ({
          ...edu,
          documents: (edu.documents ?? []).filter((ref) => ref.id !== docId),
        }));
        mockEducations.set(acct.user.id, unlinkedEdus);
        saveMockEducations(mockEducations);
      }
      const userAnalyses = getOrCreateAnalyses(acct.user.id);
      if (userAnalyses[docId]) {
        delete userAnalyses[docId];
        saveMockAnalyses(mockAnalyses);
      }
      const nextDocs = docs.filter((d) => d.id !== docId);
      mockDocuments.set(acct.user.id, nextDocs);
      saveMockDocuments(mockDocuments);
      const storageKey = `${acct.user.id}:${docId}`;
      mockDocumentBlobs.delete(storageKey);
      revokeMockDocumentUrls(storageKey);
      return undefined;
    }
  }

  // --- Projects Portfolio ---
  if (path === '/projects') {
    const acct = requireMockAuth(options);
    const items = getOrCreateProjects(acct.user.id);
    if (method === 'GET') {
      const vis = options.query?.visibility as string | undefined;
      const q = String(options.query?.q ?? '').trim().toLowerCase();
      const filtered = items.filter((item) => {
        if (vis && item.visibility !== vis) return false;
        if (q && !item.title.toLowerCase().includes(q) && !item.summary.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      });
      return paginate(filtered, options);
    }
    if (method === 'POST') {
      const body = (options.body ?? {}) as Partial<ProjectCreate>;
      if (!body.title?.trim() || !body.summary?.trim()) {
        throw new ApiClientError(422, 'VALIDATION_ERROR', 'Title and summary are required.');
      }
      const now = new Date().toISOString();
      const created: Project = {
        id: crypto.randomUUID(),
        title: body.title.trim(),
        summary: body.summary.trim(),
        description: body.description?.trim() || undefined,
        category: body.category?.trim() || 'General',
        technologies: body.technologies ?? [],
        skills: [],
        github_url: body.github_url ?? null,
        live_url: body.live_url ?? null,
        start_date: body.start_date ?? null,
        end_date: body.is_ongoing ? null : (body.end_date ?? null),
        is_ongoing: Boolean(body.is_ongoing),
        images: [],
        report_document: null,
        github_import: null,
        featured: Boolean(body.featured),
        order: body.order ?? 0,
        visibility: body.visibility ?? 'private',
        created_at: now,
        updated_at: now,
      };
      mockProjects.set(acct.user.id, [created, ...items]);
      saveMockProjects(mockProjects);
      return created;
    }
  }

  if (path.startsWith('/projects/')) {
    const acct = requireMockAuth(options);
    const items = getOrCreateProjects(acct.user.id);
    const rest = path.replace('/projects/', '');
    const parts = rest.split('/');
    const projectId = decodeURIComponent(parts[0]);
    const idx = items.findIndex((item) => item.id === projectId);
    if (idx === -1) {
      throw new ApiClientError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }

    if (parts.length === 1) {
      if (method === 'GET') return items[idx];
      if (method === 'PATCH') {
        const body = (options.body ?? {}) as Partial<ProjectCreate>;
        const existing = items[idx];
        const nextOngoing = body.is_ongoing ?? existing.is_ongoing;
        const updated: Project = {
          ...existing,
          title: body.title?.trim() ?? existing.title,
          summary: body.summary?.trim() ?? existing.summary,
          description: body.description !== undefined ? body.description : existing.description,
          category: body.category?.trim() ?? existing.category,
          technologies: body.technologies ?? existing.technologies,
          github_url: body.github_url !== undefined ? body.github_url : existing.github_url,
          live_url: body.live_url !== undefined ? body.live_url : existing.live_url,
          start_date: body.start_date !== undefined ? body.start_date : existing.start_date,
          end_date: nextOngoing ? null : (body.end_date !== undefined ? body.end_date : existing.end_date),
          is_ongoing: nextOngoing,
          featured: body.featured ?? existing.featured,
          order: body.order ?? existing.order,
          visibility: body.visibility ?? existing.visibility,
          updated_at: new Date().toISOString(),
        };
        const next = [...items];
        next[idx] = updated;
        mockProjects.set(acct.user.id, next);
        saveMockProjects(mockProjects);
        return updated;
      }
      if (method === 'DELETE') {
        mockProjects.set(acct.user.id, items.filter((item) => item.id !== projectId));
        saveMockProjects(mockProjects);
        return undefined;
      }
    }

    if (parts[1] === 'images' && parts.length === 2 && method === 'POST') {
      const form = options.body as FormData;
      const file = form.get('file') as File | null;
      const alt = (form.get('alt') as string | null) ?? null;
      const imageUrl = file ? URL.createObjectURL(file) : '';
      const newImage: ProjectImage = {
        id: crypto.randomUUID(),
        url: imageUrl,
        alt,
        order: items[idx].images.length,
      };
      const next = [...items];
      next[idx] = { ...items[idx], images: [...items[idx].images, newImage] };
      mockProjects.set(acct.user.id, next);
      saveMockProjects(mockProjects);
      return newImage;
    }

    if (parts[1] === 'images' && parts.length === 3 && method === 'DELETE') {
      const imageId = decodeURIComponent(parts[2]);
      const next = [...items];
      next[idx] = {
        ...items[idx],
        images: items[idx].images.filter((img) => img.id !== imageId),
      };
      mockProjects.set(acct.user.id, next);
      saveMockProjects(mockProjects);
      return undefined;
    }
  }

  // --- GitHub Integration ---
  if (path === '/github/connection') {
    const acct = requireMockAuth(options);
    if (method === 'GET') {
      return (
        mockGithub.get(acct.user.id) ?? {
          connected: false,
          username: null,
          avatar_url: null,
          connected_at: null,
        }
      );
    }
    if (method === 'DELETE') {
      mockGithub.delete(acct.user.id);
      saveMockGithub(mockGithub);
      return undefined;
    }
  }

  if (path === '/github/connect' && method === 'POST') {
    const acct = requireMockAuth(options);
    const conn: GithubConnection = {
      connected: true,
      username: 'alex-dev',
      avatar_url: null,
      connected_at: new Date().toISOString(),
    };
    mockGithub.set(acct.user.id, conn);
    saveMockGithub(mockGithub);
    return {
      authorization_url: `${window.location.origin}/workspace/projects?github=connected`,
    };
  }

  if (path === '/github/repositories' && method === 'GET') {
    const acct = requireMockAuth(options);
    if (!mockGithub.get(acct.user.id)?.connected) {
      throw new ApiClientError(400, 'GITHUB_NOT_CONNECTED', 'Connect GitHub first.');
    }
    const items = getOrCreateProjects(acct.user.id);
    const importedNames = new Set(
      items.map((p) => p.github_import?.repo_full_name.toLowerCase()).filter(Boolean),
    );
    const q = String(options.query?.q ?? '').trim().toLowerCase();
    const mapped: GithubRepo[] = MOCK_GITHUB_REPOS_CATALOG.filter(
      (r) => !q || r.full_name.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q),
    ).map((r) => ({
      ...r,
      already_imported: importedNames.has(r.full_name.toLowerCase()),
    }));
    return paginate(mapped, options);
  }

  if (path === '/github/repositories/import' && method === 'POST') {
    const acct = requireMockAuth(options);
    const body = (options.body ?? {}) as { repos?: { full_name: string }[] };
    const items = getOrCreateProjects(acct.user.id);
    const importedNames = new Set(
      items.map((p) => p.github_import?.repo_full_name.toLowerCase()).filter(Boolean),
    );
    const created: Project[] = [];
    const skipped: { full_name: string; reason: string }[] = [];
    const now = new Date().toISOString();
    for (const req of body.repos ?? []) {
      const repo = MOCK_GITHUB_REPOS_CATALOG.find(
        (r) => r.full_name.toLowerCase() === req.full_name.toLowerCase(),
      );
      if (!repo) {
        skipped.push({ full_name: req.full_name, reason: 'Repository not found' });
        continue;
      }
      if (importedNames.has(repo.full_name.toLowerCase())) {
        skipped.push({ full_name: repo.full_name, reason: 'Already imported' });
        continue;
      }
      const proj: Project = {
        id: crypto.randomUUID(),
        title: repo.name,
        summary: repo.description ?? `Imported from ${repo.full_name}`,
        description: repo.description ?? undefined,
        category: 'Software',
        technologies: [...Object.keys(repo.languages), ...repo.topics].slice(0, 6),
        skills: [],
        github_url: repo.html_url,
        live_url: repo.homepage,
        start_date: null,
        end_date: null,
        is_ongoing: false,
        images: [],
        report_document: null,
        github_import: { repo_full_name: repo.full_name, imported_at: now },
        featured: false,
        order: items.length + created.length,
        visibility: 'private',
        created_at: now,
        updated_at: now,
      };
      importedNames.add(repo.full_name.toLowerCase());
      created.push(proj);
    }
    if (created.length > 0) {
      mockProjects.set(acct.user.id, [...created, ...items]);
      saveMockProjects(mockProjects);
    }
    return { created, skipped };
  }

  // --- Portfolio Collections ---
  if (method === 'GET' && path === '/skills/me') return paginate(MOCK_SKILLS, options);
  if (method === 'GET' && path === '/certificates') return paginate(MOCK_CERTIFICATES, options);
  if (method === 'GET' && path === '/experience') return paginate(MOCK_EXPERIENCE, options);
  if (method === 'GET' && path === '/resumes/templates') {
    return {
      items: [
        {
          id: '11111111-1111-4111-8111-111111111101',
          key: 'ats_standard',
          name: 'ATS Standard',
          description: 'Clean, single-column ATS-friendly design.',
          preview_image_url: '/templates/ats-standard.png',
        },
        {
          id: '11111111-1111-4111-8111-111111111102',
          key: 'modern_split',
          name: 'Modern Split',
          description: 'Two-column layout with skills sidebar.',
          preview_image_url: '/templates/modern-split.png',
        },
        {
          id: '11111111-1111-4111-8111-111111111103',
          key: 'professional_classic',
          name: 'Professional Classic',
          description: 'Elegant and timeless editorial design.',
          preview_image_url: '/templates/professional-classic.png',
        },
        {
          id: '11111111-1111-4111-8111-111111111104',
          key: 'tech_engineering',
          name: 'Tech & Engineering',
          description: 'Designed for developers and tech roles.',
          preview_image_url: '/templates/tech-engineering.png',
        },
        {
          id: '11111111-1111-4111-8111-111111111105',
          key: 'student_fresher',
          name: 'Student & Fresher',
          description: 'Simple and effective for students and freshers.',
          preview_image_url: '/templates/student-fresher.png',
        },
        {
          id: '11111111-1111-4111-8111-111111111106',
          key: 'executive_profile',
          name: 'Executive Profile',
          description: 'Leadership-first layout for senior candidates.',
          preview_image_url: '/templates/executive-profile.png',
        },
      ],
    };
  }
  if (method === 'GET' && path === '/resumes/ai/context') {
    const acct = requireMockAuth(options);
    const prof = getOrCreateProfile(acct.user);
    const edus = getOrCreateEducations(acct.user.id);
    const projs = getOrCreateProjects(acct.user.id);
    return {
      full_name: prof.full_name,
      headline: prof.headline,
      email: prof.contact_email,
      phone: prof.phone,
      location: prof.location,
      linkedin: prof.links?.linkedin ?? null,
      github: prof.links?.github ?? null,
      website: prof.website ?? null,
      bio: prof.bio ?? null,
      education: edus.map((e) => ({
        id: e.id,
        title: `${e.degree}${e.branch ? ` — ${e.branch}` : ''}`,
        subtitle: e.institution,
        meta: e.start_year ? `${e.start_year} – ${e.is_current ? 'Present' : e.end_year ?? ''}` : null,
        selected_by_default: true,
      })),
      projects: projs.map((p) => ({
        id: p.id,
        title: p.title,
        subtitle: p.summary,
        meta: p.technologies.slice(0, 4).join(', ') || p.category,
        selected_by_default: true,
      })),
      skills: MOCK_SKILLS.map((s) => ({
        id: s.id,
        title: s.skill.name,
        subtitle: s.skill.category,
        meta: s.proficiency,
        selected_by_default: true,
      })),
      experience: MOCK_EXPERIENCE.map((x) => ({
        id: x.id,
        title: x.role,
        subtitle: x.organization,
        meta: x.start_date,
        selected_by_default: true,
      })),
      certificates: MOCK_CERTIFICATES.map((c) => ({
        id: c.id,
        title: c.name,
        subtitle: c.issuer,
        meta: c.issue_date ?? null,
        selected_by_default: true,
      })),
      achievements: [],
      leadership: [],
      publications: [],
      missing_info_notices: [],
    };
  }
  if (method === 'POST' && path === '/resumes/ai/generate-resume') {
    const body = (options.body ?? {}) as Record<string, unknown>;
    const acct = requireMockAuth(options);
    const prof = getOrCreateProfile(acct.user);
    const edus = getOrCreateEducations(acct.user.id);
    const projs = getOrCreateProjects(acct.user.id);
    const targetRole = String(body.custom_target_role || body.purpose || 'Software Engineering');
    const draft = {
      title: `${targetRole} Resume`,
      target_role: targetRole,
      status: 'draft',
      template_id: String(body.template_id ?? '11111111-1111-4111-8111-111111111101'),
      mode: body.job_description ? 'tailored' : 'standard',
      personal: {
        show_email: Boolean(prof.contact_email),
        show_phone: Boolean(prof.phone),
        show_location: Boolean(prof.location),
        show_links: ['linkedin', 'github', 'website'],
        full_name: prof.full_name,
        headline: prof.headline || targetRole,
        email: prof.contact_email,
        phone: prof.phone,
        location: prof.location,
        linkedin: prof.links?.linkedin ?? '',
        github: prof.links?.github ?? '',
        website: prof.website ?? '',
      },
      summary: prof.bio || `Focused ${targetRole} candidate leveraging documented Folio360 projects and skills.`,
      sections: [
        { type: 'summary', enabled: true, order: 0, item_ids: [] },
        { type: 'education', enabled: true, order: 1, item_ids: [] },
        { type: 'skills', enabled: true, order: 2, item_ids: [] },
        { type: 'projects', enabled: true, order: 3, item_ids: [] },
        { type: 'experience', enabled: true, order: 4, item_ids: [] },
        { type: 'certificates', enabled: true, order: 5, item_ids: [] },
        { type: 'achievements', enabled: true, order: 6, item_ids: [] },
      ],
      custom_sections: [],
      overrides: {},
      content: {
        education: edus.map((e) => ({
          id: crypto.randomUUID(),
          source_id: e.id,
          title: `${e.degree}${e.branch ? ` — ${e.branch}` : ''}`,
          subtitle: e.institution,
          start_date: e.start_year ? String(e.start_year) : null,
          end_date: e.is_current ? 'Present' : e.end_year ? String(e.end_year) : null,
          is_current: e.is_current,
          grade_or_score: body.include_cgpa !== false ? e.result_value ?? null : null,
          tags: [],
          bullets: e.achievements ?? [],
        })),
        skills: MOCK_SKILLS.map((s) => ({
          id: crypto.randomUUID(),
          source_id: s.id,
          name: s.skill.name,
          category: s.skill.category,
        })),
        projects: projs.map((p) => ({
          id: crypto.randomUUID(),
          source_id: p.id,
          title: p.title,
          subtitle: p.category,
          tags: p.technologies,
          url: p.github_url || p.live_url || null,
          description: p.summary,
          bullets: [],
        })),
        experience: MOCK_EXPERIENCE.map((x) => ({
          id: crypto.randomUUID(),
          source_id: x.id,
          title: x.role,
          subtitle: x.organization,
          start_date: x.start_date.slice(0, 7),
          end_date: x.is_current ? 'Present' : x.end_date?.slice(0, 7) ?? null,
          is_current: x.is_current,
          tags: [],
          description: x.description ?? null,
          bullets: x.highlights ?? [],
        })),
        certificates: MOCK_CERTIFICATES.map((c) => ({
          id: crypto.randomUUID(),
          source_id: c.id,
          title: c.name,
          subtitle: c.issuer,
          start_date: c.issue_date?.slice(0, 7) ?? null,
          tags: [],
          bullets: [],
        })),
        achievements: [],
        leadership: [],
        publications: [],
      },
    };
    return {
      resume_draft: draft,
      generation_notes: ['Built from your selected Folio360 portfolio records.'],
      missing_info_notices: [],
      disclaimer:
        'Suggestions only improve phrasing using details you provided. No qualifications, metrics, dates, awards, or skills were fabricated.',
      saved_resume: null,
    };
  }
  if (method === 'POST' && path === '/resumes/ai/assist') {
    const body = (options.body ?? {}) as {
      action?: string;
      text?: string;
      target_role?: string;
      context_items?: string[];
    };
    const raw = (body.text ?? '').trim();
    const action = body.action ?? 'improve_writing';
    const disclaimer =
      'Suggestions only improve phrasing using details you provided. No qualifications, metrics, dates, awards, or skills were fabricated.';
    if (action === 'generate_summary') {
      const ctx = (body.context_items ?? []).slice(0, 5).join(', ');
      return {
        action,
        suggested_text: ctx
          ? `Focused ${body.target_role || 'candidate'} with hands-on experience across ${ctx}. Committed to delivering reliable, well-structured work.`
          : `Detail-oriented ${body.target_role || 'candidate'} ready to contribute to collaborative engineering teams.`,
        suggested_bullets: [],
        suggested_skills: [],
        missing_metric_prompts: [],
        guidance_notes: ['Grounded strictly in your current target role and listed resume items.'],
        disclaimer,
      };
    }
    if (action === 'suggest_skills') {
      const textLower = `${raw} ${(body.context_items ?? []).join(' ')}`.toLowerCase();
      const catalog = ['Python', 'TypeScript', 'React', 'FastAPI', 'PostgreSQL', 'Docker', 'Git', 'REST APIs'];
      const documented = MOCK_SKILLS.map((s) => s.skill.name);
      const docLower = new Set(documented.map((d) => d.toLowerCase()));
      const inferred = catalog.filter(
        (c) => textLower.includes(c.toLowerCase()) && !docLower.has(c.toLowerCase()),
      );
      return {
        action,
        suggested_text: null,
        suggested_bullets: [],
        suggested_skills: inferred,
        documented_skills: documented,
        inferred_skills: inferred,
        missing_metric_prompts: [],
        guidance_notes: ['Distinguished documented profile skills from inferred project skills.'],
        disclaimer,
      };
    }
    if (action === 'convert_to_bullets') {
      const bullets = raw
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        action,
        suggested_text: null,
        suggested_bullets: bullets,
        suggested_skills: [],
        missing_metric_prompts: [
          'Where applicable, add an observed outcome (users served, latency, or coverage) without estimating.',
        ],
        guidance_notes: ['Split paragraph into scannable bullet points.'],
        disclaimer,
      };
    }
    const improved = raw
      .replace(/\bworked on\b/gi, 'Built')
      .replace(/\bhelped with\b/gi, 'Contributed to')
      .replace(/\bresponsible for\b/gi, 'Managed');
    return {
      action,
      suggested_text: improved || raw,
      suggested_bullets: [],
      suggested_skills: [],
      missing_metric_prompts: /\d/.test(improved)
        ? []
        : ['Add a measurable outcome if observed (e.g., % speedup, team size, or scale).'],
      guidance_notes: ['Strengthened phrasing without inventing qualifications, dates, or metrics.'],
      disclaimer,
    };
  }
  if (method === 'POST' && path === '/resumes/ai/analyze-job') {
    const body = (options.body ?? {}) as {
      job_description?: string;
      skills?: string[];
      projects?: { title: string; summary: string }[];
      experience_bullets?: string[];
    };
    const jd = (body.job_description ?? '').toLowerCase();
    const skills = body.skills ?? [];
    const matchingSkills = skills.filter((s) => jd.includes(s.toLowerCase()));
    const keywords = Array.from(
      new Set(
        (body.job_description ?? '')
          .match(/[A-Za-z][A-Za-z0-9+#.-]{2,20}/g)
          ?.filter((w) => w.length >= 3) ?? [],
      ),
    ).slice(0, 10);
    const checklist = keywords.map((kw) => {
      const low = kw.toLowerCase();
      if (skills.some((s) => s.toLowerCase() === low)) {
        return { keyword: kw, status: 'matched' as const, where_found: 'Skills' };
      }
      return { keyword: kw, status: 'missing' as const, where_found: null };
    });
    return {
      matching_skills: matchingSkills,
      relevant_projects: (body.projects ?? [])
        .filter((p) => jd.includes(p.title.toLowerCase()) || keywords.some((k) => p.summary.toLowerCase().includes(k.toLowerCase())))
        .map((p) => ({ title: p.title, reason: 'Overlaps with key job requirements.' })),
      relevant_experience: MOCK_EXPERIENCE.map((x) => ({
        title: `${x.role} — ${x.organization}`,
        reason: 'Matches engineering workflow expectations.',
      })),
      missing_or_weak_keywords: checklist.filter((c) => c.status === 'missing').map((c) => c.keyword),
      sections_to_prioritize: ['Professional Summary', 'Technical Skills', 'Projects'],
      reordering_suggestions: ['Move Technical Skills and relevant Projects higher on page 1.'],
      section_improvements: ['Mirror exact phrasing from the job description for skills you already have.'],
      bullet_suggestions: (body.experience_bullets ?? []).slice(0, 2).map((b) => ({
        original: b,
        suggestion: b.replace(/\bworked on\b/gi, 'Built'),
        reason: 'Use direct, factual action verbs.',
      })),
      keyword_checklist: checklist,
      disclaimer:
        'This analysis compares keywords in the job description against your current resume. It does not guarantee ATS scores, interviews, or job selection, and you should only list skills you genuinely possess.',
    };
  }

  const normalizeMockResume = (raw: Record<string, unknown>): Record<string, unknown> => {
    const validTplIds = new Set([
      '11111111-1111-4111-8111-111111111101',
      '11111111-1111-4111-8111-111111111102',
      '11111111-1111-4111-8111-111111111103',
      '11111111-1111-4111-8111-111111111104',
      '11111111-1111-4111-8111-111111111105',
      '11111111-1111-4111-8111-111111111106',
    ]);
    const tplId = validTplIds.has(String(raw.template_id))
      ? String(raw.template_id)
      : '11111111-1111-4111-8111-111111111101';
    let prof = MOCK_PROFILE;
    try {
      const acct = requireMockAuth(options);
      prof = getOrCreateProfile(acct.user);
    } catch {
      // Fallback to MOCK_PROFILE
    }
    return {
      target_role: 'Software Engineer',
      status: 'draft',
      personal: {
        show_email: true,
        show_phone: true,
        show_location: true,
        show_links: ['linkedin', 'github', 'website'],
        full_name: prof.full_name,
        headline: prof.headline,
        email: prof.contact_email,
        phone: prof.phone,
        location: prof.location,
        linkedin: prof.links?.linkedin ?? '',
        github: prof.links?.github ?? '',
        website: prof.website ?? '',
      },
      summary: prof.bio ?? '',
      sections: [
        { type: 'summary', enabled: true, order: 0, item_ids: [] },
        { type: 'education', enabled: true, order: 1, item_ids: [] },
        { type: 'skills', enabled: true, order: 2, item_ids: [] },
        { type: 'projects', enabled: true, order: 3, item_ids: [] },
        { type: 'experience', enabled: true, order: 4, item_ids: [] },
        { type: 'certificates', enabled: true, order: 5, item_ids: [] },
        { type: 'achievements', enabled: true, order: 6, item_ids: [] },
      ],
      custom_sections: [],
      overrides: {},
      content: {
        education: [],
        skills: [],
        projects: [],
        experience: [],
        certificates: [],
        achievements: [],
        leadership: [],
        publications: [],
      },
      analysis_id: null,
      created_at: String(raw.updated_at ?? new Date().toISOString()),
      ...raw,
      template_id: tplId,
    };
  };

  if (method === 'GET' && path === '/resumes') {
    return paginate(MOCK_RESUMES.map((r) => normalizeMockResume(r as unknown as Record<string, unknown>)), options);
  }
  if (method === 'POST' && path === '/resumes') {
    const body = (options.body ?? {}) as Record<string, unknown>;
    const now = new Date().toISOString();
    const created = normalizeMockResume({
      id: crypto.randomUUID(),
      title: String(body.title ?? 'Untitled Resume'),
      target_role: (body.target_role as string | null) ?? null,
      status: (body.status as 'draft' | 'ready') ?? 'draft',
      template_id: String(body.template_id ?? '11111111-1111-4111-8111-111111111101'),
      mode: (body.mode as 'standard' | 'tailored') ?? 'standard',
      personal: body.personal,
      summary: (body.summary as string | null) ?? null,
      sections: body.sections,
      custom_sections: body.custom_sections ?? [],
      overrides: body.overrides ?? {},
      content: body.content,
      last_pdf_at: null,
      created_at: now,
      updated_at: now,
    });
    MOCK_RESUMES.unshift(created as unknown as typeof MOCK_RESUMES[number]);
    return created;
  }
  const resumeMatch = path.match(/^\/resumes\/([^/]+)(?:\/(config|duplicate|preview|generate-pdf))?$/);
  if (resumeMatch && resumeMatch[1] !== 'templates' && resumeMatch[1] !== 'ai') {
    const [, resumeId, subAction] = resumeMatch;
    const idx = MOCK_RESUMES.findIndex((r) => r.id === resumeId);
    if (idx === -1) throw new ApiClientError(404, 'RESUME_NOT_FOUND', 'Resume not found.');
    const target = normalizeMockResume(MOCK_RESUMES[idx] as unknown as Record<string, unknown>);
    if (method === 'GET' && !subAction) {
      MOCK_RESUMES[idx] = target as unknown as typeof MOCK_RESUMES[number];
      return target;
    }
    if (method === 'PATCH' && (!subAction || subAction === 'config')) {
      const patch = (options.body ?? {}) as Record<string, unknown>;
      const updated = { ...target, ...patch, updated_at: new Date().toISOString() };
      MOCK_RESUMES[idx] = updated as unknown as typeof MOCK_RESUMES[number];
      return updated;
    }
    if (method === 'POST' && subAction === 'duplicate') {
      const body = (options.body ?? {}) as Record<string, unknown>;
      const now = new Date().toISOString();
      const copy = {
        ...JSON.parse(JSON.stringify(target)),
        id: crypto.randomUUID(),
        title: String(body.title ?? `${String(target.title ?? 'Resume')} (Copy)`),
        status: 'draft',
        last_pdf_at: null,
        created_at: now,
        updated_at: now,
      };
      MOCK_RESUMES.unshift(copy);
      return copy;
    }
    if (method === 'DELETE' && !subAction) {
      MOCK_RESUMES.splice(idx, 1);
      return undefined;
    }
    if (method === 'POST' && subAction === 'preview') {
      return { html: `<article><h1>${String(target.title ?? 'Resume')}</h1></article>` };
    }
    if (method === 'POST' && subAction === 'generate-pdf') {
      const now = new Date().toISOString();
      (MOCK_RESUMES[idx] as unknown as Record<string, unknown>).last_pdf_at = now;
      (MOCK_RESUMES[idx] as unknown as Record<string, unknown>).status = 'ready';
      return { generated_at: now, document_id: null };
    }
  }
  if (method === 'GET' && path === '/sharing/links') return paginate(MOCK_SHARE_LINKS, options);
  if (method === 'POST' && path === '/sharing/links') {
    const body = (options.body ?? {}) as Record<string, unknown>;
    const now = new Date().toISOString();
    const token = crypto.randomUUID().replace(/-/g, '');
    const created = {
      id: crypto.randomUUID(),
      label: String(body.label ?? 'Shared Portfolio'),
      url: `${window.location.origin}/shared/${token}`,
      items: ((body.items as { type: string; id: string }[]) ?? []).map((it) => ({
        type: it.type,
        id: it.id,
        label: `${it.type} item`,
      })),
      expires_at: String(body.expires_at ?? new Date(Date.now() + 7 * 86400_000).toISOString()),
      allow_download: Boolean(body.allow_download),
      status: 'active' as const,
      access_count: 0,
      last_accessed_at: null,
      created_at: now,
      revoked_at: null,
    };
    MOCK_SHARE_LINKS.unshift(created as unknown as typeof MOCK_SHARE_LINKS[number]);
    return created;
  }
  const shareDeleteMatch = path.match(/^\/sharing\/links\/([^/]+)$/);
  if (method === 'DELETE' && shareDeleteMatch) {
    const link = MOCK_SHARE_LINKS.find((l) => l.id === shareDeleteMatch[1]);
    if (!link) throw new ApiClientError(404, 'SHARE_LINK_NOT_FOUND', 'Share link not found.');
    link.status = 'revoked';
    link.revoked_at = new Date().toISOString();
    return undefined;
  }
  if (method === 'GET' && path === '/sharing/analytics/portfolio') {
    const today = new Date();
    const trend = Array.from({ length: 14 }, (_, idx) => {
      const d = new Date(today);
      d.setDate(today.getDate() - (13 - idx));
      return { date: d.toISOString().slice(0, 10), views: (idx % 4) + 1 };
    });
    return {
      total_views: 42,
      views_last_7_days: 18,
      views_last_30_days: 42,
      trend,
      recent_views: [
        { viewed_at: new Date().toISOString(), source: 'qr', referrer_domain: null },
        {
          viewed_at: new Date(Date.now() - 3600_000).toISOString(),
          source: 'public',
          referrer_domain: 'linkedin.com',
        },
      ],
    };
  }

  // --- Public Profiles ---
  if (method === 'GET' && path === '/public/profiles/explore') {
    const discoverableCards = [];
    for (const acct of mockAccounts.values()) {
      if (!acct.user.slug) continue;
      const vis = getOrCreateVisibility(acct.user.id);
      if (!vis.public_enabled) continue;
      const prof = getOrCreateProfile(acct.user);
      discoverableCards.push({
        slug: prof.slug,
        full_name: prof.full_name,
        headline: prof.headline,
        avatar_url: prof.avatar_url,
        top_skills: MOCK_SKILLS.map((s) => s.skill.name),
      });
    }
    return paginate(discoverableCards, options);
  }

  if (method === 'GET' && path.startsWith('/public/profiles/')) {
    const rawSlug = decodeURIComponent(path.replace('/public/profiles/', ''));
    const slug = rawSlug.startsWith('@') ? rawSlug.slice(1) : rawSlug;
    let targetAccount: MockAccountRecord | undefined;
    for (const acct of mockAccounts.values()) {
      if (acct.user.slug === slug) {
        targetAccount = acct;
        break;
      }
    }
    if (!targetAccount) {
      throw new ApiClientError(404, 'NOT_FOUND', 'Public profile not found.');
    }
    const vis = getOrCreateVisibility(targetAccount.user.id);
    if (!vis.public_enabled) {
      throw new ApiClientError(404, 'NOT_FOUND', 'Public profile is disabled.');
    }
    const prof = getOrCreateProfile(targetAccount.user);
    const userEducations = getOrCreateEducations(targetAccount.user.id);
    const userDocs = getOrCreateDocuments(targetAccount.user.id);
    const visibleEduDocsById = new Map(
      userDocs.filter((d) => d.show_in_education !== false).map((d) => [d.id, d]),
    );
    const publicEducations = sortEducationTimeline(
      userEducations.filter((item) => item.visibility === 'public'),
    ).map((e) => ({
      institution: e.institution,
      university_or_board: e.university_or_board,
      education_level: e.education_level,
      degree: e.degree,
      programme: e.programme,
      branch: e.branch,
      specialization: e.specialization,
      country: e.country,
      state: e.state,
      start_month: e.start_month,
      start_year: e.start_year,
      end_month: e.end_month ?? null,
      end_year: e.end_year ?? null,
      is_current: e.is_current,
      description: e.description,
      result: e.show_result_publicly ? (e.result_value ?? e.computed_cgpa) : undefined,
      achievements: e.achievements,
      documents: (e.documents ?? []).filter((ref) => visibleEduDocsById.has(ref.id)),
    }));
    const selectedEducationDocuments: DocumentRef[] = userDocs
      .filter((d) => d.show_in_education === true)
      .map((d) => ({
        id: d.id,
        title: d.title,
        category: d.category,
        mime_type: d.mime_type,
      }));
    const publicProjects = getOrCreateProjects(targetAccount.user.id)
      .filter((p) => p.visibility === 'public')
      .map((p) => ({
        title: p.title,
        summary: p.summary,
        description: p.description,
        category: p.category,
        technologies: p.technologies,
        images: p.images.map((img) => ({ url: img.url, alt: img.alt })),
        github_url: p.github_url ?? undefined,
        live_url: p.live_url ?? undefined,
        start_date: p.start_date ?? undefined,
        end_date: p.end_date ?? undefined,
        featured: p.featured,
      }));
    const showSummary = vis.public_sections.show_summary !== false;
    const showPhoto = vis.public_sections.show_photo !== false;
    const showGithub = vis.public_sections.show_github !== false;
    const showCurrentActivities = Boolean(vis.public_sections.current_activities);
    return {
      slug: prof.slug,
      full_name: prof.full_name,
      headline: showSummary ? prof.headline : null,
      bio: showSummary ? prof.bio : null,
      avatar_url: showPhoto ? prof.avatar_url : null,
      location: vis.public_contact.show_location ? prof.location ?? undefined : undefined,
      college: vis.public_sections.education ? prof.college ?? null : null,
      department: vis.public_sections.education ? prof.department ?? null : null,
      academic_year: vis.public_sections.education ? prof.academic_year ?? null : null,
      graduation_year: vis.public_sections.education ? prof.graduation_year ?? null : null,
      contact_email: vis.public_contact.show_email ? prof.contact_email ?? undefined : undefined,
      phone: vis.public_contact.show_phone ? prof.phone ?? undefined : undefined,
      links: {
        linkedin: prof.links.linkedin,
        github: showGithub ? prof.links.github : null,
        website: prof.website ?? undefined,
        other: prof.links.other,
      },
      interests: prof.interests,
      current_activities: showCurrentActivities ? (prof.current_activities ?? []) : [],
      sections: {
        education: vis.public_sections.education ? publicEducations : undefined,
        education_documents: vis.public_sections.education
          ? selectedEducationDocuments
          : undefined,
        projects: vis.public_sections.projects ? publicProjects : undefined,
        skills: vis.public_sections.skills ? MOCK_PUBLIC_PROFILE.sections.skills : undefined,
        certificates: vis.public_sections.certificates
          ? MOCK_PUBLIC_PROFILE.sections.certificates
          : undefined,
        experience: vis.public_sections.experience
          ? MOCK_PUBLIC_PROFILE.sections.experience
          : undefined,
      },
    };
  }

  throw new ApiClientError(
    404,
    'NOT_FOUND',
    `Mock endpoint not implemented for ${method} ${path}`,
  );
}

export function initMockAdapter(): void {
  registerMockHandler(handleMockRequest);
}
