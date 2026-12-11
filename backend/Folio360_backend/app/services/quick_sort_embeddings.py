"""Pretrained ONNX semantic text embeddings (FastEmbed) for local Quick Sort classification."""

from __future__ import annotations

import logging
import threading
from typing import Any

import numpy as np
from scipy import sparse
from sklearn.base import BaseEstimator, TransformerMixin

logger = logging.getLogger("folio360.quick_sort.embeddings")

DEFAULT_EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5"
DEFAULT_CROSS_ENCODER_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2"

DEFAULT_CLUSTER_QUERIES: tuple[str, ...] = (
    "University or college semester marksheet, grade card, or statement of marks listing subjects, credits, marks, and GPA.",
    "Official or unofficial university academic transcript listing courses completed, credit hours, semester grades, and cumulative GPA.",
    "Official university bachelor degree, master degree, doctorate, or polytechnic diploma certificate conferred upon graduation.",
    "Certificate of completion or training credential for finishing an online course, specialization, or certification program.",
    "Certificate of participation, workshop attendance, conference appreciation, excellence, or merit award.",
    "Formal internship offer letter or internship completion certificate from a company to a student intern.",
    "Employment confirmation, experience letter, relieving letter, or formal job offer appointment letter from an employer HR department.",
    "Personal curriculum vitae or professional resume listing career work experience, skills, education, and projects.",
    "Academic engineering capstone project report, research technical report, or scientific manuscript.",
    "Unrelated business invoice, fax sheet, form, advertisement, or miscellaneous non-portfolio administrative record.",
)

_EMBEDDER_LOCK = threading.Lock()
_EMBEDDERS: dict[str, Any] = {}
_CE_LOCK = threading.Lock()
_CROSS_ENCODERS: dict[str, Any] = {}


def get_cached_text_embedder(model_name: str = DEFAULT_EMBEDDING_MODEL) -> Any:
    """Load and cache a thread-safe FastEmbed ONNX TextEmbedding model per process."""
    with _EMBEDDER_LOCK:
        cached = _EMBEDDERS.get(model_name)
        if cached is not None:
            return cached
        from fastembed import TextEmbedding  # type: ignore[import-not-found]

        embedder = TextEmbedding(model_name=model_name, threads=6)
        _EMBEDDERS[model_name] = embedder
        logger.info("Loaded local FastEmbed ONNX embedding model=%s", model_name)
        return embedder


def get_cached_cross_encoder(model_name: str = DEFAULT_CROSS_ENCODER_MODEL) -> Any:
    """Load and cache a thread-safe FastEmbed ONNX TextCrossEncoder model per process."""
    with _CE_LOCK:
        cached = _CROSS_ENCODERS.get(model_name)
        if cached is not None:
            return cached
        from fastembed.rerank.cross_encoder import TextCrossEncoder  # type: ignore[import-not-found]

        ce = TextCrossEncoder(model_name=model_name, threads=6)
        _CROSS_ENCODERS[model_name] = ce
        logger.info("Loaded local FastEmbed ONNX cross-encoder model=%s", model_name)
        return ce


def _build_document_views(
    texts: list[str],
    *,
    head_chars: int,
    tail_chars: int,
) -> tuple[list[str], list[tuple[int, int]]]:
    """Build compact single-pass head+tail passage per document (fast CPU ONNX latency)."""
    passages: list[str] = []
    spans: list[tuple[int, int]] = []
    for raw in texts:
        cleaned = " ".join((raw or "").split())
        if not cleaned:
            cleaned = " "
        start_idx = len(passages)
        if tail_chars > 0 and len(cleaned) > head_chars + tail_chars:
            snippet = cleaned[:head_chars].rstrip() + " ... " + cleaned[-tail_chars:].lstrip()
        else:
            snippet = cleaned[: (head_chars + tail_chars)]
        passages.append(snippet)
        spans.append((start_idx, len(passages)))
    return passages, spans


def _l2_normalize_rows(matrix: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    safe_norms = np.where(norms > 1e-12, norms, 1.0)
    return (matrix / safe_norms).astype(np.float32, copy=False)


class FastEmbedSemanticTransformer(BaseEstimator, TransformerMixin):
    """
    Scikit-learn compatible transformer computing L2-normalized semantic embeddings via FastEmbed ONNX.

    Serializes strictly primitive parameters and fitted numpy centroid arrays (never ONNX sessions).
    """

    def __init__(
        self,
        model_name: str = DEFAULT_EMBEDDING_MODEL,
        head_chars: int = 1200,
        tail_chars: int = 1200,
        batch_size: int = 32,
        head_weight: float = 0.65,
    ) -> None:
        self.model_name = model_name
        self.head_chars = head_chars
        self.tail_chars = tail_chars
        self.batch_size = batch_size
        self.head_weight = head_weight

    def __getstate__(self) -> dict[str, Any]:
        return dict(self.__dict__)

    def __setstate__(self, state: dict[str, Any]) -> None:
        self.__dict__.update(state)

    def encode_unit_vectors(self, X: Any) -> np.ndarray:
        """Compute L2-normalized document semantic vectors for X."""
        texts = [str(item or "") for item in X]
        if not texts:
            dim = getattr(self, "embedding_dim_", 384)
            return np.zeros((0, dim), dtype=np.float32)

        passages, spans = _build_document_views(
            texts,
            head_chars=self.head_chars,
            tail_chars=self.tail_chars,
        )
        embedder = get_cached_text_embedder(self.model_name)
        raw_vecs = np.asarray(
            list(embedder.embed(passages, batch_size=self.batch_size)),
            dtype=np.float32,
        )
        raw_vecs = _l2_normalize_rows(raw_vecs)

        dim = raw_vecs.shape[1]
        out = np.zeros((len(texts), dim), dtype=np.float32)
        hw = float(self.head_weight)
        bw = max(0.0, 1.0 - hw)
        for row_idx, (start_idx, end_idx) in enumerate(spans):
            if end_idx - start_idx == 1:
                out[row_idx] = raw_vecs[start_idx]
            else:
                out[row_idx] = hw * raw_vecs[start_idx] + bw * raw_vecs[start_idx + 1]
        return _l2_normalize_rows(out)

    def _fit_from_vecs(self, probe_vecs: np.ndarray, y: Any) -> "FastEmbedSemanticTransformer":
        self.embedding_dim_ = int(probe_vecs.shape[1]) if probe_vecs.ndim == 2 and probe_vecs.shape[1] else 384
        if y is not None and len(probe_vecs) == len(list(y)):
            labels_arr = np.asarray([str(lbl) for lbl in y])
            classes = sorted(set(labels_arr.tolist()))
            centroids: list[np.ndarray] = []
            kept_classes: list[str] = []
            for cls_name in classes:
                mask = labels_arr == cls_name
                if not np.any(mask):
                    continue
                mean_vec = np.mean(probe_vecs[mask], axis=0, keepdims=True)
                normed = _l2_normalize_rows(mean_vec)[0]
                centroids.append(normed)
                kept_classes.append(cls_name)
            if centroids:
                self.classes_ = np.asarray(kept_classes, dtype=object)
                self.class_centroids_ = np.vstack(centroids).astype(np.float32, copy=False)
        return self

    def fit(self, X: Any, y: Any = None) -> "FastEmbedSemanticTransformer":
        """Compute embedding dimensionality and optional per-class unit centroids for OOD gating."""
        texts = [str(item or "") for item in X]
        probe_vecs = self.encode_unit_vectors(texts if texts else ["probe document"])
        return self._fit_from_vecs(probe_vecs, y)

    def fit_transform(self, X: Any, y: Any = None, **fit_params: Any) -> sparse.csr_matrix:
        """Fit centroids and return sparse CSR vectors in a single embedding pass."""
        texts = [str(item or "") for item in X]
        vecs = self.encode_unit_vectors(texts)
        self._fit_from_vecs(vecs if texts else self.encode_unit_vectors(["probe document"]), y)
        return sparse.csr_matrix(vecs)

    def transform(self, X: Any) -> sparse.csr_matrix:
        """Return sparse CSR view of L2-normalized semantic embeddings for FeatureUnion."""
        vecs = self.encode_unit_vectors(X)
        return sparse.csr_matrix(vecs)

    def max_centroid_cosine(self, X: Any, *, unit_vectors: np.ndarray | None = None) -> np.ndarray:
        """Return maximum cosine similarity of each document to fitted per-class centroids."""
        if not hasattr(self, "class_centroids_") or self.class_centroids_.size == 0:
            n = len(unit_vectors) if unit_vectors is not None else len(list(X))
            return np.ones((n,), dtype=np.float32)
        vecs = unit_vectors if unit_vectors is not None else self.encode_unit_vectors(X)
        sims = vecs @ self.class_centroids_.T
        return np.max(sims, axis=1).astype(np.float32, copy=False)


class FastEmbedCrossEncoderTransformer(BaseEstimator, TransformerMixin):
    """
    Scikit-learn compatible transformer scoring each document against learned canonical cluster descriptions
    via a compact FastEmbed ONNX cross-encoder. Serializes zero ONNX session objects.
    """

    def __init__(
        self,
        model_name: str = DEFAULT_CROSS_ENCODER_MODEL,
        queries: tuple[str, ...] = DEFAULT_CLUSTER_QUERIES,
        head_chars: int = 450,
        tail_chars: int = 150,
        batch_size: int = 32,
    ) -> None:
        self.model_name = model_name
        self.queries = queries
        self.head_chars = head_chars
        self.tail_chars = tail_chars
        self.batch_size = batch_size

    def __getstate__(self) -> dict[str, Any]:
        return dict(self.__dict__)

    def __setstate__(self, state: dict[str, Any]) -> None:
        self.__dict__.update(state)

    def fit(self, X: Any, y: Any = None) -> "FastEmbedCrossEncoderTransformer":
        self.n_features_out_ = len(self.queries) * 2
        return self

    def encode_scores(self, X: Any) -> np.ndarray:
        texts = [str(item or "") for item in X]
        if not texts:
            return np.zeros((0, len(self.queries) * 2), dtype=np.float32)

        snippets: list[str] = []
        hc = int(self.head_chars)
        tc = int(self.tail_chars)
        for raw in texts:
            cleaned = " ".join(raw.split())
            if not cleaned:
                cleaned = " "
            if tc > 0 and len(cleaned) > hc + tc + 50:
                snippets.append(cleaned[:hc].rstrip() + " ... " + cleaned[-tc:].lstrip())
            else:
                snippets.append(cleaned[: hc + tc])

        pairs = [(q, doc) for doc in snippets for q in self.queries]
        ce = get_cached_cross_encoder(self.model_name)
        raw = np.asarray(list(ce.rerank_pairs(pairs, batch_size=self.batch_size)), dtype=np.float32)
        logits = raw.reshape(len(texts), len(self.queries))
        sig = 1.0 / (1.0 + np.exp(-np.clip(logits, -10.0, 10.0)))
        ex = np.exp(logits - np.max(logits, axis=1, keepdims=True))
        sm = ex / np.maximum(1e-12, ex.sum(axis=1, keepdims=True))
        return np.hstack([sig, sm]).astype(np.float32, copy=False)

    def transform(self, X: Any) -> sparse.csr_matrix:
        return sparse.csr_matrix(self.encode_scores(X))
