"""Dataset validation, normalization, leakage-safe splitting, and coverage reporting for Quick Sort."""

from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
import json
from pathlib import Path
import random
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.services.document_taxonomy import CANONICAL_DOCUMENT_TYPES

_CANONICAL_TYPE_SET: frozenset[str] = frozenset(CANONICAL_DOCUMENT_TYPES)
_DEFAULT_SEED_DATASET_PATH = (
    Path(__file__).resolve().parent.parent / "ml_data" / "quick_sort_seed_dataset.json"
)
_WHITESPACE_RUN_RE = re.compile(r"[ \t\f\v]+")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")


def normalize_document_text(text: str | None, *, max_chars: int = 12000) -> str:
    """
    Normalize extracted PDF/OCR text without discarding headings, course terms, or dates.

    Removes unsafe control characters and collapses excessive whitespace while capping total
    length to keep TF-IDF transformation bounded.
    """
    if not text or not isinstance(text, str):
        return ""
    cleaned_chars = [
        ch
        for ch in text.replace("\r\n", "\n").replace("\r", "\n")
        if ch in {"\n", "\t"} or (ord(ch) >= 0x20 and ord(ch) != 0x7F)
    ]
    cleaned = "".join(cleaned_chars)
    lines = [_WHITESPACE_RUN_RE.sub(" ", line).strip() for line in cleaned.split("\n")]
    normalized = "\n".join(line for line in lines if line)
    normalized = _MULTI_NEWLINE_RE.sub("\n\n", normalized).strip()
    if len(normalized) > max_chars:
        return normalized[:max_chars].rstrip()
    return normalized


def count_meaningful_tokens(text: str) -> int:
    """Count alphanumeric/word tokens in normalized text."""
    return len(re.findall(r"[A-Za-z0-9]{2,}", text))


class LabeledDocumentSample(BaseModel):
    """Single validated document classification example strictly keyed to the canonical taxonomy."""

    model_config = ConfigDict(extra="forbid")

    sample_id: str = Field(min_length=1, max_length=128)
    document_type: str
    text: str = Field(min_length=1)
    source_group_id: str = Field(min_length=1, max_length=128)
    digital_or_scanned: Literal["digital", "scanned", "image"] = "digital"
    file_format: Literal["pdf", "jpg", "png", "text"] = "pdf"
    page_count: int = Field(default=1, ge=1, le=500)
    language: str = Field(default="en", min_length=2, max_length=16)
    quality_level: Literal["high", "medium", "low"] = "high"
    ground_truth_source: str = Field(default="synthetic_seed_template", min_length=1, max_length=128)
    split: Literal["train", "validation", "test"] | None = None
    notes: str = Field(default="", max_length=500)

    @field_validator("document_type", mode="before")
    @classmethod
    def validate_canonical_document_type(cls, value: object) -> str:
        if not isinstance(value, str):
            raise ValueError("document_type must be a canonical string label")
        normalized = value.strip().lower().replace("-", "_").replace(" ", "_")
        if normalized not in _CANONICAL_TYPE_SET:
            raise ValueError(
                f"Unsupported Quick Sort training document_type: {normalized!r}. "
                "Labels must belong to CANONICAL_DOCUMENT_TYPES."
            )
        return normalized

    @field_validator("text", mode="before")
    @classmethod
    def normalize_and_require_text(cls, value: object) -> str:
        if not isinstance(value, str):
            raise ValueError("text must be a string")
        normalized = normalize_document_text(value)
        if not normalized:
            raise ValueError("sample text cannot be blank after normalization")
        return normalized


@dataclass(frozen=True, slots=True)
class DatasetSplits:
    """Leakage-free train, validation, and test sample partitions."""

    dataset_version: str
    train: list[LabeledDocumentSample]
    validation: list[LabeledDocumentSample]
    test: list[LabeledDocumentSample]


@dataclass(frozen=True, slots=True)
class DatasetCoverageSummary:
    """Honest per-class sample coverage and production-sufficiency diagnostic."""

    dataset_version: str
    total_samples: int
    split_counts: dict[str, int]
    per_class_total: dict[str, int]
    per_class_train: dict[str, int]
    missing_classes: list[str]
    unreliable_classes: list[str]
    insufficient_for_production_classes: list[str]
    is_production_sufficient: bool
    reason: str


def load_labeled_dataset(path: Path | str | None = None) -> tuple[str, list[LabeledDocumentSample]]:
    """
    Load and validate labeled training/evaluation samples from JSON or JSONL.

    Rejects empty datasets and any label outside CANONICAL_DOCUMENT_TYPES.
    """
    target = Path(path) if path is not None else _DEFAULT_SEED_DATASET_PATH
    if not target.exists():
        raise FileNotFoundError(f"Quick Sort dataset file does not exist: {target}")

    raw_text = target.read_text(encoding="utf-8").strip()
    if not raw_text:
        raise ValueError(f"Quick Sort dataset file is empty: {target}")

    dataset_version = "custom-v1"
    raw_items: list[dict] = []
    if target.suffix.lower() == ".jsonl":
        for line in raw_text.splitlines():
            stripped = line.strip()
            if stripped:
                raw_items.append(json.loads(stripped))
    else:
        payload = json.loads(raw_text)
        if isinstance(payload, dict):
            dataset_version = str(payload.get("dataset_version") or dataset_version)
            raw_items = list(payload.get("samples") or [])
        elif isinstance(payload, list):
            raw_items = payload
        else:
            raise ValueError("Dataset JSON must be an object with 'samples' or a list of samples")

    if not raw_items:
        raise ValueError("Quick Sort dataset contains zero samples")

    samples = [LabeledDocumentSample.model_validate(item) for item in raw_items]
    return dataset_version, samples


def split_dataset_by_group(
    samples: Sequence[LabeledDocumentSample],
    *,
    dataset_version: str = "quick-sort-v1",
    val_ratio: float = 0.2,
    test_ratio: float = 0.2,
    seed: int = 42,
) -> DatasetSplits:
    """
    Partition samples into train/validation/test while preventing source_group_id leakage.

    - Respects explicit sample.split values if provided, failing closed if any source_group_id
      spans multiple splits.
    - Assigns unassigned groups deterministically by group and class distribution.
    """
    if not samples:
        raise ValueError("Cannot split an empty sample collection")
    if val_ratio < 0 or test_ratio < 0 or (val_ratio + test_ratio) >= 1.0:
        raise ValueError("val_ratio + test_ratio must be in [0, 1)")

    group_splits: dict[str, set[str]] = defaultdict(set)
    for s in samples:
        if s.split is not None:
            group_splits[s.source_group_id].add(s.split)
    leaking_groups = sorted(g for g, sp in group_splits.items() if len(sp) > 1)
    if leaking_groups:
        raise ValueError(
            f"Data leakage detected: source_group_id crosses splits for {leaking_groups[:5]}"
        )

    train: list[LabeledDocumentSample] = []
    val: list[LabeledDocumentSample] = []
    test: list[LabeledDocumentSample] = []
    unassigned_by_group: dict[str, list[LabeledDocumentSample]] = defaultdict(list)

    for s in samples:
        if s.split == "train":
            train.append(s)
        elif s.split == "validation":
            val.append(s)
        elif s.split == "test":
            test.append(s)
        else:
            unassigned_by_group[s.source_group_id].append(s)

    if unassigned_by_group:
        # Group-stratify by primary document_type within each source_group_id
        rng = random.Random(seed)
        groups_by_type: dict[str, list[str]] = defaultdict(list)
        for gid, grp_samples in sorted(unassigned_by_group.items()):
            primary_type = grp_samples[0].document_type
            groups_by_type[primary_type].append(gid)

        for _doc_type, gids in sorted(groups_by_type.items()):
            shuffled = list(gids)
            rng.shuffle(shuffled)
            n = len(shuffled)
            if n == 1:
                train.extend(unassigned_by_group[shuffled[0]])
                continue
            n_test = max(1, round(n * test_ratio)) if test_ratio > 0 and n >= 3 else (1 if test_ratio > 0 and n >= 2 else 0)
            n_val = max(1, round(n * val_ratio)) if val_ratio > 0 and (n - n_test) >= 2 else 0
            # Always keep at least 1 group in train when assigning unassigned groups
            if n_test + n_val >= n:
                n_val = max(0, min(n_val, n - 1))
                n_test = max(0, min(n_test, n - 1 - n_val))
            test_gids = shuffled[:n_test]
            val_gids = shuffled[n_test : n_test + n_val]
            train_gids = shuffled[n_test + n_val :]
            for g in test_gids:
                test.extend(unassigned_by_group[g])
            for g in val_gids:
                val.extend(unassigned_by_group[g])
            for g in train_gids:
                train.extend(unassigned_by_group[g])

    # Final invariant check across splits
    train_groups = {s.source_group_id for s in train}
    val_groups = {s.source_group_id for s in val}
    test_groups = {s.source_group_id for s in test}
    if (train_groups & val_groups) or (train_groups & test_groups) or (val_groups & test_groups):
        raise ValueError("Data leakage invariant failed after grouping")

    return DatasetSplits(
        dataset_version=dataset_version,
        train=train,
        validation=val,
        test=test,
    )


def summarize_dataset_coverage(
    splits: DatasetSplits,
    *,
    min_reliable_train_samples: int = 3,
    min_production_samples_per_class: int = 50,
) -> DatasetCoverageSummary:
    """Compute per-class counts and determine honestly whether dataset meets production thresholds."""
    all_samples: Iterable[LabeledDocumentSample] = [
        *splits.train,
        *splits.validation,
        *splits.test,
    ]
    total_counter = Counter(s.document_type for s in all_samples)
    train_counter = Counter(s.document_type for s in splits.train)

    per_class_total = {doc_type: int(total_counter.get(doc_type, 0)) for doc_type in CANONICAL_DOCUMENT_TYPES}
    per_class_train = {doc_type: int(train_counter.get(doc_type, 0)) for doc_type in CANONICAL_DOCUMENT_TYPES}

    missing_classes = [doc_type for doc_type, count in per_class_total.items() if count == 0]
    unreliable_classes = [
        doc_type for doc_type, count in per_class_train.items() if 0 <= count < min_reliable_train_samples
    ]
    insufficient_prod = [
        doc_type
        for doc_type, count in per_class_total.items()
        if count < min_production_samples_per_class
    ]

    synthetic_sources = {
        s.ground_truth_source for s in [*splits.train, *splits.validation, *splits.test]
    }
    synthetic_only = all("synthetic" in src.lower() for src in synthetic_sources) if synthetic_sources else True
    is_prod_sufficient = (
        not missing_classes
        and not insufficient_prod
        and not synthetic_only
        and len(splits.validation) >= 50
        and len(splits.test) >= 50
    )

    reasons: list[str] = []
    if synthetic_only:
        reasons.append("corpus consists solely of synthetic fixtures (no representative real-world documents)")
    if missing_classes:
        reasons.append(f"{len(missing_classes)}/26 canonical classes have 0 samples")
    if insufficient_prod:
        reasons.append(
            f"{len(insufficient_prod)}/26 canonical classes have fewer than "
            f"{min_production_samples_per_class} labeled samples"
        )
    reason_text = "; ".join(reasons) if reasons else "Meets minimum class count and non-synthetic requirements."

    return DatasetCoverageSummary(
        dataset_version=splits.dataset_version,
        total_samples=sum(per_class_total.values()),
        split_counts={
            "train": len(splits.train),
            "validation": len(splits.validation),
            "test": len(splits.test),
        },
        per_class_total=per_class_total,
        per_class_train=per_class_train,
        missing_classes=missing_classes,
        unreliable_classes=unreliable_classes,
        insufficient_for_production_classes=insufficient_prod,
        is_production_sufficient=is_prod_sufficient,
        reason=reason_text,
    )
