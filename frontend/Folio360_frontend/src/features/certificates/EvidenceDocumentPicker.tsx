import React, { useCallback, useEffect, useState } from 'react';
import { Check, FileText, Loader2, Upload, X } from 'lucide-react';
import {
  DocumentStatusBadge,
  isDocumentReady,
} from '@/features/documents/DocumentStatusBadge';
import {
  DocumentUploadWidget,
  formatDocumentCategory,
  formatFileSize,
  validateUploadFile,
} from '@/features/documents/DocumentUploadWidget';
import { documentsService } from '@/services/api';
import type { Document, DocumentCategory, DocumentUploadDestination, UUID } from '@/types/api';

interface EvidenceDocumentPickerProps {
  mode: 'single' | 'multiple';
  selectedIds: UUID[];
  onChange: (nextIds: UUID[]) => void;
  defaultUploadCategory?: DocumentCategory;
  defaultUploadDestination?: DocumentUploadDestination;
  pendingFile?: File | null;
  onPendingFileChange?: (file: File | null) => void;
  disabled?: boolean;
}

export const EvidenceDocumentPicker: React.FC<EvidenceDocumentPickerProps> = ({
  mode,
  selectedIds,
  onChange,
  defaultUploadCategory = 'certificate',
  defaultUploadDestination = 'document_vault',
  pendingFile = null,
  onPendingFileChange,
  disabled = false,
}) => {
  const [docs, setDocs] = useState<Document[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [showUpload, setShowUpload] = useState(false);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await documentsService.list({ page: 1, page_size: 100 });
      setDocs(res.items ?? []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load Document Vault items.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const toggleDocument = (doc: Document) => {
    if (disabled || !isDocumentReady(doc)) return;
    const isSelected = selectedIds.includes(doc.id);
    if (mode === 'single') {
      onChange(isSelected ? [] : [doc.id]);
      return;
    }
    if (isSelected) {
      onChange(selectedIds.filter((id) => id !== doc.id));
    } else {
      onChange([...selectedIds, doc.id]);
    }
  };

  const handleUploaded = (uploaded: Document) => {
    setDocs((prev) => [uploaded, ...prev.filter((d) => d.id !== uploaded.id)]);
    if (isDocumentReady(uploaded)) {
      if (mode === 'single') {
        onChange([uploaded.id]);
      } else if (!selectedIds.includes(uploaded.id)) {
        onChange([...selectedIds, uploaded.id]);
      }
    }
    setShowUpload(false);
  };

  return (
    <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)]/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            {mode === 'single' ? 'Evidence Document (Optional)' : 'Evidence Documents (Optional)'}
          </p>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Attach trusted files from your Document Vault without duplicating storage.
          </p>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setShowUpload((prev) => !prev)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-medium)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] disabled:opacity-50"
        >
          <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
          {showUpload ? 'Hide Upload' : 'Upload New'}
        </button>
      </div>

      {showUpload && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3">
          {onPendingFileChange ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  disabled={disabled}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setFileError(null);
                    if (!file) {
                      onPendingFileChange(null);
                      return;
                    }
                    const validationErr = validateUploadFile(file);
                    if (validationErr) {
                      setFileError(validationErr);
                      onPendingFileChange(null);
                      return;
                    }
                    onPendingFileChange(file);
                  }}
                  className="block h-10 flex-1 cursor-pointer rounded-md border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] file:mr-2.5 file:cursor-pointer file:rounded-full file:border file:border-[var(--border-medium)] file:bg-[var(--bg-secondary)] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                />
                {pendingFile && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onPendingFileChange(null)}
                    aria-label="Clear selected file"
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {fileError && (
                <p className="text-xs text-[var(--danger-text)]">{fileError}</p>
              )}
              {pendingFile ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  Selected <strong className="text-[var(--text-primary)]">{pendingFile.name}</strong> ({formatFileSize(pendingFile.size)}) — it will upload to your Document Vault and attach automatically when you save.
                </p>
              ) : (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Accepted: PDF, JPEG, or PNG (max 10 MB). Uses this entry&apos;s title and visibility.
                </p>
              )}
            </div>
          ) : (
            <DocumentUploadWidget
              compact
              defaultCategory={defaultUploadCategory}
              defaultDestination={defaultUploadDestination}
              hideDestinationSelector
              showCategorySelector
              showNotes={false}
              showVisibilityToggle
              submitLabel="Upload to Vault"
              onUploaded={handleUploaded}
            />
          )}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs text-[var(--text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading Document Vault…
        </div>
      ) : error ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadDocuments()}
            className="cursor-pointer underline"
          >
            Retry
          </button>
        </div>
      ) : docs.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--border-medium)] px-3 py-4 text-center text-xs text-[var(--text-secondary)]">
          No documents in your Document Vault yet. Click &ldquo;Upload New&rdquo; above to add evidence.
        </p>
      ) : (
        <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
          {docs.map((doc) => {
            const ready = isDocumentReady(doc);
            const selected = selectedIds.includes(doc.id);

            return (
              <li key={doc.id}>
                <button
                  type="button"
                  disabled={disabled || !ready}
                  onClick={() => toggleDocument(doc)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
                    selected
                      ? 'border-[var(--border-accent)] bg-[var(--nav-active-bg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--surface-elevated)] hover:border-[var(--border-medium)]'
                  } ${!ready ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'}`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[#171513]'
                          : 'border-[var(--border-medium)] bg-transparent'
                      }`}
                    >
                      {selected && <Check className="h-3 w-3" />}
                    </span>
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-[var(--text-primary)]">
                        {doc.title}
                      </p>
                      <p className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                        {formatDocumentCategory(doc.category)} · {formatFileSize(doc.size_bytes)}
                      </p>
                    </div>
                  </div>
                  <DocumentStatusBadge status={doc.processing_status} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
