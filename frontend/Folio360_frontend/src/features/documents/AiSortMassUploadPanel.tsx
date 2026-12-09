import React, { useRef, useState } from 'react';
import { AlertCircle, FileUp, Loader2, Sparkles, Upload, X } from 'lucide-react';
import { PillButton } from '@/design/components/PillButton';
import {
  formatFileSize,
  validateUploadFile,
} from '@/features/documents/DocumentUploadWidget';
import { AI_SORT_DEFAULT_BATCH_LIMIT } from '@/features/documents/aiSortHelpers';

interface AiSortMassUploadPanelProps {
  busy: boolean;
  cancelling?: boolean;
  onStartBatchUpload: (files: File[]) => void;
  onCancelBatch?: () => void;
}

export const AiSortMassUploadPanel: React.FC<AiSortMassUploadPanelProps> = ({
  busy,
  cancelling = false,
  onStartBatchUpload,
  onCancelBatch,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const addFiles = (incoming: FileList | File[] | null) => {
    if (!incoming || incoming.length === 0) return;
    setError(null);
    const rejected: string[] = [];

    setStagedFiles((prev) => {
      const next = [...prev];
      const existingKeys = new Set(next.map((f) => `${f.name}:${f.size}`));

      for (const file of Array.from(incoming)) {
        const validationMsg = validateUploadFile(file);
        if (validationMsg) {
          rejected.push(`${file.name}: ${validationMsg}`);
          continue;
        }
        const dedupeKey = `${file.name}:${file.size}`;
        if (existingKeys.has(dedupeKey)) continue;
        if (next.length >= AI_SORT_DEFAULT_BATCH_LIMIT) {
          rejected.push(
            `Batch limit is ${AI_SORT_DEFAULT_BATCH_LIMIT} files; extra files were omitted.`,
          );
          break;
        }
        existingKeys.add(dedupeKey);
        next.push(file);
      }
      return next;
    });

    if (rejected.length > 0) {
      setError(rejected[0]);
    }
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const handleRemoveFile = (index: number) => {
    setStagedFiles((prev) => prev.filter((_, idx) => idx !== index));
    setError(null);
  };

  const handleUploadClick = () => {
    if (stagedFiles.length === 0 || busy) return;
    const filesToUpload = [...stagedFiles];
    setStagedFiles([]);
    setError(null);
    onStartBatchUpload(filesToUpload);
  };

  return (
    <section
      aria-labelledby="ai-sort-mass-upload-heading"
      className="space-y-3 rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div>
          <h2
            id="ai-sort-mass-upload-heading"
            className="font-serif text-xl text-[var(--text-primary)]"
          >
            Upload &amp; sort new files
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            PDF, JPEG, or PNG · up to {AI_SORT_DEFAULT_BATCH_LIMIT} files (10 MB max each).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {stagedFiles.length > 0 && !busy && (
            <PillButton
              variant="ghost"
              size="sm"
              onClick={() => {
                setStagedFiles([]);
                setError(null);
              }}
            >
              Clear files
            </PillButton>
          )}
          {busy && onCancelBatch && (
            <PillButton
              variant="secondary"
              size="sm"
              disabled={cancelling}
              onClick={onCancelBatch}
            >
              <X className="h-3.5 w-3.5" />
              {cancelling ? 'Cancelling…' : 'Cancel'}
            </PillButton>
          )}
          <PillButton
            variant="primary"
            size="sm"
            disabled={stagedFiles.length === 0 || busy}
            onClick={handleUploadClick}
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Uploading Batch…
              </>
            ) : (
              <>
                <Upload className="h-3.5 w-3.5" />
                Upload &amp; AI Sort{stagedFiles.length > 0 ? ` (${stagedFiles.length})` : ''}
              </>
            )}
          </PillButton>
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        aria-label="Mass upload documents for AI Sort"
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        disabled={busy}
        onChange={(e) => addFiles(e.target.files)}
        className="sr-only"
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!busy) addFiles(e.dataTransfer.files);
        }}
        onClick={() => {
          if (!busy) inputRef.current?.click();
        }}
        className={`flex cursor-pointer items-center gap-3.5 rounded-xl border border-dashed px-4 py-3.5 text-left transition-colors ${
          dragOver
            ? 'border-[var(--accent)] bg-[var(--bg-secondary)]/80'
            : 'border-[var(--border-medium)] bg-[var(--bg-main)] hover:border-[var(--text-primary)]/40 hover:bg-[var(--bg-secondary)]/40'
        } ${busy ? 'pointer-events-none opacity-60' : ''}`}
      >
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--accent)]">
          <FileUp className="h-4 w-4" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            Drop files here, or click to browse
          </p>
          <p className="text-xs text-[var(--text-secondary)]">
            Saved privately to your Document Vault and sorted automatically.
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-xs text-[var(--danger-text)]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {stagedFiles.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
            <span>Ready to upload ({stagedFiles.length})</span>
            <span className="inline-flex items-center gap-1">
              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
              Auto-queues AI Sort
            </span>
          </div>
          <ul className="max-h-[160px] space-y-1.5 overflow-y-auto pr-1">
            {stagedFiles.map((file, idx) => (
              <li
                key={`${file.name}-${file.size}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-main)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-[var(--text-primary)]">{file.name}</p>
                  <p className="font-mono text-[10px] text-[var(--text-secondary)]">
                    {formatFileSize(file.size)}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveFile(idx);
                  }}
                  className="shrink-0 cursor-pointer rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
