"""Adaptive PDF and image preprocessing for AI Sort (PyMuPDF + Pillow + optional OCR)."""

from collections.abc import Callable
from io import BytesIO
import logging
from typing import Literal

from PIL import Image, ImageOps, UnidentifiedImageError
import pymupdf

from app.core.config import Settings
from app.core.exceptions import AppException
from app.services.ai_sort_provider import PreparedPage

logger = logging.getLogger("folio360.ai_sort.preprocessor")

OcrCallable = Callable[[bytes], str]
MIN_SUFFICIENT_EMBEDDED_TEXT_CHARS = 40


_OCR_TIMEOUT_SECONDS = 15


def is_ocr_available() -> bool:
    """Return True when pytesseract and the native tesseract executable are available."""
    try:
        import pytesseract  # type: ignore[import-not-found]

        pytesseract.get_tesseract_version()
        return True
    except Exception:
        return False


def _default_ocr_image_bytes(
    image_jpeg_bytes: bytes,
    *,
    timeout_seconds: int = _OCR_TIMEOUT_SECONDS,
) -> tuple[str, Literal["ok", "missing", "failed"]]:
    """Run Tesseract OCR only if pytesseract and the tesseract binary are available."""
    try:
        import pytesseract  # type: ignore[import-not-found]
    except ImportError:
        logger.warning("OCR skipped: pytesseract package is not installed")
        return "", "missing"

    tesseract_not_found_cls = getattr(pytesseract, "TesseractNotFoundError", OSError)
    try:
        with Image.open(BytesIO(image_jpeg_bytes)) as img:
            text = str(pytesseract.image_to_string(img, timeout=timeout_seconds) or "").strip()
            return text, "ok"
    except tesseract_not_found_cls:
        logger.warning("OCR skipped: native tesseract executable is not installed or not on PATH")
        return "", "missing"
    except RuntimeError as exc:
        logger.warning("OCR timed out or failed: exception=%s", type(exc).__name__)
        return "", "failed"
    except Exception as exc:
        logger.warning("OCR fallback failed: exception=%s", type(exc).__name__)
        return "", "failed"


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


def prepare_pdf_page(
    pdf_bytes: bytes,
    *,
    page_number: int,
    settings: Settings,
    ocr_fn: OcrCallable | None = None,
) -> PreparedPage:
    """
    Extract embedded text from a single 1-based PDF page; render JPEG and run
    optional OCR fallback when embedded text is insufficient.
    """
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
            embedded_text = (page.get_text("text") or "").strip()

            # Render bounded JPEG image directly within AI_SORT_IMAGE_MAX_DIM_PX
            rect = page.rect
            longest_pt = max(float(rect.width), float(rect.height), 1.0)
            zoom = max(0.1, min(2.0, float(settings.AI_SORT_IMAGE_MAX_DIM_PX) / longest_pt))
            matrix = pymupdf.Matrix(zoom, zoom)
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            try:
                raw_png = pix.tobytes("png")
            finally:
                pix = None
            jpeg_bytes = normalize_image_to_jpeg(
                raw_png,
                max_dim_px=settings.AI_SORT_IMAGE_MAX_DIM_PX,
                jpeg_quality=settings.AI_SORT_IMAGE_JPEG_QUALITY,
            )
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
        if ocr_fn is not None:
            try:
                ocr_text = (ocr_fn(jpeg_bytes) or "").strip()
                ocr_status = "ok"
            except Exception as exc:
                logger.warning("OCR invocation raised error: exception=%s", type(exc).__name__)
                ocr_text = ""
                ocr_status = "failed"
        else:
            ocr_text, ocr_status = _default_ocr_image_bytes(jpeg_bytes)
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
    """Normalize an image upload (EXIF rotation + resize) and optionally extract OCR text."""
    jpeg_bytes = normalize_image_to_jpeg(
        image_bytes,
        max_dim_px=settings.AI_SORT_IMAGE_MAX_DIM_PX,
        jpeg_quality=settings.AI_SORT_IMAGE_JPEG_QUALITY,
    )
    ocr_status: Literal["not_needed", "ok", "missing", "failed"] = "not_needed"
    if ocr_fn is not None:
        try:
            ocr_text = (ocr_fn(jpeg_bytes) or "").strip()
            ocr_status = "ok"
        except Exception as exc:
            logger.warning("Image OCR invocation raised error: exception=%s", type(exc).__name__)
            ocr_text = ""
            ocr_status = "failed"
    else:
        ocr_text, ocr_status = _default_ocr_image_bytes(jpeg_bytes)
    return PreparedPage(
        page_number=1,
        image_jpeg_bytes=jpeg_bytes,
        extracted_text=ocr_text,
        text_source="ocr" if ocr_text else "none",
        ocr_status=ocr_status,
    )
