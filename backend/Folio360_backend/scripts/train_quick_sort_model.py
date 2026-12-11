"""Offline CLI workflow for training, evaluating, and saving versioned Quick Sort local ML models."""

import argparse
import json
from pathlib import Path
import sys

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.services.quick_sort_classifier import (
    DEFAULT_ACTIVE_MODEL_DIR,
    save_model_artifact,
    train_quick_sort_classifier,
)
from app.services.quick_sort_dataset import (
    load_labeled_dataset,
    split_dataset_by_group,
)


def main() -> int:
    parser = argparse.ArgumentParser(description="Train versioned Folio360 Quick Sort local ML model.")
    parser.add_argument("--dataset", type=Path, default=None, help="Path to JSON/JSONL labeled dataset")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_ACTIVE_MODEL_DIR.parent, help="Artifact root directory")
    parser.add_argument("--model-version", type=str, default="local-tfidf-v1.0.0", help="Semantic model version")
    parser.add_argument("--seed", type=int, default=42, help="Reproducible random seed")
    parser.add_argument("--candidate", type=str, default=None, help="Optional candidate model name")
    parser.add_argument("--no-activate", action="store_true", help="Do not update the active/ artifact")
    args = parser.parse_args()

    dataset_version, samples = load_labeled_dataset(args.dataset)
    splits = split_dataset_by_group(samples, dataset_version=dataset_version, seed=args.seed)
    trained = train_quick_sort_classifier(
        splits,
        model_version=args.model_version,
        seed=args.seed,
        preferred_candidate=args.candidate,
    )
    saved_dir = save_model_artifact(
        trained,
        artifact_root=args.output_dir,
        activate=not args.no_activate,
    )
    saved_manifest = json.loads((saved_dir / "manifest.json").read_text(encoding="utf-8"))

    report = {
        "saved_dir": str(saved_dir),
        "activated": not args.no_activate,
        "manifest": saved_manifest,
        "coverage": {
            "total_samples": trained.coverage.total_samples,
            "split_counts": trained.coverage.split_counts,
            "per_class_train": trained.coverage.per_class_train,
            "missing_classes": trained.coverage.missing_classes,
            "unreliable_classes": trained.coverage.unreliable_classes,
            "is_production_sufficient": trained.coverage.is_production_sufficient,
            "reason": trained.coverage.reason,
        },
        "candidate_evaluations": trained.candidate_evaluations,
    }
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
