"""Adaptive PDF and image preprocessing for Quick Sort (fast text extraction, lazy rendering, OCR)."""

from collections.abc import Callable
from io import BytesIO
import logging
import shutil
import threading
from typing import Any, Literal

from PIL import Image, ImageOps, UnidentifiedImageError
import pymupdf

from app.core.config import Settings
from app.core.exceptions import AppException
from app.services.ai_sort_provider import PreparedPage
from app.services.quick_sort_dataset import normalize_document_text

logger = logging.getLogger("folio360.ai_sort.preprocessor")

OcrCallable = Callable[[bytes], str]
MIN_SUFFICIENT_EMBEDDED_TEXT_CHARS = 40
MIN_SUFFICIENT_OCR_TEXT_CHARS = 40
DEFAULT_MAX_TOTAL_EXTRACTED_CHARS = 12000

_OCR_TIMEOUT_SECONDS = 15
_OCR_MISSING_LOGGED = False
_RAPIDOCR_LOCK = threading.Lock()
_RAPIDOCR_ENGINE: Any = None
_RAPIDOCR_INIT_FAILED = False


def _get_rapidocr_engine() -> Any:
    """Lazily initialize and cache a thread-safe RapidOCR ONNX engine (CPU)."""
    global _RAPIDOCR_ENGINE, _RAPIDOCR_INIT_FAILED
    if _RAPIDOCR_INIT_FAILED:
        return None
    with _RAPIDOCR_LOCK:
        if _RAPIDOCR_ENGINE is not None:
            return _RAPIDOCR_ENGINE
        if _RAPIDOCR_INIT_FAILED:
            return None
        try:
            from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]

            _RAPIDOCR_ENGINE = RapidOCR()
            return _RAPIDOCR_ENGINE
        except ImportError:
            return None
        except Exception as exc:
            _RAPIDOCR_INIT_FAILED = True
            logger.warning(
                "RapidOCR engine unavailable (%s); falling back to Tesseract check",
                type(exc).__name__,
            )
            return None


def is_ocr_available() -> bool:
    """Return True when RapidOCR ONNX or native Tesseract executable is available."""
    if _get_rapidocr_engine() is not None:
        return True
    try:
        if shutil.which("tesseract") is None:
            return False
        import pytesseract  # type: ignore[import-not-found]

        pytesseract.get_tesseract_version()
        return True
    except Exception:
        return False


def _prepare_image_copy_for_ocr(image_jpeg_bytes: bytes) -> bytes:
    """Apply lightweight autocontrast to an OCR copy only when grayscale contrast spread is narrow."""
    try:
        with Image.open(BytesIO(image_jpeg_bytes)) as img:
            gray = img.convert("L")
            extrema = gray.getextrema()
            spread = int(extrema[1]) - int(extrema[0]) if isinstance(extrema, tuple) else 255
            if spread < 120:
                enhanced = ImageOps.autocontrast(gray, cutoff=1)
                buf = BytesIO()
                enhanced.save(buf, format="JPEG", quality=90)
                return buf.getvalue()
    except Exception:
        pass
    return image_jpeg_bytes


def _default_ocr_image_bytes(
    image_jpeg_bytes: bytes,
    *,
    timeout_seconds: int = _OCR_TIMEOUT_SECONDS,
) -> tuple[str, Literal["ok", "missing", "failed"]]:
    """Run offline OCR via RapidOCR ONNX first, falling back to Tesseract if needed."""
    global _OCR_MISSING_LOGGED
    rapid = _get_rapidocr_engine()
    if rapid is not None:
        try:
            with Image.open(BytesIO(image_jpeg_bytes)) as raw_img:
                rgb = ImageOps.exif_transpose(raw_img).convert("RGB")
                w, h = rgb.size
                if max(w, h) > 2200:
                    scale = 2200.0 / float(max(w, h))
                    rgb = rgb.resize(
                        (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                        Image.Resampling.LANCZOS,
                    )
                png_buf = BytesIO()
                rgb.save(png_buf, format="PNG")
                ocr_bytes = png_buf.getvalue()
            res, _ = rapid(ocr_bytes)
            if not res:
                return "", "ok"
            lines = [str(line[1]).strip() for line in res if line and len(line) >= 2 and line[1]]
            return normalize_document_text(" ".join(lines)), "ok"
        except ImportError:
            pass
        except Exception as exc:
            logger.warning("RapidOCR failed on image: exception=%s", type(exc).__name__)
            return "", "failed"

    if shutil.which("tesseract") is None:
        if not _OCR_MISSING_LOGGED:
            _OCR_MISSING_LOGGED = True
            logger.warning("OCR skipped: native tesseract executable is not installed or not on PATH")
        return "", "missing"
    try:
        import pytesseract  # type: ignore[import-not-found]
    except ImportError:
        logger.warning("OCR skipped: pytesseract package is not installed")
        return "", "missing"

    tesseract_not_found_cls = getattr(pytesseract, "TesseractNotFoundError", OSError)
    try:
        ocr_input = _prepare_image_copy_for_ocr(image_jpeg_bytes)
        with Image.open(BytesIO(ocr_input)) as img:
            text = str(pytesseract.image_to_string(img, timeout=timeout_seconds) or "").strip()
            return normalize_document_text(text), "ok"
    except tesseract_not_found_cls:
        if not _OCR_MISSING_LOGGED:
            _OCR_MISSING_LOGGED = True
            logger.warning("OCR skipped: native tesseract executable is not installed or not on PATH")
        return "", "missing"
    except RuntimeError as exc:
        logger.warning("OCR timed out or failed: exception=%s", type(exc).__name__)
        return "", "failed"
    except Exception as exc:
        logger.warning("OCR fallback failed: exception=%s", type(exc).__name__)
        return "", "failed"


def _run_ocr(
    jpeg_bytes: bytes,
    *,
    ocr_fn: OcrCallable | None = None,
) -> tuple[str, Literal["ok", "missing", "failed"]]:
    if ocr_fn is not None:
        try:
            raw = ocr_fn(jpeg_bytes) or ""
            return normalize_document_text(str(raw)), "ok"
        except Exception as exc:
            logger.warning("OCR invocation raised error: exception=%s", type(exc).__name__)
            return "", "failed"
    return _default_ocr_image_bytes(jpeg_bytes)


def normalize_image_to_jpeg(
    image_bytes: bytes,
    *,
    max_dim_px: int = 1600,
    jpeg_quality: int = 85,
) -> bytes:
    """Apply EXIF orientation correction, resize within max_dim_px, and encode as JPEG."""
    try:
        with Image.open(BytesIO(image_bytes)) as raw_img:
            img = ImageOps.exif_transpose(raw_img)
            if img.mode != "RGB":
                img = img.convert("RGB")
            width, height = img.size
            longest = max(width, height)
            if longest > max_dim_px:
                scale = max_dim_px / float(longest)
                new_size = (max(1, int(round(width * scale))), max(1, int(round(height * scale))))
                img = img.resize(new_size, Image.Resampling.LANCZOS)
            out = BytesIO()
            img.save(out, format="JPEG", quality=jpeg_quality, optimize=True)
            return out.getvalue()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as exc:
        raise AppException(
            message=f"Malformed or unsupported image content: {type(exc).__name__}",
            status_code=422,
            public_message="Image file is malformed or exceeds safe image dimensions.",
            error_code="MALFORMED_FILE",
        ) from None


def _render_loaded_pdf_page_jpeg(page: pymupdf.Page, *, settings: Settings) -> bytes:
    """Render a single already-loaded PyMuPDF page into a bounded JPEG image."""
    rect = page.rect
    longest_pt = max(float(rect.width), float(rect.height), 1.0)
    zoom = max(0.1, min(2.0, float(settings.AI_SORT_IMAGE_MAX_DIM_PX) / longest_pt))
    matrix = pymupdf.Matrix(zoom, zoom)
    pix = page.get_pixmap(matrix=matrix, alpha=False)
    try:
        raw_png = pix.tobytes("png")
    finally:
        pix = None
    return normalize_image_to_jpeg(
        raw_png,
        max_dim_px=settings.AI_SORT_IMAGE_MAX_DIM_PX,
        jpeg_quality=settings.AI_SORT_IMAGE_JPEG_QUALITY,
    )


def select_pdf_pages_for_inspection(total_pages: int, *, max_pages: int = 3) -> list[int]:
    """Select bounded 1-based page numbers covering start, relevant middle, and end pages."""
    if total_pages <= 0:
        return []
    limit = max(1, max_pages)
    if total_pages <= limit:
        return list(range(1, total_pages + 1))
    if limit == 1:
        return [1]
    if limit == 2:
        return [1, total_pages]

    selected: list[int] = [1]
    # Include page 2 first in case page 1 is a generic cover page, plus middle pages up to limit - 1
    interior_slots = limit - 2
    candidates = [2]
    if total_pages > 4:
        mid = (total_pages + 1) // 2
        if mid not in candidates and mid < total_pages:
            candidates.append(mid)
    for page_num in range(3, total_pages):
        if len(candidates) >= interior_slots + 2:
            break
        if page_num not in candidates:
            candidates.append(page_num)
    for c in candidates:
        if len(selected) >= limit - 1:
            break
        if c not in selected and c < total_pages:
            selected.append(c)
    if total_pages not in selected:
        selected.append(total_pages)
    return sorted(selected[:limit])


def get_pdf_page_count(pdf_bytes: bytes) -> int:
    """Return total page count of a PDF without rendering pages."""
    try:
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
            if doc.is_encrypted and doc.needs_pass:
                raise AppException(
                    message="Encrypted PDF requires a password",
                    status_code=422,
                    public_message="Password-protected PDFs are not supported for AI Sort.",
                    error_code="UNSUPPORTED_DOCUMENT_TYPE",
                )
            return int(doc.page_count)
    except AppException:
        raise
    except Exception as exc:
        raise AppException(
            message=f"Malformed or unreadable PDF: {type(exc).__name__}",
            status_code=422,
            public_message="PDF file is malformed or unreadable.",
            error_code="MALFORMED_FILE",
        ) from None


def extract_pdf_pages_fast(
    pdf_bytes: bytes,
    *,
    settings: Settings,
    ocr_fn: OcrCallable | None = None,
    max_pages: int | None = None,
    page_numbers: list[int] | None = None,
) -> tuple[int, list[PreparedPage]]:
    """
    Fast bounded PDF preprocessing path:
    - Opens the PDF once.
    - Extracts normalized embedded text on selected pages.
    - Skips PNG/JPEG rendering and OCR when embedded text is sufficient (>= 40 chars).
    - Renders bounded JPEG and invokes OCR ONLY on pages lacking sufficient embedded text.
    """
    max_per_page = getattr(settings, "AI_SORT_MAX_EXTRACTED_CHARS_PER_PAGE", 4000)
    try:
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
            if doc.is_encrypted and doc.needs_pass:
                raise AppException(
                    message="Encrypted PDF requires a password",
                    status_code=422,
                    public_message="Password-protected PDFs are not supported for AI Sort.",
                    error_code="UNSUPPORTED_DOCUMENT_TYPE",
                )
            total_pages = int(doc.page_count)
            if total_pages < 1:
                raise AppException(
                    message="PDF has no pages",
                    status_code=422,
                    public_message="PDF contains no readable pages.",
                    error_code="UNSUPPORTED_DOCUMENT_TYPE",
                )

            selected = (
                page_numbers
                if page_numbers is not None
                else select_pdf_pages_for_inspection(
                    total_pages,
                    max_pages=max_pages or settings.AI_SORT_MAX_PAGES_PER_DOC,
                )
            )
            prepared: list[PreparedPage] = []
            remaining_total_chars = DEFAULT_MAX_TOTAL_EXTRACTED_CHARS
            for page_num in selected:
                if page_num < 1 or page_num > total_pages:
                    raise ValueError(f"Page number {page_num} out of range (1..{total_pages})")
                page = doc.load_page(page_num - 1)
                embedded_text = normalize_document_text(
                    page.get_text("text") or "",
                    max_chars=max(1, min(max_per_page, remaining_total_chars)),
                )

                if len(embedded_text) >= MIN_SUFFICIENT_EMBEDDED_TEXT_CHARS:
                    remaining_total_chars = max(0, remaining_total_chars - len(embedded_text))
                    prepared.append(
                        PreparedPage(
                            page_number=page_num,
                            image_jpeg_bytes=None,
                            extracted_text=embedded_text,
                            text_source="embedded_text",
                            ocr_status="not_needed",
                        )
                    )
                    continue

                # Scanned or low-text page: render JPEG and run bounded OCR
                jpeg_bytes = _render_loaded_pdf_page_jpeg(page, settings=settings)
                ocr_raw, ocr_status = _run_ocr(jpeg_bytes, ocr_fn=ocr_fn)
                ocr_text = normalize_document_text(
                    ocr_raw,
                    max_chars=max(1, min(max_per_page, remaining_total_chars)) if ocr_raw else max_per_page,
                )
                if ocr_text:
                    final_text = ocr_text
                    text_source: Literal["embedded_text", "ocr", "none"] = "ocr"
                else:
                    final_text = embedded_text
                    text_source = "none"
                remaining_total_chars = max(0, remaining_total_chars - len(final_text))
                prepared.append(
                    PreparedPage(
                        page_number=page_num,
                        image_jpeg_bytes=jpeg_bytes,
                        extracted_text=final_text,
                        text_source=text_source,
                        ocr_status=ocr_status,
                    )
                )
            return total_pages, prepared
    except (AppException, ValueError):
        raise
    except Exception as exc:
        raise AppException(
            message=f"Failed to preprocess PDF pages: {type(exc).__name__}",
            status_code=422,
            public_message="PDF pages could not be rendered or read.",
            error_code="MALFORMED_FILE",
        ) from None


def render_pages_for_vision(
    pdf_bytes: bytes,
    *,
    pages: list[PreparedPage],
    settings: Settings,
) -> list[PreparedPage]:
    """Lazily render JPEG images only for pages that need visual AI inspection."""
    missing_nums = [p.page_number for p in pages if p.image_jpeg_bytes is None]
    if not missing_nums:
        return pages

    try:
        rendered_by_page: dict[int, bytes] = {}
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
            for page_num in missing_nums:
                if 1 <= page_num <= doc.page_count:
                    rendered_by_page[page_num] = _render_loaded_pdf_page_jpeg(
                        doc.load_page(page_num - 1),
                        settings=settings,
                    )
        return [
            PreparedPage(
                page_number=p.page_number,
                image_jpeg_bytes=(
                    p.image_jpeg_bytes
                    if p.image_jpeg_bytes is not None
                    else rendered_by_page.get(p.page_number)
                ),
                extracted_text=p.extracted_text,
                text_source=p.text_source,
                ocr_status=p.ocr_status,
            )
            for p in pages
        ]
    except Exception as exc:
        raise AppException(
            message=f"Failed to render PDF pages for vision fallback: {type(exc).__name__}",
            status_code=422,
            public_message="PDF page could not be rendered or read.",
            error_code="MALFORMED_FILE",
        ) from None


def prepare_pdf_page(
    pdf_bytes: bytes,
    *,
    page_number: int,
    settings: Settings,
    ocr_fn: OcrCallable | None = None,
    render_image: bool = True,
) -> PreparedPage:
    """
    Extract embedded text from a single 1-based PDF page.

    When render_image=False, skips rasterization completely if embedded text is sufficient.
    Preserves render_image=True default for legacy callers/tests expecting rendered JPEGs.
    """
    if not render_image:
        _, pages = extract_pdf_pages_fast(
            pdf_bytes,
            settings=settings,
            ocr_fn=ocr_fn,
            page_numbers=[page_number],
        )
        return pages[0]

    try:
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
            if doc.is_encrypted and doc.needs_pass:
                raise AppException(
                    message="Encrypted PDF requires a password",
                    status_code=422,
                    public_message="Password-protected PDFs are not supported for AI Sort.",
                    error_code="UNSUPPORTED_DOCUMENT_TYPE",
                )
            if page_number < 1 or page_number > doc.page_count:
                raise ValueError(f"Page number {page_number} out of range (1..{doc.page_count})")
            page = doc.load_page(page_number - 1)
            embedded_text = normalize_document_text(
                page.get_text("text") or "",
                max_chars=getattr(settings, "AI_SORT_MAX_EXTRACTED_CHARS_PER_PAGE", 4000),
            )
            jpeg_bytes = _render_loaded_pdf_page_jpeg(page, settings=settings)
    except AppException:
        raise
    except ValueError:
        raise
    except Exception as exc:
        raise AppException(
            message=f"Failed to preprocess PDF page: {type(exc).__name__}",
            status_code=422,
            public_message="PDF page could not be rendered or read.",
            error_code="MALFORMED_FILE",
        ) from None

    text_source: Literal["embedded_text", "ocr", "none"] = (
        "embedded_text" if len(embedded_text) >= MIN_SUFFICIENT_EMBEDDED_TEXT_CHARS else "none"
    )
    ocr_status: Literal["not_needed", "ok", "missing", "failed"] = "not_needed"
    final_text = embedded_text
    if len(embedded_text) < MIN_SUFFICIENT_EMBEDDED_TEXT_CHARS:
        ocr_text, ocr_status = _run_ocr(jpeg_bytes, ocr_fn=ocr_fn)
        if ocr_text:
            final_text = ocr_text
            text_source = "ocr"

    return PreparedPage(
        page_number=page_number,
        image_jpeg_bytes=jpeg_bytes,
        extracted_text=final_text,
        text_source=text_source,
        ocr_status=ocr_status,
    )


def prepare_image_document(
    image_bytes: bytes,
    *,
    settings: Settings,
    ocr_fn: OcrCallable | None = None,
) -> PreparedPage:
    """Normalize an image upload (EXIF rotation + bounded resize) and extract OCR text."""
    jpeg_bytes = normalize_image_to_jpeg(
        image_bytes,
        max_dim_px=settings.AI_SORT_IMAGE_MAX_DIM_PX,
        jpeg_quality=settings.AI_SORT_IMAGE_JPEG_QUALITY,
    )
    ocr_text, ocr_status = _run_ocr(jpeg_bytes, ocr_fn=ocr_fn)
    return PreparedPage(
        page_number=1,
        image_jpeg_bytes=jpeg_bytes,
        extracted_text=ocr_text,
        text_source="ocr" if ocr_text else "none",
        ocr_status=ocr_status,
    )
