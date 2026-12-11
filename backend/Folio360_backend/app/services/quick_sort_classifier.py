"""Local TF-IDF + scikit-learn document classifier, confidence calibration/gating, and safe artifact loader."""

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import inspect
import json
import logging
from pathlib import Path
import shutil
import threading
import time
from typing import Any, Literal

import joblib
import numpy as np
from pydantic import BaseModel, ConfigDict, Field
from sklearn.calibration import CalibratedClassifierCV
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score, log_loss
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.svm import LinearSVC

from app.core.config import Settings
from app.services.document_taxonomy import ALL_PERSISTABLE_AI_SORT_DOCUMENT_TYPES
from app.services.quick_sort_embeddings import (
    DEFAULT_CROSS_ENCODER_MODEL,
    DEFAULT_EMBEDDING_MODEL,
    FastEmbedCrossEncoderTransformer,
    FastEmbedSemanticTransformer,
)
from app.services.quick_sort_dataset import (
    DatasetCoverageSummary,
    DatasetSplits,
    LabeledDocumentSample,
    count_meaningful_tokens,
    normalize_document_text,
    summarize_dataset_coverage,
)

logger = logging.getLogger("folio360.quick_sort.classifier")

APP_CLASSIFIER_CONTRACT_VERSION = "1.0.0"
DEFAULT_ACTIVE_MODEL_DIR = (
    Path(__file__).resolve().parent.parent / "ml_artifacts" / "quick_sort" / "active"
)
MIN_PREDICT_TEXT_CHARS = 80
MIN_PREDICT_TOKENS = 12
MIN_NONZERO_TFIDF_FEATURES = 5


class LocalClassifierUnavailableError(RuntimeError):
    """Raised when local ML model artifacts are missing, corrupted, or incompatible."""


class QuickSortModelManifest(BaseModel):
    """Versioned metadata for a serialized local Quick Sort classifier artifact."""

    model_config = ConfigDict(extra="forbid")

    model_version: str = Field(min_length=1, max_length=64)
    dataset_version: str = Field(min_length=1, max_length=64)
    supported_document_types: list[str]
    training_sample_count: int = Field(ge=1)
    class_train_counts: dict[str, int]
    missing_classes: list[str] = Field(default_factory=list)
    trained_at: datetime
    feature_config: dict[str, Any]
    classifier_config: dict[str, Any]
    validation_metrics: dict[str, Any]
    test_metrics: dict[str, Any]
    recommended_thresholds: dict[str, float | int]
    min_app_version: str = APP_CLASSIFIER_CONTRACT_VERSION
    artifact_sha256: str = Field(min_length=64, max_length=64)
    is_production_sufficient: bool = False
    dataset_sufficiency_note: str = ""


ConfidenceBand = Literal["high", "medium", "low", "insufficient"]


@dataclass(frozen=True, slots=True)
class LocalPrediction:
    """Structured prediction and confidence assessment from the local ML model."""

    document_type: str
    probability: float
    second_best_type: str | None
    second_probability: float
    margin: float
    confidence_band: ConfidenceBand
    nonzero_features: int
    token_count: int
    char_count: int
    class_train_count: int
    reason: str
    inference_ms: float


@dataclass(frozen=True, slots=True)
class TrainedModelResult:
    """Output bundle from training and evaluating candidate classifiers."""

    pipeline: Pipeline
    manifest: QuickSortModelManifest
    coverage: DatasetCoverageSummary
    candidate_evaluations: dict[str, dict[str, Any]]


def _compare_semver(left: str, right: str) -> int:
    def _parts(v: str) -> tuple[int, ...]:
        return tuple(int(p) for p in v.split(".") if p.isdigit())

    lp, rp = _parts(left), _parts(right)
    return (lp > rp) - (lp < rp)


def build_feature_union(*, max_features_per_branch: int = 12000) -> FeatureUnion:
    """Create combined word (1-2 grams) and subword char_wb (3-5 grams) TF-IDF transformer."""
    return FeatureUnion(
        transformer_list=[
            (
                "word",
                TfidfVectorizer(
                    analyzer="word",
                    ngram_range=(1, 2),
                    sublinear_tf=True,
                    strip_accents="unicode",
                    lowercase=True,
                    min_df=1,
                    max_features=max_features_per_branch,
                ),
            ),
            (
                "char",
                TfidfVectorizer(
                    analyzer="char_wb",
                    ngram_range=(3, 5),
                    sublinear_tf=True,
                    strip_accents="unicode",
                    lowercase=True,
                    min_df=1,
                    max_features=max_features_per_branch,
                ),
            ),
        ]
    )


def build_hybrid_semantic_feature_union(
    *,
    embedding_model_name: str = DEFAULT_EMBEDDING_MODEL,
    semantic_weight: float = 2.5,
    word_weight: float = 1.0,
    char_weight: float = 0.7,
    min_df: int = 2,
    max_features_per_branch: int = 15000,
    head_chars: int = 1200,
    tail_chars: int = 1200,
) -> FeatureUnion:
    """Create hybrid FeatureUnion combining pretrained ONNX semantic embeddings with word/char TF-IDF."""
    return FeatureUnion(
        transformer_list=[
            (
                "semantic",
                FastEmbedSemanticTransformer(
                    model_name=embedding_model_name,
                    head_chars=head_chars,
                    tail_chars=tail_chars,
                ),
            ),
            (
                "word",
                TfidfVectorizer(
                    analyzer="word",
                    ngram_range=(1, 2),
                    sublinear_tf=True,
                    strip_accents="unicode",
                    lowercase=True,
                    min_df=min_df,
                    max_features=max_features_per_branch,
                ),
            ),
            (
                "char",
                TfidfVectorizer(
                    analyzer="char_wb",
                    ngram_range=(3, 5),
                    sublinear_tf=True,
                    strip_accents="unicode",
                    lowercase=True,
                    min_df=min_df,
                    max_features=max_features_per_branch,
                ),
            ),
        ],
        transformer_weights={
            "semantic": float(semantic_weight),
            "word": float(word_weight),
            "char": float(char_weight),
        },
    )


def build_semantic_cross_encoder_union(
    *,
    embedding_model_name: str = DEFAULT_EMBEDDING_MODEL,
    cross_encoder_model_name: str = DEFAULT_CROSS_ENCODER_MODEL,
    semantic_weight: float = 1.0,
    cross_encoder_weight: float = 2.0,
    lexical_weight: float = 0.0,
    min_df: int = 2,
    max_features_per_branch: int = 10000,
    head_chars: int = 950,
    tail_chars: int = 450,
) -> FeatureUnion:
    """Create fast ONNX Bi-Encoder + Cross-Encoder FeatureUnion (with word TF-IDF preserved for lexical OOD counting)."""
    return FeatureUnion(
        transformer_list=[
            (
                "semantic",
                FastEmbedSemanticTransformer(
                    model_name=embedding_model_name,
                    head_chars=head_chars,
                    tail_chars=tail_chars,
                ),
            ),
            (
                "cross_encoder",
                FastEmbedCrossEncoderTransformer(
                    model_name=cross_encoder_model_name,
                ),
            ),
            (
                "word",
                TfidfVectorizer(
                    analyzer="word",
                    ngram_range=(1, 2),
                    sublinear_tf=True,
                    strip_accents="unicode",
                    lowercase=True,
                    min_df=min_df,
                    max_features=max_features_per_branch,
                ),
            ),
        ],
        transformer_weights={
            "semantic": float(semantic_weight),
            "cross_encoder": float(cross_encoder_weight),
            "word": float(lexical_weight),
        },
    )


def _evaluate_predictions(
    y_true: list[str],
    y_pred: list[str],
    proba: np.ndarray,
    classes: list[str],
) -> dict[str, Any]:
    if not y_true:
        return {"sample_count": 0, "accuracy": None, "macro_f1": None, "log_loss": None}
    acc = float(accuracy_score(y_true, y_pred))
    macro = float(f1_score(y_true, y_pred, average="macro", zero_division=0))
    ll: float | None = None
    try:
        # Restrict log_loss to labels present in classifier.classes_
        ll = float(log_loss(y_true, proba, labels=classes))
    except Exception:
        ll = None
    top_probs = proba.max(axis=1)
    sorted_probs = np.sort(proba, axis=1)
    margins = sorted_probs[:, -1] - sorted_probs[:, -2] if proba.shape[1] >= 2 else top_probs
    return {
        "sample_count": len(y_true),
        "accuracy": round(acc, 4),
        "macro_f1": round(macro, 4),
        "log_loss": round(ll, 4) if ll is not None else None,
        "mean_top_probability": round(float(np.mean(top_probs)), 4),
        "mean_margin": round(float(np.mean(margins)), 4),
    }


def _make_logreg(*, C_val: float = 2.5, seed: int = 42) -> LogisticRegression:
    params = inspect.signature(LogisticRegression).parameters
    reg_kwargs: dict[str, Any] = (
        {"alpha": round(1.0 / C_val, 6)} if "alpha" in params else {"C": C_val}
    )
    return LogisticRegression(
        **reg_kwargs,
        class_weight="balanced",
        max_iter=1000,
        random_state=seed,
    )


def _select_candidate_estimators(
    *,
    min_class_count: int,
    seed: int,
) -> list[tuple[str, Any, dict[str, Any]]]:
    candidates: list[tuple[str, Any, dict[str, Any]]] = [
        (
            "tfidf_logreg",
            _make_logreg(C_val=2.5, seed=seed),
            {"type": "LogisticRegression", "alpha": 0.4, "class_weight": "balanced", "calibrated": False},
        )
    ]
    if min_class_count >= 2:
        cv_folds = min(3, min_class_count)
        candidates.append(
            (
                "tfidf_calibrated_logreg",
                CalibratedClassifierCV(
                    estimator=_make_logreg(C_val=2.5, seed=seed),
                    method="sigmoid",
                    cv=cv_folds,
                ),
                {
                    "type": "CalibratedClassifierCV(LogisticRegression)",
                    "method": "sigmoid",
                    "cv": cv_folds,
                    "calibrated": True,
                },
            )
        )
        candidates.append(
            (
                "tfidf_calibrated_linear_svc",
                CalibratedClassifierCV(
                    estimator=LinearSVC(
                        C=1.0,
                        class_weight="balanced",
                        random_state=seed,
                    ),
                    method="sigmoid",
                    cv=cv_folds,
                ),
                {
                    "type": "CalibratedClassifierCV(LinearSVC)",
                    "method": "sigmoid",
                    "cv": cv_folds,
                    "C": 1.0,
                    "calibrated": True,
                },
            )
        )
    return candidates


def train_quick_sort_classifier(
    splits: DatasetSplits,
    *,
    model_version: str,
    seed: int = 42,
    preferred_candidate: str | None = None,
) -> TrainedModelResult:
    """
    Train TF-IDF + lightweight linear classifier candidates, evaluate on validation & held-out
    test splits, and produce versioned manifest metadata without leaking test data into selection.
    """
    if len(splits.train) < 2:
        raise ValueError("Training split must contain at least 2 samples across >= 2 classes")

    train_texts = [s.text for s in splits.train]
    train_labels = [s.document_type for s in splits.train]
    unique_classes = sorted(set(train_labels))
    if len(unique_classes) < 2:
        raise ValueError("Training split must contain at least 2 distinct document_type classes")

    coverage = summarize_dataset_coverage(splits)
    nonzero_counts = [c for c in coverage.per_class_train.values() if c > 0]
    min_class_count = min(nonzero_counts) if nonzero_counts else 0

    val_texts = [s.text for s in splits.validation]
    val_labels = [s.document_type for s in splits.validation]
    test_texts = [s.text for s in splits.test]
    test_labels = [s.document_type for s in splits.test]

    candidates = _select_candidate_estimators(min_class_count=min_class_count, seed=seed)
    evaluated: dict[str, dict[str, Any]] = {}
    built_pipelines: dict[str, tuple[Pipeline, dict[str, Any]]] = {}

    for name, estimator, cfg in candidates:
        pipe = Pipeline(
            steps=[
                ("features", build_feature_union()),
                ("clf", estimator),
            ]
        )
        pipe.fit(train_texts, train_labels)
        classes_list = [str(c) for c in pipe.classes_]
        if val_texts:
            v_pred = [str(p) for p in pipe.predict(val_texts)]
            v_prob = pipe.predict_proba(val_texts)
            val_metrics = _evaluate_predictions(val_labels, v_pred, v_prob, classes_list)
        else:
            t_pred = [str(p) for p in pipe.predict(train_texts)]
            t_prob = pipe.predict_proba(train_texts)
            val_metrics = _evaluate_predictions(train_labels, t_pred, t_prob, classes_list)
        evaluated[name] = {
            "classifier_config": cfg,
            "validation": val_metrics,
        }
        built_pipelines[name] = (pipe, cfg)

    if preferred_candidate and preferred_candidate in built_pipelines:
        selected_name = preferred_candidate
    else:
        # Rank strictly on validation split only (higher macro_f1, higher accuracy, lower log_loss)
        def _rank_key(item_name: str) -> tuple[float, float, float]:
            m = evaluated[item_name]["validation"]
            f1_v = float(m.get("macro_f1") or 0.0)
            acc_v = float(m.get("accuracy") or 0.0)
            ll_v = float(m.get("log_loss") if m.get("log_loss") is not None else 999.0)
            return (f1_v, acc_v, -ll_v)

        selected_name = max(built_pipelines.keys(), key=_rank_key)

    best_pipe, best_cfg = built_pipelines[selected_name]
    best_classes = [str(c) for c in best_pipe.classes_]
    best_val_metrics = evaluated[selected_name]["validation"]

    # Evaluate ONLY the selected model on held-out test split (never used for selection)
    if test_texts:
        test_pred = [str(p) for p in best_pipe.predict(test_texts)]
        test_prob = best_pipe.predict_proba(test_texts)
        test_metrics = _evaluate_predictions(test_labels, test_pred, test_prob, best_classes)
    else:
        test_metrics = {"sample_count": 0, "accuracy": None, "macro_f1": None, "log_loss": None}

    # Select conservative default thresholds anchored on validation probability distribution
    mean_top = float(best_val_metrics.get("mean_top_probability") or 0.72)
    mean_margin = float(best_val_metrics.get("mean_margin") or 0.15)
    high_thresh = round(max(0.55, min(0.85, mean_top * 0.85)), 3)
    med_thresh = round(max(0.35, min(high_thresh - 0.12, high_thresh * 0.75)), 3)
    min_margin = round(max(0.08, min(0.25, mean_margin * 0.65)), 3)

    manifest = QuickSortModelManifest(
        model_version=model_version,
        dataset_version=splits.dataset_version,
        supported_document_types=best_classes,
        training_sample_count=len(splits.train),
        class_train_counts={
            k: v for k, v in coverage.per_class_train.items() if v > 0
        },
        missing_classes=coverage.missing_classes,
        trained_at=datetime.now(timezone.utc),
        feature_config={
            "word_ngram_range": [1, 2],
            "char_ngram_range": [3, 5],
            "char_analyzer": "char_wb",
            "sublinear_tf": True,
            "max_features_per_branch": 12000,
        },
        classifier_config={"selected_candidate": selected_name, **best_cfg},
        validation_metrics=best_val_metrics,
        test_metrics=test_metrics,
        recommended_thresholds={
            "high_confidence": high_thresh,
            "medium_confidence": med_thresh,
            "min_margin": min_margin,
            "min_class_support": 3,
        },
        min_app_version=APP_CLASSIFIER_CONTRACT_VERSION,
        artifact_sha256="0" * 64,  # Filled when saved atomically to disk
        is_production_sufficient=coverage.is_production_sufficient,
        dataset_sufficiency_note=coverage.reason,
    )
    return TrainedModelResult(
        pipeline=best_pipe,
        manifest=manifest,
        coverage=coverage,
        candidate_evaluations=evaluated,
    )


def save_model_artifact(
    trained: TrainedModelResult,
    *,
    artifact_root: Path,
    activate: bool = True,
) -> Path:
    """
    Save model.joblib + manifest.json into a versioned staging directory, compute artifact SHA256,
    verify reloadability, and only then promote to `<artifact_root>/active` safely.
    """
    artifact_root = artifact_root.resolve()
    version_dir = artifact_root / trained.manifest.model_version
    staging_dir = artifact_root / f".tmp_{trained.manifest.model_version}_{int(time.time() * 1000)}"
    staging_dir.mkdir(parents=True, exist_ok=True)
    try:
        model_path = staging_dir / "model.joblib"
        joblib.dump(trained.pipeline, model_path, compress=3)
        artifact_sha = hashlib.sha256(model_path.read_bytes()).hexdigest()

        final_manifest = trained.manifest.model_copy(update={"artifact_sha256": artifact_sha})
        manifest_path = staging_dir / "manifest.json"
        manifest_path.write_text(final_manifest.model_dump_json(indent=2), encoding="utf-8")

        # Self-verify reload before touching active/versioned dir
        LocalQuickSortClassifier.load_from_dir(staging_dir)

        if version_dir.exists():
            shutil.rmtree(version_dir)
        staging_dir.rename(version_dir)

        if activate:
            active_dir = artifact_root / "active"
            tmp_active = artifact_root / f".tmp_active_{int(time.time() * 1000)}"
            shutil.copytree(version_dir, tmp_active)
            old_active = artifact_root / f".old_active_{int(time.time() * 1000)}"
            if active_dir.exists():
                active_dir.rename(old_active)
            try:
                tmp_active.rename(active_dir)
            except Exception:
                if old_active.exists() and not active_dir.exists():
                    old_active.rename(active_dir)
                raise
            finally:
                if old_active.exists():
                    shutil.rmtree(old_active, ignore_errors=True)
        return version_dir
    finally:
        if staging_dir.exists():
            shutil.rmtree(staging_dir, ignore_errors=True)


class LocalQuickSortClassifier:
    """Thread-safe wrapper around the loaded sklearn Pipeline and confidence evaluation policy."""

    def __init__(self, *, pipeline: Pipeline, manifest: QuickSortModelManifest) -> None:
        self.pipeline = pipeline
        self.manifest = manifest
        self.classes: list[str] = [str(c) for c in pipeline.classes_]
        self._features = pipeline.named_steps["features"]
        self._lexical_transformers: list[Any] = []
        self._semantic_transformer: FastEmbedSemanticTransformer | None = None
        self._cross_encoder_transformer: FastEmbedCrossEncoderTransformer | None = None
        if isinstance(self._features, FeatureUnion):
            for name, tf in self._features.transformer_list:
                if name == "semantic" or isinstance(tf, FastEmbedSemanticTransformer):
                    self._semantic_transformer = tf
                elif name == "cross_encoder" or isinstance(tf, FastEmbedCrossEncoderTransformer):
                    self._cross_encoder_transformer = tf
                elif isinstance(tf, TfidfVectorizer):
                    self._lexical_transformers.append(tf)

    @classmethod
    def load_from_dir(cls, model_dir: Path | str) -> "LocalQuickSortClassifier":
        """Load and integrity-verify a versioned Quick Sort artifact directory."""
        root = Path(model_dir).resolve()
        manifest_path = root / "manifest.json"
        model_path = root / "model.joblib"
        if not manifest_path.is_file() or not model_path.is_file():
            raise LocalClassifierUnavailableError(
                f"Quick Sort model artifact missing manifest or model in {root}"
            )
        try:
            manifest = QuickSortModelManifest.model_validate_json(
                manifest_path.read_text(encoding="utf-8")
            )
        except Exception as exc:
            raise LocalClassifierUnavailableError(
                f"Invalid Quick Sort manifest: {type(exc).__name__}"
            ) from None

        if _compare_semver(APP_CLASSIFIER_CONTRACT_VERSION, manifest.min_app_version) < 0:
            raise LocalClassifierUnavailableError(
                f"Model requires app version >= {manifest.min_app_version}"
            )

        valid_persistable = set(ALL_PERSISTABLE_AI_SORT_DOCUMENT_TYPES)
        unsupported = [t for t in manifest.supported_document_types if t not in valid_persistable]
        if unsupported:
            raise LocalClassifierUnavailableError(
                f"Manifest references unsupported document types: {unsupported}"
            )

        actual_sha = hashlib.sha256(model_path.read_bytes()).hexdigest()
        if actual_sha != manifest.artifact_sha256:
            raise LocalClassifierUnavailableError(
                "Quick Sort model artifact checksum mismatch"
            )

        try:
            pipeline = joblib.load(model_path)
        except Exception as exc:
            raise LocalClassifierUnavailableError(
                f"Failed to deserialize Quick Sort model: {type(exc).__name__}"
            ) from None

        if not hasattr(pipeline, "predict_proba") or not hasattr(pipeline, "classes_"):
            raise LocalClassifierUnavailableError("Loaded Quick Sort model lacks predict_proba")
        return cls(pipeline=pipeline, manifest=manifest)

    def predict(
        self,
        text: str | None,
        *,
        settings: Settings | None = None,
        ocr_status: str = "not_needed",
        min_text_chars: int = MIN_PREDICT_TEXT_CHARS,
        min_tokens: int = MIN_PREDICT_TOKENS,
    ) -> LocalPrediction:
        """Predict canonical document_type and evaluate calibrated confidence band."""
        t0 = time.perf_counter()
        normalized = normalize_document_text(text)
        char_count = len(normalized)
        token_count = count_meaningful_tokens(normalized)

        # Insufficient text / OCR failure gate -> never hallucinate a confident label
        if char_count < min_text_chars or token_count < min_tokens:
            elapsed = (time.perf_counter() - t0) * 1000.0
            reason = (
                f"ocr_{ocr_status}"
                if ocr_status in {"missing", "failed"}
                else "insufficient_extracted_text"
            )
            return LocalPrediction(
                document_type="other_document",
                probability=0.0,
                second_best_type=None,
                second_probability=0.0,
                margin=0.0,
                confidence_band="insufficient",
                nonzero_features=0,
                token_count=token_count,
                char_count=char_count,
                class_train_count=0,
                reason=reason,
                inference_ms=elapsed,
            )

        if self._lexical_transformers:
            nonzero_features = sum(
                int(tf.transform([normalized]).nnz) for tf in self._lexical_transformers
            )
        else:
            matrix = self._features.transform([normalized])
            nonzero_features = int(matrix.nnz) if hasattr(matrix, "nnz") else int(np.count_nonzero(matrix))

        probs = self.pipeline.predict_proba([normalized])[0]
        order = np.argsort(probs)[::-1]
        top_idx = int(order[0])
        top_type = self.classes[top_idx]
        top_prob = float(probs[top_idx])
        second_type = self.classes[int(order[1])] if len(order) > 1 else None
        second_prob = float(probs[int(order[1])]) if len(order) > 1 else 0.0
        margin = max(0.0, top_prob - second_prob)

        class_support = int(self.manifest.class_train_counts.get(top_type, 0))
        rec = self.manifest.recommended_thresholds
        default_high = float(rec.get("high_confidence", 0.72))
        default_med = float(rec.get("medium_confidence", 0.52))
        default_margin = float(rec.get("min_margin", 0.15))
        default_support = int(rec.get("min_class_support", 3))
        ood_min_cosine = rec.get("ood_min_semantic_cosine")

        cfg_high = getattr(settings, "AI_SORT_CONFIDENCE_HIGH_THRESHOLD", None) if settings else None
        cfg_med = getattr(settings, "AI_SORT_CONFIDENCE_MEDIUM_THRESHOLD", None) if settings else None
        cfg_margin = getattr(settings, "AI_SORT_CONFIDENCE_MIN_MARGIN", None) if settings else None
        cfg_support = getattr(settings, "AI_SORT_MIN_CLASS_SUPPORT", None) if settings else None
        high_thresh = float(cfg_high) if cfg_high is not None else default_high
        med_thresh = float(cfg_med) if cfg_med is not None else default_med
        min_margin = float(cfg_margin) if cfg_margin is not None else default_margin
        min_support = int(cfg_support) if cfg_support is not None else default_support

        semantic_max_cos: float | None = None
        if ood_min_cosine is not None and self._semantic_transformer is not None:
            semantic_max_cos = float(
                self._semantic_transformer.max_centroid_cosine([normalized])[0]
            )

        band: ConfidenceBand
        reason = "calibrated_local_prediction"
        if nonzero_features < MIN_NONZERO_TFIDF_FEATURES:
            band = "low"
            reason = "out_of_distribution_low_vocabulary_match"
        elif (
            semantic_max_cos is not None
            and ood_min_cosine is not None
            and semantic_max_cos < float(ood_min_cosine)
        ):
            band = "low"
            reason = "out_of_distribution_low_semantic_similarity"
        elif class_support < min_support:
            band = "low"
            reason = "insufficient_training_support_for_predicted_class"
        elif top_prob >= high_thresh and margin >= min_margin:
            band = "high"
            reason = "high_confidence_local_match"
        elif top_prob >= med_thresh and margin >= (min_margin * 0.5):
            band = "medium"
            reason = "medium_confidence_or_borderline_margin"
        else:
            band = "low"
            reason = "low_confidence_or_ambiguous_margin"

        elapsed = (time.perf_counter() - t0) * 1000.0
        return LocalPrediction(
            document_type=top_type,
            probability=round(top_prob, 4),
            second_best_type=second_type,
            second_probability=round(second_prob, 4),
            margin=round(margin, 4),
            confidence_band=band,
            nonzero_features=nonzero_features,
            token_count=token_count,
            char_count=char_count,
            class_train_count=class_support,
            reason=reason,
            inference_ms=elapsed,
        )


_CLASSIFIER_LOCK = threading.Lock()
_CACHED_CLASSIFIER_KEY: tuple[str, str] | None = None
_CACHED_CLASSIFIER: LocalQuickSortClassifier | None = None


def resolve_model_dir(settings: Settings | None = None) -> Path:
    configured = getattr(settings, "AI_SORT_MODEL_DIR", None) if settings is not None else None
    if configured:
        return Path(configured).resolve()
    return DEFAULT_ACTIVE_MODEL_DIR.resolve()


def get_local_quick_sort_classifier(settings: Settings | None = None) -> LocalQuickSortClassifier:
    """
    Load the local Quick Sort classifier once per process and cache by (model_dir, artifact_sha256).

    Thread-safe for worker reuse without reloading on every document.
    """
    global _CACHED_CLASSIFIER_KEY, _CACHED_CLASSIFIER
    model_dir = resolve_model_dir(settings)
    manifest_path = model_dir / "manifest.json"
    if not manifest_path.is_file():
        raise LocalClassifierUnavailableError(
            f"Quick Sort model manifest not found at {manifest_path}"
        )
    try:
        manifest_sha = hashlib.sha256(manifest_path.read_bytes()).hexdigest()
    except OSError as exc:
        raise LocalClassifierUnavailableError(
            f"Unable to read Quick Sort manifest: {type(exc).__name__}"
        ) from None

    cache_key = (str(model_dir), manifest_sha)
    with _CLASSIFIER_LOCK:
        if _CACHED_CLASSIFIER is not None and _CACHED_CLASSIFIER_KEY == cache_key:
            return _CACHED_CLASSIFIER
        loaded = LocalQuickSortClassifier.load_from_dir(model_dir)
        _CACHED_CLASSIFIER = loaded
        _CACHED_CLASSIFIER_KEY = cache_key
        logger.info(
            "Loaded local Quick Sort classifier version=%s dataset=%s classes=%d prod_sufficient=%s",
            loaded.manifest.model_version,
            loaded.manifest.dataset_version,
            len(loaded.classes),
            loaded.manifest.is_production_sufficient,
        )
        return loaded


def clear_local_classifier_cache() -> None:
    """Reset process-cached local classifier instance (for tests or controlled model reload)."""
    global _CACHED_CLASSIFIER_KEY, _CACHED_CLASSIFIER
    with _CLASSIFIER_LOCK:
        _CACHED_CLASSIFIER_KEY = None
        _CACHED_CLASSIFIER = None
