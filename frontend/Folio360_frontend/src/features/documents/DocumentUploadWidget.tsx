import React, { useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FileUp, Loader2, Sparkles } from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import { useAiSortNotification } from '@/features/documents/AiSortNotificationContext';
import { useNotifications } from '@/features/notifications/NotificationContext';
import { aiSortService, documentsService } from '@/services/api';
import { ApiClientError } from '@/services/http';
import type {
  Document,
  DocumentCategory,
  DocumentCategoryInfo,
  DocumentUploadDestination,
} from '@/types/api';

export const DOCUMENT_CATEGORY_OPTIONS: {
  value: DocumentCategory;
  label: string;
}[] = [
  { value: 'marksheet', label: 'Marksheet' },
  { value: 'certificate', label: 'Certificate' },
  { value: 'project_report', label: 'Project Report' },
  { value: 'resume', label: 'Resume' },
  { value: 'identity', label: 'Identity' },
  { value: 'other', label: 'Other' },
];

export const DOCUMENT_UPLOAD_DESTINATION_OPTIONS: {
  value: DocumentUploadDestination;
  label: string;
}[] = [
  { value: 'education', label: 'Education' },
  { value: 'document_vault', label: 'Document Vault' },
  { value: 'certificates', label: 'Certificates' },
  { value: 'experience', label: 'Experience' },
];

export function formatUploadDestination(
  destination?: DocumentUploadDestination | null,
): string {
  const resolved = destination ?? 'document_vault';
  return (
    DOCUMENT_UPLOAD_DESTINATION_OPTIONS.find((item) => item.value === resolved)
      ?.label ?? resolved
  );
}

export function getDefaultCategoryForDestination(
  destination: DocumentUploadDestination,
): DocumentCategory {
  switch (destination) {
    case 'education':
      return 'marksheet';
    case 'certificates':
      return 'certificate';
    case 'experience':
    case 'document_vault':
    default:
      return 'other';
  }
}

export function formatDocumentCategory(category: DocumentCategory): string {
  return (
    DOCUMENT_CATEGORY_OPTIONS.find((item) => item.value === category)?.label ??
    category
  );
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);
const ALLOWED_EXTENSIONS = /\.(pdf|jpe?g|png)$/i;
export const MAX_DOCUMENT_SIZE_BYTES = 10 * 1024 * 1024;

export function validateUploadFile(file: File): string | null {
  if (file.size === 0) {
    return 'Uploaded file must not be empty.';
  }
  const mimeOk = file.type
    ? ALLOWED_MIME_TYPES.has(file.type)
    : ALLOWED_EXTENSIONS.test(file.name);
  if (!mimeOk) {
    return 'Unsupported format. Please choose a PDF, JPEG, or PNG file.';
  }
  if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
    return 'File exceeds the 10 MB maximum limit.';
  }
  return null;
}

const MAX_AI_SORT_BATCH = 20;

interface DocumentUploadWidgetProps {
  onUploaded: (doc: Document) => void;
  defaultCategory?: DocumentCategory;
  defaultDestination?: DocumentUploadDestination;
  categories?: DocumentCategoryInfo[];
  compact?: boolean;
  submitLabel?: string;
  showNotes?: boolean;
  showEducationToggle?: boolean;
  showAiSortOption?: boolean;
  onAiSortBatchStarted?: () => void;
  bodyClassName?: string;
  renderFooter?: (controls: {
    aiSortControl: React.ReactNode;
    uploadButton: React.ReactNode;
  }) => React.ReactNode;
}

export const DocumentUploadWidget: React.FC<DocumentUploadWidgetProps> = ({
  onUploaded,
  defaultCategory,
  defaultDestination = 'document_vault',
  categories: _categories,
  compact = false,
  submitLabel = 'Upload document',
  showNotes = false,
  showEducationToggle = false,
  showAiSortOption = false,
  onAiSortBatchStarted,
  bodyClassName = '',
  renderFooter,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const aiSortMultiInputRef = useRef<HTMLInputElement | null>(null);
  const aiSortNotification = useAiSortNotification();
  const { hasHost, notifySuccess, notifyError, notifyInfo } = useNotifications();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [uploadDestination, setUploadDestination] =
    useState<DocumentUploadDestination>(defaultDestination);
  const [notes, setNotes] = useState('');
  const [showInEducation, setShowInEducation] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setErrorState] = useState<string | null>(null);
  const [successMsg, setSuccessMsgState] = useState<string | null>(null);

  const setError = (msg: string | null) => {
    if (hasHost) {
      if (msg) notifyError(msg, 'Document Upload');
    } else {
      setErrorState(msg);
    }
  };

  const setSuccessMsg = (msg: string | null) => {
    if (hasHost) {
      if (msg) {
        if (msg.includes('in progress')) notifyInfo(msg, 'Document Upload');
        else notifySuccess(msg, 'Document Upload');
      }
    } else {
      setSuccessMsgState(msg);
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setError(null);
    setSuccessMsg(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationError = validateUploadFile(file);
    if (validationError) {
      setError(validationError);
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    }
  };

  const handleUpload = async () => {
    if (!selectedFile || uploading) return;
    setUploading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const resolvedCategory =
        defaultCategory ?? getDefaultCategoryForDestination(uploadDestination);
      const res = await documentsService.upload(selectedFile, {
        title: title.trim() || undefined,
        category: resolvedCategory,
        upload_destination: uploadDestination,
        notes: showNotes && notes.trim() ? notes.trim() : undefined,
        show_in_education: showEducationToggle ? showInEducation : undefined,
      });
      const uploadedDoc = res.document;
      onUploaded(uploadedDoc);

      if (uploadedDoc.processing_status === 'ready') {
        setSuccessMsg(
          `Uploaded "${uploadedDoc.title}" to ${formatUploadDestination(uploadDestination)}.`,
        );
      } else if (
        uploadedDoc.processing_status === 'pending_scan' ||
        uploadedDoc.processing_status === 'scanning'
      ) {
        setSuccessMsg(
          `Uploaded "${uploadedDoc.title}". Security validation is in progress before preview is enabled.`,
        );
      } else if (uploadedDoc.processing_status === 'scan_failed') {
        setError(
          `Uploaded "${uploadedDoc.title}", but security scanning failed. Open details to retry scanning.`,
        );
      } else if (uploadedDoc.processing_status === 'rejected') {
        setError(
          `Upload "${uploadedDoc.title}" was rejected during security or format validation.`,
        );
      }

      setSelectedFile(null);
      setTitle('');
      setNotes('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to upload document right now. Please try again.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleAiSortMultiSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const incoming = event.target.files;
    if (!incoming || incoming.length === 0) return;

    setError(null);
    setSuccessMsg(null);
    const validFiles: File[] = [];
    for (const file of Array.from(incoming)) {
      const validationMsg = validateUploadFile(file);
      if (validationMsg) {
        setError(`${file.name}: ${validationMsg}`);
        if (aiSortMultiInputRef.current) aiSortMultiInputRef.current.value = '';
        return;
      }
      validFiles.push(file);
      if (validFiles.length >= MAX_AI_SORT_BATCH) break;
    }

    if (aiSortMultiInputRef.current) {
      aiSortMultiInputRef.current.value = '';
    }
    if (validFiles.length === 0) return;

    onAiSortBatchStarted?.();
    if (aiSortNotification) {
      void aiSortNotification.startMassUploadAndSort(validFiles).then((res) => {
        for (const doc of res.uploadedDocs) {
          onUploaded(doc);
        }
      });
      return;
    }

    // Standalone fallback if rendered without WorkspaceLayout notification context
    void (async () => {
      setUploading(true);
      try {
        const readyIds: string[] = [];
        for (const file of validFiles) {
          const res = await documentsService.upload(file, {
            title: file.name.replace(/\.[^.]+$/, '') || file.name,
            category: 'other',
          });
          onUploaded(res.document);
          if (res.document.processing_status === 'ready') {
            readyIds.push(res.document.id);
          }
        }
        if (readyIds.length > 0) {
          await aiSortService.createJob({
            document_ids: readyIds,
            allow_reclassify: false,
          });
        }
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to upload files for AI Sort right now.',
        );
      } finally {
        setUploading(false);
      }
    })();
  };

  const aiSortControl = showAiSortOption ? (
    <>
      <input
        ref={aiSortMultiInputRef}
        type="file"
        multiple
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        aria-label="Mass select documents for AI Sort"
        disabled={uploading || Boolean(aiSortNotification?.isBatchBusy)}
        onChange={handleAiSortMultiSelect}
        className="sr-only"
      />
      <PillButton
        variant="secondary"
        size="sm"
        title="Select multiple files to upload and sort with AI"
        disabled={uploading || Boolean(aiSortNotification?.isBatchBusy)}
        onClick={() => aiSortMultiInputRef.current?.click()}
      >
        <Sparkles className="h-3.5 w-3.5" />
        AI Sort
      </PillButton>
    </>
  ) : null;

  const uploadButton = (
    <PillButton
      variant="primary"
      size="sm"
      disabled={!selectedFile || uploading}
      onClick={() => void handleUpload()}
    >
      {uploading ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Uploading &amp; validating…
        </>
      ) : (
        <>
          <FileUp className="h-3.5 w-3.5" />
          {submitLabel}
        </>
      )}
    </PillButton>
  );

  const formContent = (
    <div className={`space-y-3 ${bodyClassName}`}>
      <div
        className={`grid items-end gap-3 ${
          compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-3'
        }`}
      >
        <div className={compact ? 'sm:col-span-2' : ''}>
          <label className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] mb-1.5 whitespace-nowrap">
            Document File
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            onChange={handleFileChange}
            disabled={uploading}
            className="block h-10 w-full cursor-pointer rounded-md border border-[var(--border-medium)] bg-[var(--bg-main)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] file:mr-2.5 file:cursor-pointer file:rounded-full file:border file:border-[var(--border-medium)] file:bg-[var(--bg-secondary)] file:px-3 file:py-1 file:text-xs file:font-medium file:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        <div>
          <label className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] mb-1.5 whitespace-nowrap">
            Document Title <span className="opacity-70">(Optional)</span>
          </label>
          <input
            type="text"
            maxLength={255}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={uploading}
            placeholder="e.g., Semester V Marksheet"
            className="h-10 w-full rounded-md border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--text-primary)] focus:outline-none disabled:opacity-50"
          />
        </div>

        <div>
          <label
            htmlFor="doc-upload-destination"
            className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] mb-1.5 whitespace-nowrap"
          >
            Upload Destination
          </label>
          <select
            id="doc-upload-destination"
            aria-label="Upload Destination"
            value={uploadDestination}
            onChange={(e) =>
              setUploadDestination(e.target.value as DocumentUploadDestination)
            }
            disabled={uploading}
            className="h-10 w-full rounded-md border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--text-primary)] focus:outline-none disabled:opacity-50"
          >
            {DOCUMENT_UPLOAD_DESTINATION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {showNotes && (
        <div>
          <label className="block font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] mb-1.5">
            Notes <span className="opacity-70">(Optional)</span>
          </label>
          <textarea
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            disabled={uploading}
            placeholder="Optional personal notes about this document (kept private)."
            className="w-full rounded-md border border-[var(--border-medium)] bg-[var(--bg-main)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:border-[var(--text-primary)] focus:outline-none disabled:opacity-50"
          />
        </div>
      )}

      {showEducationToggle && (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2.5 text-xs">
          <input
            type="checkbox"
            checked={showInEducation}
            onChange={(e) => setShowInEducation(e.target.checked)}
            disabled={uploading}
            className="mt-0.5 h-3.5 w-3.5 rounded border-[var(--border-medium)] accent-[var(--accent)]"
          />
          <div>
            <p className="font-medium text-[var(--text-primary)]">
              Show in my private Education workspace
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Controls listing in your private Education tab only. Uploaded files remain private and are never shared publicly.
            </p>
          </div>
        </label>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[var(--text-secondary)]">
          {selectedFile
            ? `Selected: ${selectedFile.name} (${formatFileSize(selectedFile.size)})`
            : 'Accepted: PDF, JPEG, or PNG (max 10 MB).'}
        </div>
        {!renderFooter && (
          <div className="flex flex-wrap items-center gap-2">
            {aiSortControl}
            {uploadButton}
          </div>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="flex items-center gap-1.5 text-xs text-[var(--danger-text)]"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      )}
      {successMsg && (
        <p
          role="status"
          className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{successMsg}</span>
        </p>
      )}
    </div>
  );

  if (renderFooter) {
    return (
      <>
        {formContent}
        {renderFooter({ aiSortControl, uploadButton })}
      </>
    );
  }

  return formContent;
};
