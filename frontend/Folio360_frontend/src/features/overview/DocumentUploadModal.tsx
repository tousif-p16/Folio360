import React, { useEffect } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PillButton } from '@/design/components/PillButton';
import { DocumentUploadWidget } from '@/features/documents/DocumentUploadWidget';
import type { Document } from '@/types/api';

interface DocumentUploadModalProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (doc: Document) => void;
}

export const DocumentUploadModal: React.FC<DocumentUploadModalProps> = ({
  open,
  onClose,
  onUploaded,
}) => {
  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="overview-upload-modal-title"
        className="f360-mobile-sheet-reveal flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] shadow-2xl sm:my-auto sm:max-h-[calc(100dvh-2rem)] sm:rounded-xl"
      >
        <div
          aria-hidden="true"
          className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-[var(--border-medium)] sm:hidden"
        />
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-4 py-3.5 sm:px-6 sm:py-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
              DOCUMENT VAULT
            </p>
            <h2
              id="overview-upload-modal-title"
              className="mt-1 font-serif text-2xl text-[var(--text-primary)]"
            >
              Upload Document
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upload dialog"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <DocumentUploadWidget
          onUploaded={onUploaded}
          showAiSortOption
          onAiSortBatchStarted={onClose}
          bodyClassName="overflow-y-auto px-4 py-4 sm:px-6 sm:py-5"
          renderFooter={({ aiSortControl, uploadButton }) => (
            <div className="flex flex-col-reverse gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 px-4 py-3.5 f360-safe-bottom sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6 sm:py-4">
              {/* Bottom-left: Close */}
              <div className="flex items-center justify-between sm:justify-start">
                <PillButton
                  variant="secondary"
                  size="sm"
                  onClick={onClose}
                  className="w-full sm:w-auto min-h-[40px] sm:min-h-0"
                >
                  Close
                </PillButton>
              </div>

              {/* Middle: Secondary workspace navigation links */}
              <div className="flex flex-wrap items-center justify-center gap-4">
                <Link
                  to="/workspace/documents"
                  onClick={onClose}
                  className="inline-flex items-center gap-1 py-1 font-mono text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  Open Document Vault
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                <span aria-hidden="true" className="text-[var(--border-medium)]">
                  ·
                </span>
                <Link
                  to="/workspace/documents/ai-sort"
                  onClick={onClose}
                  className="inline-flex items-center gap-1 py-1 font-mono text-xs text-[var(--accent)] transition-opacity hover:opacity-80"
                >
                  Open AI Sort
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              {/* Bottom-right: Primary upload actions */}
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                {aiSortControl}
                {uploadButton}
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
};
