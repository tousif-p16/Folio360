import React, { useEffect, useState } from 'react';
import { ArrowUpRight, FileImage, FileText, Globe } from 'lucide-react';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  formatMimeShort,
  isImageMimeType,
  isPdfMimeType,
} from '@/features/certificates/DocumentThumbnail';
import {
  formatDocumentCategory,
  formatFileSize,
} from '@/features/documents/DocumentUploadWidget';
import type { PublicProfileDocument } from '@/types/api';
import { PublicSectionHeader } from './PublicSectionHeader';

interface PublicDocumentsSectionProps {
  items: PublicProfileDocument[];
  indexLabel?: string;
}

async function renderPublicPdfFirstPage(bytes: ArrayBuffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
  });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 360;
    const scale = baseViewport.width > 0 ? targetWidth / baseViewport.width : 1;
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context unavailable');
    }

    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvas,
      canvasContext: context,
      viewport,
    }).promise;

    return canvas.toDataURL('image/jpeg', 0.84);
  } finally {
    await pdf.cleanup();
    await loadingTask.destroy();
  }
}

export const PublicDocumentCard: React.FC<{ doc: PublicProfileDocument }> = ({ doc }) => {
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);

  const isPdf = isPdfMimeType(doc.mime_type);
  const isImage = isImageMimeType(doc.mime_type);

  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;
    const controller = new AbortController();

    setPreviewSrc(null);
    setPreviewError(false);

    if (!doc.content_url || (!isPdf && !isImage)) {
      return () => {
        controller.abort();
      };
    }

    if (isImage) {
      // Public image endpoint can be rendered after verifying fetch or directly; fetching into object URL
      // lets us gracefully fall back if unavailable and keeps cleanup predictable.
      fetch(doc.content_url, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error('Image unavailable');
          return res.blob();
        })
        .then((blob) => {
          if (!active) return;
          createdObjectUrl = URL.createObjectURL(blob);
          setPreviewSrc(createdObjectUrl);
        })
        .catch(() => {
          if (active && !controller.signal.aborted) {
            setPreviewError(true);
          }
        });
    } else if (isPdf) {
      fetch(doc.content_url, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error('PDF unavailable');
          return res.arrayBuffer();
        })
        .then((bytes) => renderPublicPdfFirstPage(bytes))
        .then((dataUrl) => {
          if (active) setPreviewSrc(dataUrl);
        })
        .catch(() => {
          if (active && !controller.signal.aborted) {
            setPreviewError(true);
          }
        });
    }

    return () => {
      active = false;
      controller.abort();
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [doc.id, doc.content_url, doc.mime_type, isImage, isPdf]);

  const FallbackIcon = isImage ? FileImage : FileText;

  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] transition-colors hover:border-[var(--border-medium)]">
      <a
        href={doc.content_url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open public document ${doc.title}`}
        className="group relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-main)]"
      >
        {previewSrc && !previewError ? (
          <img
            src={previewSrc}
            alt={`Preview of ${doc.title}`}
            className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-[var(--text-secondary)]">
            <FallbackIcon className="h-7 w-7 opacity-75" />
            <span className="font-mono text-[10px] uppercase tracking-[0.14em]">
              {formatMimeShort(doc.mime_type)}
            </span>
          </div>
        )}
        <span className="pointer-events-none absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)]/90 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-primary)] backdrop-blur-xs">
          <Globe className="h-2.5 w-2.5 text-[var(--accent)]" />
          Public
        </span>
      </a>

      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
            <span>{formatDocumentCategory(doc.category)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatMimeShort(doc.mime_type)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatFileSize(doc.size_bytes)}</span>
          </div>
          <h3 className="mt-1.5 line-clamp-2 font-serif text-lg leading-snug text-[var(--text-primary)]">
            {doc.title}
          </h3>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
            {new Date(doc.uploaded_at).toLocaleDateString()}
          </span>
          <a
            href={doc.content_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--text-primary)] underline decoration-[var(--border-medium)] underline-offset-4 transition-colors hover:text-[var(--accent)] hover:decoration-[var(--accent)]"
          >
            Open
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </article>
  );
};

export const PublicDocumentsSection: React.FC<PublicDocumentsSectionProps> = ({
  items,
  indexLabel,
}) => {
  if (items.length === 0) return null;

  return (
    <section
      id="documents"
      aria-labelledby="documents-heading"
      className="scroll-mt-16 border-b border-[var(--border-subtle)] py-14 sm:py-20"
    >
      <div className="mx-auto max-w-[1200px] px-6 md:px-10">
        <PublicSectionHeader
          headingId="documents-heading"
          indexLabel={indexLabel}
          eyebrow="Documents"
          title="Documents"
          count={items.length}
        />

        <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((doc) => (
            <PublicDocumentCard key={doc.id} doc={doc} />
          ))}
        </div>
      </div>
    </section>
  );
};
