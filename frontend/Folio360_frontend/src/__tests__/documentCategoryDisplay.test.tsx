import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/app/AuthContext';
import { ThemeProvider } from '@/design/theme';
import { CertificatesPage } from '@/features/certificates/CertificatesPage';
import { DocumentVaultPage } from '@/features/documents/DocumentVaultPage';
import { EducationPage } from '@/features/education/EducationPage';
import { ExperiencePage } from '@/features/experience/ExperiencePage';
import { ProfilePage } from '@/features/profile/ProfilePage';
import { ProjectsPage } from '@/features/projects/ProjectsPage';
import { ResumesPage } from '@/features/resumes/ResumesPage';
import { DocumentUploadWidget } from '@/features/documents/DocumentUploadWidget';
import {
  achievementsService,
  certificatesService,
  documentsService,
  educationService,
  experienceService,
  githubService,
  profileService,
  projectsService,
  resumesService,
  skillsService,
} from '@/services/api';
import type {
  Document,
  DocumentCategory,
  DocumentUploadDestination,
} from '@/types/api';

function makeDoc(
  id: string,
  title: string,
  category: DocumentCategory,
  upload_destination: DocumentUploadDestination = 'document_vault',
): Document {
  return {
    id,
    title,
    original_filename: `${id}.pdf`,
    category,
    upload_destination,
    mime_type: 'application/pdf',
    size_bytes: 1024,
    page_count: 1,
    sha256: `sha-${id}`,
    notes: null,
    processing_status: 'ready',
    failure_reason: null,
    show_in_education: false,
    attached_to: [],
    uploaded_at: '2026-12-08T10:00:00Z',
    updated_at: '2026-12-08T10:00:00Z',
  };
}

const ALL_SIX_DOCS: Document[] = [
  makeDoc('doc-marksheet', 'Sem 6 Marksheet', 'marksheet', 'education'),
  makeDoc('doc-cert', 'AWS Cloud Certificate', 'certificate', 'certificates'),
  makeDoc('doc-proj', 'Distributed Systems Report', 'project_report', 'document_vault'),
  makeDoc('doc-resume', 'Backend SWE Resume PDF', 'resume', 'document_vault'),
  makeDoc('doc-identity', 'Student University ID', 'identity', 'document_vault'),
  makeDoc('doc-exp', 'Internship Offer Letter', 'other', 'experience'),
];

function stubDocumentListStore(docsRef: { current: Document[] }) {
  vi.spyOn(documentsService, 'listCategories').mockResolvedValue({
    items: [
      { key: 'marksheet', label: 'Marksheet' },
      { key: 'certificate', label: 'Certificate' },
      { key: 'project_report', label: 'Project Report' },
      { key: 'resume', label: 'Resume' },
      { key: 'identity', label: 'Identity' },
      { key: 'other', label: 'Other' },
    ],
  });

  vi.spyOn(documentsService, 'list').mockImplementation(async (params) => {
    const filtered = docsRef.current.filter((d) => {
      if (params?.category && d.category !== params.category) return false;
      if (
        params?.upload_destination &&
        (d.upload_destination ?? 'document_vault') !== params.upload_destination
      ) {
        return false;
      }
      return true;
    });
    return {
      items: filtered,
      total: filtered.length,
      page: 1,
      page_size: 100,
      total_pages: 1,
    };
  });

  vi.spyOn(documentsService, 'update').mockImplementation(async (id, payload) => {
    docsRef.current = docsRef.current.map((d) =>
      d.id === id ? { ...d, ...payload } : d,
    );
    return docsRef.current.find((d) => d.id === id)!;
  });

  vi.spyOn(documentsService, 'remove').mockImplementation(async (id) => {
    docsRef.current = docsRef.current.filter((d) => d.id !== id);
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Document Category Display across Documents & Category Sections', () => {
  it('shows all 6 uploaded documents in Documents and maps each category to its corresponding section', async () => {
    const store = { current: [...ALL_SIX_DOCS] };
    stubDocumentListStore(store);

    // 1. Documents page displays ALL 6 categories simultaneously
    const vaultView = render(
      <MemoryRouter initialEntries={['/workspace/documents']}>
        <DocumentVaultPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Document Vault' })).toBeInTheDocument();
    for (const doc of ALL_SIX_DOCS) {
      expect(screen.getByText(doc.title)).toBeInTheDocument();
    }
    vaultView.unmount();

    // 2. Documents page with ?destination=experience displays only 'experience'
    const expFilterView = render(
      <MemoryRouter initialEntries={['/workspace/documents?destination=experience']}>
        <DocumentVaultPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Internship Offer Letter')).toBeInTheDocument();
    expect(screen.queryByText('Sem 6 Marksheet')).toBeNull();
    expFilterView.unmount();

    // 3. Education defaults to marksheet category
    vi.spyOn(educationService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    const eduView = render(
      <MemoryRouter initialEntries={['/workspace/education']}>
        <EducationPage />
      </MemoryRouter>,
    );
    const viewDocsBtn = await screen.findByRole('button', { name: /View Documents/i });
    fireEvent.click(viewDocsBtn);
    expect(await screen.findByText('Sem 6 Marksheet')).toBeInTheDocument();
    expect(screen.queryByText('AWS Cloud Certificate')).toBeNull();
    eduView.unmount();

    // 4. Certificates displays certificate documents
    vi.spyOn(certificatesService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(achievementsService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    const certView = render(
      <MemoryRouter initialEntries={['/workspace/certificates']}>
        <CertificatesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('AWS Cloud Certificate')).toBeInTheDocument();
    expect(screen.queryByText('Distributed Systems Report')).toBeNull();
    certView.unmount();

    // 4b. Experience displays experience destination documents
    vi.spyOn(experienceService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    const expView = render(
      <MemoryRouter initialEntries={['/workspace/experience']}>
        <ExperiencePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Internship Offer Letter')).toBeInTheDocument();
    expect(screen.queryByText('Sem 6 Marksheet')).toBeNull();
    expView.unmount();

    // 5. Projects displays project_report documents
    vi.spyOn(projectsService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(githubService, 'getConnection').mockResolvedValue({
      connected: false,
      username: null,
      avatar_url: null,
      connected_at: null,
    } as never);
    const projView = render(
      <MemoryRouter initialEntries={['/workspace/projects']}>
        <ProjectsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Distributed Systems Report')).toBeInTheDocument();
    expect(screen.queryByText('Backend SWE Resume PDF')).toBeNull();
    projView.unmount();

    // 6. Resume Studio displays resume documents
    vi.spyOn(resumesService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 20,
      total_pages: 1,
    });
    vi.spyOn(resumesService, 'listTemplates').mockResolvedValue({ items: [] });
    const resView = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/workspace/resumes']}>
          <ResumesPage />
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(await screen.findByText('Backend SWE Resume PDF')).toBeInTheDocument();
    expect(screen.queryByText('Student University ID')).toBeNull();
    resView.unmount();

    // 7. Profile displays identity documents
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'No session' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.spyOn(profileService, 'getMe').mockResolvedValue({
      id: 'prof-1',
      user_id: 'u1',
      full_name: 'Alice',
      headline: null,
      bio: null,
      location: null,
      website_url: null,
      linkedin_url: null,
      github_url: null,
      additional_links: [],
      interests: [],
      current_activities: [],
      slug: 'alice',
      avatar_url: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    } as never);
    vi.spyOn(profileService, 'getVisibility').mockResolvedValue({
      profile_visibility: 'private',
      public_sections: {},
    } as never);
    vi.spyOn(profileService, 'getCompleteness').mockResolvedValue(null as never);
    vi.spyOn(skillsService, 'listMySkills').mockResolvedValue({ items: [] } as never);
    vi.spyOn(experienceService, 'list').mockResolvedValue({ items: [] } as never);

    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={['/workspace/profile']}>
            <Routes>
              <Route path="/workspace/profile" element={<ProfilePage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );
    expect(await screen.findByText('Student University ID')).toBeInTheDocument();
    expect(screen.queryByText('Internship Offer Letter')).toBeNull();
  });

  it('reflects destination updates and deletions immediately across both views without duplicating records', async () => {
    const store = {
      current: [makeDoc('doc-cert-1', 'Cloud Security Cert', 'certificate', 'certificates')],
    };
    stubDocumentListStore(store);
    vi.spyOn(certificatesService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });
    vi.spyOn(achievementsService, 'list').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 100,
      total_pages: 1,
    });

    const certRender = render(
      <MemoryRouter initialEntries={['/workspace/certificates']}>
        <CertificatesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Cloud Security Cert')).toBeInTheDocument();

    // Open Details -> move destination certificates -> education
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit metadata' }));
    const destSelect = await screen.findByLabelText('Upload Destination');
    fireEvent.change(destSelect, { target: { value: 'education' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save metadata' }));

    await waitFor(() => {
      expect(screen.queryByText('Cloud Security Cert')).toBeNull();
    });
    certRender.unmount();

    // Documents still has the single updated record -> delete it -> removed from Documents too
    render(
      <MemoryRouter initialEntries={['/workspace/documents']}>
        <DocumentVaultPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Cloud Security Cert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm delete' }));

    await waitFor(() => {
      expect(screen.queryByText('Cloud Security Cert')).toBeNull();
    });
    expect(store.current).toHaveLength(0);
  });

  it('renders Upload Destination dropdown with all 4 destinations and sends upload_destination on upload', async () => {
    const uploadSpy = vi.spyOn(documentsService, 'upload').mockResolvedValue({
      document: makeDoc('doc-up-1', 'Internship Offer', 'other', 'experience'),
      processing_job: null,
    });
    const onUploaded = vi.fn();
    render(
      <MemoryRouter>
        <DocumentUploadWidget onUploaded={onUploaded} />
      </MemoryRouter>,
    );

    const destSelect = screen.getByLabelText('Upload Destination') as HTMLSelectElement;
    const optionLabels = Array.from(destSelect.options).map((o) => o.textContent);
    expect(optionLabels).toEqual(['Education', 'Document Vault', 'Certificates', 'Experience']);

    fireEvent.change(destSelect, { target: { value: 'experience' } });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['%PDF-1.4\n%%EOF'], 'offer.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: /Upload document/i }));

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledWith(
        file,
        expect.objectContaining({
          upload_destination: 'experience',
        }),
      );
      expect(onUploaded).toHaveBeenCalledTimes(1);
    });
  });
});
