import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileText,
  Info,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { PillButton } from '@/design/components/PillButton';
import { DocumentThumbnail } from '@/features/certificates/DocumentThumbnail';
import { useAiSortNotification } from '@/features/documents/AiSortNotificationContext';
import { DocumentDetailsModal } from '@/features/documents/DocumentDetailsModal';
import {
  canRescanDocument,
  DocumentStatusBadge,
  formatDocumentFailureReason,
  isDocumentReady,
} from '@/features/documents/DocumentStatusBadge';
import {
  DOCUMENT_CATEGORY_OPTIONS,
  DocumentVisibilityPill,
  formatDocumentCategory,
  formatFileSize,
  formatUploadDestination,
} from '@/features/documents/DocumentUploadWidget';
import { documentsService, openDocumentSignedUrl } from '@/services/api';
import type {
  Document,
  DocumentCategory,
  DocumentCategoryInfo,
  DocumentUploadDestination,
} from '@/types/api';

interface CategoryDocumentsSectionProps {
  category?: DocumentCategory;
  uploadDestination?: DocumentUploadDestination;
  title: string;
  description: string;
  emptyMessage?: string;
  sectionId?: string;
}

export const CategoryDocumentsSection: React.FC<CategoryDocumentsSectionProps> = ({
  category,
  uploadDestination,
  title,
  description,
  emptyMessage = 'No matching documents uploaded yet.',
  sectionId,
}) => {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [categories, setCategories] = useState<DocumentCategoryInfo[]>(
    DOCUMENT_CATEGORY_OPTIONS.map((opt) => ({
      key: opt.value,
      label: opt.label,
    })),
  );
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  const aiSortNotification = useAiSortNotification();
  const notifBatchVersion = aiSortNotification?.batchVersion ?? 0;

  const matchesSection = useCallback(
    (doc: Document) => {
      if (uploadDestination) {
        return (doc.upload_destination ?? 'document_vault') === uploadDestination;
      }
      if (category) {
        return doc.category === category;
      }
      return true;
    },
    [category, uploadDestination],
  );

  const loadCategoryDocs = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [docsRes, catsRes] = await Promise.allSettled([
        documentsService.list({
          ...(uploadDestination ? { upload_destination: uploadDestination } : {}),
          ...(category ? { category } : {}),
          page: 1,
          page_size: 100,
        }),
        documentsService.listCategories(),
      ]);
      if (docsRes.status === 'fulfilled') {
        setDocuments(docsRes.value.items.filter(matchesSection));
      } else {
        setDocuments([]);
      }
      if (catsRes.status === 'fulfilled' && catsRes.value.items.length > 0) {
        setCategories(catsRes.value.items);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load documents.');
    } finally {
      setLoading(false);
    }
  }, [category, matchesSection, uploadDestination]);

  useEffect(() => {
    void loadCategoryDocs();
  }, [loadCategoryDocs, notifBatchVersion]);

  const selectedDoc = useMemo(
    () => documents.find((doc) => doc.id === selectedDocId) ?? null,
    [documents, selectedDocId],
  );

  const handleOpenSignedUrl = async (doc: Document, mode: 'preview' | 'download') => {
    if (!isDocumentReady(doc) || busyDocId) return;
    setBusyDocId(doc.id);
    setErrorMsg(null);
    try {
      const res =
        mode === 'preview'
          ? await documentsService.getPreviewUrl(doc.id)
          : await documentsService.getDownloadUrl(doc.id);
      openDocumentSignedUrl(res.url, mode, doc.original_filename);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : `Unable to ${mode} document right now.`,
      );
    } finally {
      setBusyDocId(null);
    }
  };

  const handleRescan = async (doc: Document) => {
    if (!canRescanDocument(doc) || busyDocId) return;
    setBusyDocId(doc.id);
    setErrorMsg(null);
    try {
      const updated = await documentsService.rescan(doc.id);
      setDocuments((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to retry security scan.');
    } finally {
      setBusyDocId(null);
    }
  };

  const handleToggleVisibility = async (doc: Document) => {
    if (busyDocId) return;
    const nextVisibility = doc.visibility === 'public' ? 'private' : 'public';
    setBusyDocId(doc.id);
    setErrorMsg(null);
    try {
      const updated = await documentsService.update(doc.id, {
        visibility: nextVisibility,
      });
      setDocuments((prev) => prev.map((item) => (item.id === doc.id ? updated : item)));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update document visibility.',
      );
    } finally {
      setBusyDocId(null);
    }
  };

  const headingId = `${uploadDestination ?? category ?? 'section'}-docs-heading`;
  const sectionLabel = uploadDestination
    ? formatUploadDestination(uploadDestination).toUpperCase()
    : category
      ? formatDocumentCategory(category).toUpperCase()
      : 'DOCUMENTS';
  const vaultLink = uploadDestination
    ? `/workspace/documents?destination=${encodeURIComponent(uploadDestination)}`
    : category
      ? `/workspace/documents?category=${encodeURIComponent(category)}`
      : '/workspace/documents';

  return (
    <section
      id={sectionId}
      aria-labelledby={headingId}
      className="space-y-4 border-t border-[var(--border-subtle)] pt-8"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            {sectionLabel}
          </p>
          <h2
            id={headingId}
            className="mt-1 font-serif text-2xl text-[var(--text-primary)]"
          >
            {title} ({documents.length})
          </h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <PillButton
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => void loadCategoryDocs()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </PillButton>
          <Link
            to={vaultLink}
            className="inline-flex h-8 items-center justify-center rounded-full border border-[var(--border-medium)] bg-[var(--bg-main)] px-3.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--text-primary)]"
          >
            Open in Documents
          </Link>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-2.5 text-xs text-[var(--danger-text)]"
        >
          {errorMsg}
        </div>
      )}

      {loading && documents.length === 0 ? (
        <div className="flex items-center gap-2 py-4 text-xs text-[var(--text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading documents…
        </div>
      ) : documents.length === 0 ? (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]/60 px-5 py-6 text-xs text-[var(--text-secondary)]">
          {emptyMessage}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          {documents.map((doc) => {
            const ready = isDocumentReady(doc);
            const rescanAllowed = canRescanDocument(doc);
            const failureText = formatDocumentFailureReason(doc.failure_reason);
            const isBusy = busyDocId === doc.id;

            return (
              <article
                key={doc.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] p-4 transition-colors hover:border-[var(--border-accent)]"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-start gap-3">
                      {ready ? (
                        <DocumentThumbnail
                          doc={doc}
                          size="sm"
                          onPreviewClick={() => void handleOpenSignedUrl(doc, 'preview')}
                        />
                      ) : (
                        <div
                          aria-hidden="true"
                          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)]"
                        >
                          <FileText className="h-4 w-4 text-[var(--text-secondary)]" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <h3 className="truncate font-serif text-base text-[var(--text-primary)]">
                          {doc.title}
                        </h3>
                        <p className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                          {doc.original_filename} · {formatFileSize(doc.size_bytes)}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <DocumentVisibilityPill
                        visibility={doc.visibility}
                        disabled={isBusy}
                        onToggle={() => void handleToggleVisibility(doc)}
                      />
                      <DocumentStatusBadge status={doc.processing_status} />
                    </div>
                  </div>

                  {failureText && (
                    <p className="rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-1.5 text-[11px] text-[var(--danger-text)]">
                      {failureText}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ready && (
                      <>
                        <PillButton
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleOpenSignedUrl(doc, 'preview')}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ExternalLink className="h-3.5 w-3.5" />
                          )}
                          Preview
                        </PillButton>
                        <PillButton
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleOpenSignedUrl(doc, 'download')}
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download
                        </PillButton>
                      </>
                    )}
                    {rescanAllowed && (
                      <PillButton
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleRescan(doc)}
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                        Rescan
                      </PillButton>
                    )}
                  </div>

                  <PillButton
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedDocId(doc.id)}
                  >
                    <Info className="h-3.5 w-3.5" />
                    Details
                  </PillButton>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <DocumentDetailsModal
        open={Boolean(selectedDoc)}
        doc={selectedDoc}
        categories={categories}
        onClose={() => setSelectedDocId(null)}
        onUpdated={(updated) => {
          setDocuments((prev) =>
            matchesSection(updated)
              ? prev.map((item) => (item.id === updated.id ? updated : item))
              : prev.filter((item) => item.id !== updated.id),
          );
        }}
        onDeleted={(deletedId) => {
          setDocuments((prev) => prev.filter((item) => item.id !== deletedId));
        }}
      />
    </section>
  );
};
