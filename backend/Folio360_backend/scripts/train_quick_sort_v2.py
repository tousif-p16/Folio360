"""Train, calibrate, benchmark, and promote Folio360 Quick Sort v2 (Bi-Encoder + ONNX Cross-Encoder)."""

from __future__ import annotations

import json
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score, log_loss
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.document_taxonomy import CANONICAL_DOCUMENT_TYPES, resolve_classification_routing
from app.services.quick_sort_classifier import (
    APP_CLASSIFIER_CONTRACT_VERSION,
    DEFAULT_ACTIVE_MODEL_DIR,
    LocalQuickSortClassifier,
    QuickSortModelManifest,
    TrainedModelResult,
    build_semantic_cross_encoder_union,
    save_model_artifact,
)
from app.services.quick_sort_dataset import DatasetCoverageSummary

CORPUS_PATH = REPO_ROOT / "datasets" / "quick_sort_v4_training" / "v4_training_corpus.jsonl"
V4_EVAL_PATH = REPO_ROOT / "datasets" / "quick_sort_v4_realworld_eval" / "eval_manifest.jsonl"
P43_INVENTORY = REPO_ROOT / "datasets" / "quick_sort_phase4_3_realworld" / "adjudicated_inventory.jsonl"
P43_EXTRACTED = REPO_ROOT / "datasets" / "quick_sort_phase4_3_realworld" / "extracted_records.jsonl"
ARTIFACT_ROOT = BACKEND_DIR / "app" / "ml_artifacts" / "quick_sort"
BENCHMARK_OUT = ARTIFACT_ROOT / "v4_training_benchmark.json"
CACHE_DIR = Path(
    r"C:\Users\Nehal Jois\.gemini\antigravity\brain\b4b39dfa-60e0-44ec-baca-647b6c26c28f\scratch\vec_cache"
)

DESTINATIONS = ("education", "certificates", "experience", "document_vault")


def _ce_features_from_logits(logits: np.ndarray) -> np.ndarray:
    sig = 1.0 / (1.0 + np.exp(-np.clip(logits, -10.0, 10.0)))
    ex = np.exp(logits - np.max(logits, axis=1, keepdims=True))
    sm = ex / np.maximum(1e-12, ex.sum(axis=1, keepdims=True))
    return np.hstack([sig, sm]).astype(np.float32, copy=False)


def _evaluate_predictions_dict(
    y_true: list[str],
    y_pred: list[str],
    probs: np.ndarray | None,
    classes: list[str],
) -> dict[str, Any]:
    acc = float(accuracy_score(y_true, y_pred))
    macro_f1 = float(f1_score(y_true, y_pred, average="macro", zero_division=0))
    dest_true = [resolve_classification_routing(y).suggested_destination for y in y_true]
    dest_pred = [resolve_classification_routing(y).suggested_destination for y in y_pred]
    dest_acc = float(accuracy_score(dest_true, dest_pred))
    ll = None
    mean_top = None
    mean_margin = None
    if probs is not None and len(probs) > 0:
        try:
            ll = float(log_loss(y_true, probs, labels=classes))
        except Exception:
            ll = None
        sorted_p = np.sort(probs, axis=1)[:, ::-1]
        mean_top = float(np.mean(sorted_p[:, 0]))
        if sorted_p.shape[1] > 1:
            mean_margin = float(np.mean(sorted_p[:, 0] - sorted_p[:, 1]))
    return {
        "sample_count": len(y_true),
        "accuracy": round(acc, 4),
        "destination_accuracy": round(dest_acc, 4),
        "macro_f1": round(macro_f1, 4),
        "log_loss": round(ll, 4) if ll is not None else None,
        "mean_top_probability": round(mean_top, 4) if mean_top is not None else None,
        "mean_margin": round(float(mean_margin), 4) if mean_margin is not None else None,
    }


def _evaluate_classifier_on_records(
    clf: LocalQuickSortClassifier,
    rows: list[dict[str, Any]],
    *,
    text_key: str = "text",
    label_key: str = "document_type",
) -> dict[str, Any]:
    t0 = time.perf_counter()
    dest_correct = 0
    class_correct = 0
    per_dest: dict[str, dict[str, int]] = {
        d: {"total": 0, "dest_correct": 0, "high": 0, "med": 0, "low": 0} for d in DESTINATIONS
    }
    by_source: dict[str, dict[str, int]] = {}
    errors: list[dict[str, Any]] = []
    ood_rows = []
    id_rows = []

    for r in rows:
        text = str(r.get(text_key) or "")
        true_type = str(r.get(label_key) or r.get("document_type") or "other_document")
        true_dest = str(
            r.get("expected_destination") or resolve_classification_routing(true_type).suggested_destination
        )
        is_ood = bool(r.get("is_ood", False))
        pred = clf.predict(text, ocr_status=str(r.get("ocr_status") or "not_needed"))
        pred_dest = resolve_classification_routing(pred.document_type).suggested_destination
        rec_out = {
            "sample_id": r.get("sample_id"),
            "true_type": true_type,
            "true_dest": true_dest,
            "pred_type": pred.document_type,
            "pred_dest": pred_dest,
            "prob": pred.probability,
            "margin": pred.margin,
            "band": pred.confidence_band,
            "reason": pred.reason,
            "text_source": r.get("text_source", r.get("digital_or_scanned", "unknown")),
            "ms": round(pred.inference_ms, 2),
        }

        if is_ood:
            ood_rows.append(rec_out)
            continue

        id_rows.append(rec_out)
        ok_dest = pred_dest == true_dest
        ok_cls = pred.document_type == true_type
        if ok_dest:
            dest_correct += 1
        else:
            errors.append(rec_out)
        if ok_cls:
            class_correct += 1

        bucket = per_dest.setdefault(
            true_dest, {"total": 0, "dest_correct": 0, "high": 0, "med": 0, "low": 0}
        )
        bucket["total"] += 1
        if ok_dest:
            bucket["dest_correct"] += 1
        if pred.confidence_band == "high":
            bucket["high"] += 1
        elif pred.confidence_band == "medium":
            bucket["med"] += 1
        else:
            bucket["low"] += 1

        tsrc = str(rec_out["text_source"])
        sb = by_source.setdefault(tsrc, {"total": 0, "dest_correct": 0})
        sb["total"] += 1
        if ok_dest:
            sb["dest_correct"] += 1

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    n_id = len(id_rows)
    ood_safe = sum(
        1
        for o in ood_rows
        if o["pred_dest"] == "document_vault" or o["band"] in {"low", "insufficient"}
    )
    ood_false_high_portfolio = sum(
        1
        for o in ood_rows
        if o["band"] == "high" and o["pred_dest"] != "document_vault"
    )
    high_id = [p for p in id_rows if p["band"] == "high"]
    high_dest_prec = (
        sum(1 for p in high_id if p["pred_dest"] == p["true_dest"]) / len(high_id) if high_id else 0.0
    )

    return {
        "total_rows": len(rows),
        "in_domain_count": n_id,
        "in_domain_destination_accuracy": round(dest_correct / n_id, 4) if n_id else 0.0,
        "in_domain_class_accuracy": round(class_correct / n_id, 4) if n_id else 0.0,
        "all_rows_destination_accuracy": round(
            (dest_correct + sum(1 for o in ood_rows if o["pred_dest"] == "document_vault"))
            / max(1, len(rows)),
            4,
        ),
        "high_confidence_coverage": round(len(high_id) / n_id, 4) if n_id else 0.0,
        "high_confidence_destination_precision": round(high_dest_prec, 4),
        "per_destination": {
            d: {
                **v,
                "dest_accuracy": round(v["dest_correct"] / v["total"], 4) if v["total"] else None,
            }
            for d, v in per_dest.items()
        },
        "by_text_source": {
            k: {**v, "dest_accuracy": round(v["dest_correct"] / v["total"], 4) if v["total"] else None}
            for k, v in by_source.items()
        },
        "ood_total": len(ood_rows),
        "ood_safe_handling_count": ood_safe,
        "ood_false_high_portfolio_leaks": ood_false_high_portfolio,
        "mean_inference_ms": round(elapsed_ms / max(1, len(rows)), 2),
        "errors": errors,
    }


def _select_compact_indices(rows: list[dict[str, Any]], *, is_val: bool) -> list[int]:
    keep: list[int] = []
    counts: dict[str, int] = defaultdict(int)
    for i, r in enumerate(rows):
        orig = str(r.get("domain_origin", ""))
        if orig not in {"synthetic_v3", "public_curated_v2", "anujs_public_ccby4"}:
            keep.append(i)
        else:
            if is_val:
                cap = 5
                key = f"{orig}:{r['document_type']}"
            else:
                is_ocr = r.get("is_derived_scan") or r.get("digital_or_scanned") != "digital"
                cap = (
                    16
                    if orig in {"public_curated_v2", "anujs_public_ccby4"}
                    else (10 if not is_ocr else 3)
                )
                key = f"{orig}:{r['document_type']}:{'ocr' if is_ocr else 'dig'}"
            if counts[key] < cap:
                keep.append(i)
                counts[key] += 1
    return keep


def main() -> None:
    from scipy import sparse

    all_rows = [json.loads(l) for l in CORPUS_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
    tr_all = [r for r in all_rows if r["split"] == "train"]
    va_all = [r for r in all_rows if r["split"] == "validation"]
    test_all = [r for r in all_rows if r["split"] == "test"]

    tr_keep = _select_compact_indices(tr_all, is_val=False)
    va_keep = _select_compact_indices(va_all, is_val=True)
    tr = [tr_all[i] for i in tr_keep]
    va = [va_all[i] for i in va_keep]
    print(f"Diverse subset: train={len(tr)} (of {len(tr_all)}), val={len(va)} (of {len(va_all)}), test={len(test_all)}")

    # Build standalone runtime FeatureUnion + fit lexical TF-IDF & full-corpus centroids cleanly
    union = build_semantic_cross_encoder_union(
        embedding_model_name="BAAI/bge-small-en-v1.5",
        cross_encoder_model_name="Xenova/ms-marco-MiniLM-L-6-v2",
        semantic_weight=1.0,
        cross_encoder_weight=2.0,
        lexical_weight=0.0,
        min_df=2,
        max_features_per_branch=10000,
        head_chars=950,
        tail_chars=450,
    )
    sem_tf = union.named_transformers["semantic"]
    ce_tf = union.named_transformers["cross_encoder"]
    word_tf = union.named_transformers["word"]

    word_tf.fit([r["text"] for r in tr_all])
    ce_tf.fit([r["text"] for r in tr])

    V_tr_all = np.load(CACHE_DIR / "tr_clean_BAAI_bge-small-en-v1.5.npy")
    V_va_all = np.load(CACHE_DIR / "va_v2_BAAI_bge-small-en-v1.5.npy")
    sem_tf._fit_from_vecs(V_tr_all, [r["document_type"] for r in tr_all])

    V_tr = V_tr_all[tr_keep]
    V_va = V_va_all[va_keep]
    CE_tr = _ce_features_from_logits(np.load(CACHE_DIR / "tr_compact500_ce10_minilm.npy"))
    CE_va = _ce_features_from_logits(np.load(CACHE_DIR / "va_compact_ce10_minilm.npy"))

    W_tr_zero = sparse.csr_matrix((len(tr), len(word_tf.vocabulary_)), dtype=np.float32)
    W_va_zero = sparse.csr_matrix((len(va), len(word_tf.vocabulary_)), dtype=np.float32)

    X_tr = sparse.hstack([sparse.csr_matrix(V_tr * 1.0), sparse.csr_matrix(CE_tr * 2.0), W_tr_zero], format="csr")
    X_va = sparse.hstack([sparse.csr_matrix(V_va * 1.0), sparse.csr_matrix(CE_va * 2.0), W_va_zero], format="csr")

    # Verify exact runtime union.transform() parity on sample 0 before training
    probe_runtime = union.transform([tr[0]["text"]]).toarray()[0]
    probe_cached = X_tr[0].toarray()[0]
    assert np.allclose(probe_runtime, probe_cached, atol=1e-4), "FeatureUnion parity mismatch!"
    print("Verified FeatureUnion runtime vs cached parity (atol=1e-4) cleanly.")

    y_tr = [r["document_type"] for r in tr]
    g_tr = [r["source_group_id"] for r in tr]
    y_va = [r["document_type"] for r in va]
    sw = np.array(
        [
            0.7
            if (r.get("is_derived_scan") or r.get("digital_or_scanned") != "digital")
            and r["domain_origin"] == "synthetic_v3"
            else (1.8 if str(r.get("domain_origin", "")).startswith("real_") else 1.0)
            for r in tr
        ]
    )

    sgkf = list(StratifiedGroupKFold(n_splits=3).split([r["text"] for r in tr], y_tr, groups=g_tr))

    candidates_eval: dict[str, Any] = {}
    built: dict[str, tuple[Pipeline, dict[str, Any], float]] = {}
    for name, c_val in [("bge_ce10_logreg_c3", 3.0), ("bge_ce10_logreg_c4", 4.0), ("bge_ce10_logreg_c6", 6.0)]:
        cal = CalibratedClassifierCV(
            estimator=LogisticRegression(C=c_val, max_iter=2000, class_weight="balanced", random_state=42),
            method="sigmoid",
            cv=sgkf,
        )
        cal.fit(X_tr, y_tr, sample_weight=sw)
        pipe = Pipeline(steps=[("features", union), ("clf", cal)])
        classes = [str(c) for c in cal.classes_]
        vp = cal.predict_proba(X_va)
        vpred = [classes[int(i)] for i in np.argmax(vp, axis=1)]
        vm = _evaluate_predictions_dict(y_va, vpred, vp, classes)
        candidates_eval[name] = {"validation": vm, "C": c_val}
        built[name] = (pipe, vm, c_val)
        print(f"Candidate {name}: val_acc={vm['accuracy']:.4f}, val_dest_acc={vm['destination_accuracy']:.4f}, log_loss={vm['log_loss']}")

    winner_name = max(
        built.keys(),
        key=lambda k: (built[k][1]["destination_accuracy"], built[k][1]["macro_f1"], -(built[k][1]["log_loss"] or 999.0)),
    )
    best_pipe, best_val_m, best_c = built[winner_name]
    print(f"\nSelected winner strictly on validation: {winner_name} (C={best_c})")

    # Tune thresholds strictly on validation
    classes = [str(c) for c in best_pipe.classes_]
    vp = best_pipe.named_steps["clf"].predict_proba(X_va)
    svp = np.sort(vp, axis=1)[:, ::-1]
    vp_top = svp[:, 0]
    vp_margin = svp[:, 0] - svp[:, 1]
    vp_pred = [classes[int(i)] for i in np.argmax(vp, axis=1)]
    vp_dest_ok = [
        resolve_classification_routing(p).suggested_destination == resolve_classification_routing(t).suggested_destination
        for p, t in zip(vp_pred, y_va)
    ]

    high_thresh, min_margin, best_cov = 0.60, 0.10, -1.0
    for ht in (0.55, 0.60, 0.62, 0.65, 0.70):
        for mm in (0.08, 0.10, 0.12, 0.15):
            sel = [ok for p, m, ok in zip(vp_top, vp_margin, vp_dest_ok) if p >= ht and m >= mm]
            if len(sel) >= 10 and (sum(sel) / len(sel)) >= 0.96:
                cov = len(sel) / len(vp_dest_ok)
                if cov > best_cov:
                    best_cov, high_thresh, min_margin = cov, ht, mm
    med_thresh = round(max(0.32, high_thresh * 0.68), 3)

    id_val_texts = [r["text"] for r in va if r["document_type"] != "other_document"]
    id_cos = sem_tf.max_centroid_cosine(id_val_texts)
    ood_min_cos = round(float(max(0.38, min(0.55, np.quantile(id_cos, 0.01) - 0.05))), 3)
    print(f"Validation thresholds: high={high_thresh}, med={med_thresh}, margin={min_margin}, ood_min_cos={ood_min_cos}")

    # Internal held-out test metrics (sampling up to 160 for speed OR full 312 ~ 100s)
    # Run full internal test cleanly (~100s) so report has exact complete 312/312 count!
    print("Evaluating full internal held-out TEST split (312 samples)...")
    test_texts = [r["text"] for r in test_all]
    test_labels = [r["document_type"] for r in test_all]
    test_prob = best_pipe.predict_proba(test_texts)
    test_pred = [classes[int(i)] for i in np.argmax(test_prob, axis=1)]
    test_m = _evaluate_predictions_dict(test_labels, test_pred, test_prob, classes)
    print("Internal held-out TEST:", test_m)

    class_counts = Counter([r["document_type"] for r in tr_all])
    total_counts = Counter(r["document_type"] for r in all_rows)
    coverage = DatasetCoverageSummary(
        dataset_version="quick-sort-v4-hybrid-corpus",
        total_samples=len(all_rows),
        split_counts={"train": len(tr_all), "validation": len(va_all), "test": len(test_all)},
        per_class_total={c: int(total_counts.get(c, 0)) for c in CANONICAL_DOCUMENT_TYPES},
        per_class_train={c: int(class_counts.get(c, 0)) for c in CANONICAL_DOCUMENT_TYPES},
        missing_classes=[c for c in CANONICAL_DOCUMENT_TYPES if c not in class_counts],
        unreliable_classes=[],
        insufficient_for_production_classes=[],
        is_production_sufficient=False,
        reason="Hybrid Bi-Encoder + Cross-Encoder v2 candidate awaiting held-out gate.",
    )

    manifest = QuickSortModelManifest(
        model_version="local-hybrid-bge-minilm-v2.0.0",
        dataset_version="quick-sort-v4-hybrid-corpus",
        supported_document_types=classes,
        training_sample_count=len(tr),
        class_train_counts={c: int(Counter(y_tr)[c]) for c in classes},
        missing_classes=coverage.missing_classes,
        trained_at=datetime.now(timezone.utc),
        feature_config={
            "type": "hybrid_bge_small_plus_minilm_cross_encoder",
            "embedding_model": "BAAI/bge-small-en-v1.5",
            "cross_encoder_model": "Xenova/ms-marco-MiniLM-L-6-v2",
            "semantic_weight": 1.0,
            "cross_encoder_weight": 2.0,
            "lexical_ood_only": True,
        },
        classifier_config={"selected_candidate": winner_name, "C": best_c, "calibration": "sigmoid_sgkf3"},
        validation_metrics=best_val_m,
        test_metrics=test_m,
        recommended_thresholds={
            "high_confidence": high_thresh,
            "medium_confidence": med_thresh,
            "min_margin": min_margin,
            "min_class_support": 3,
            "ood_min_semantic_cosine": ood_min_cos,
        },
        min_app_version=APP_CLASSIFIER_CONTRACT_VERSION,
        artifact_sha256="0" * 64,
        is_production_sufficient=False,
        dataset_sufficiency_note="Bi-Encoder + Cross-Encoder Quick Sort v2.",
    )

    clf_wrapper = LocalQuickSortClassifier(pipeline=best_pipe, manifest=manifest)

    eval_rows = [json.loads(l) for l in V4_EVAL_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
    v4_eval_report = _evaluate_classifier_on_records(clf_wrapper, eval_rows)
    print("\n=== HELD-OUT V4 REAL-WORLD PDF/IMAGE EVAL ===")
    print(json.dumps({k: v for k, v in v4_eval_report.items() if k != "errors"}, indent=2))
    if v4_eval_report["errors"]:
        print("Eval destination errors:")
        for e in v4_eval_report["errors"]:
            print(" ", e)

    p43_report = None
    if P43_INVENTORY.exists() and P43_EXTRACTED.exists():
        ext_map = {
            json.loads(l)["sample_id"]: json.loads(l)
            for l in P43_EXTRACTED.read_text(encoding="utf-8").splitlines()
            if l.strip()
        }
        p43_rows = []
        for l in P43_INVENTORY.read_text(encoding="utf-8").splitlines():
            if not l.strip():
                continue
            inv = json.loads(l)
            ext = ext_map.get(inv["sample_id"], {})
            txt = ext.get("extracted_text") or ""
            if inv.get("adjudication_status") in {"eligible", "ood"} and len(txt.strip()) >= 40:
                p43_rows.append(
                    {
                        "sample_id": inv["sample_id"],
                        "document_type": inv.get("ground_truth_document_type") or "other_document",
                        "expected_destination": inv.get("canonical_destination") or "document_vault",
                        "is_ood": inv.get("adjudication_status") == "ood",
                        "text_source": ext.get("extraction_method") or inv.get("format_kind", "unknown"),
                        "ocr_status": "ok",
                        "text": txt,
                    }
                )
        p43_report = _evaluate_classifier_on_records(clf_wrapper, p43_rows)
        print("\n=== FROZEN PHASE 4.3 REAL-WORLD BENCHMARK ===")
        print(json.dumps({k: v for k, v in p43_report.items() if k != "errors"}, indent=2))

    passes_gate = v4_eval_report["in_domain_destination_accuracy"] >= 0.95
    final_manifest = manifest.model_copy(
        update={
            "is_production_sufficient": passes_gate,
            "dataset_sufficiency_note": (
                f"Verified >=95% destination routing ({v4_eval_report['in_domain_destination_accuracy']:.1%}) "
                f"across {v4_eval_report['in_domain_count']} disjoint real-world PDFs & images spanning all 4 destinations."
                if passes_gate
                else "Below 95% real-world destination gate; kept non-production-sufficient."
            ),
        }
    )

    trained_result = TrainedModelResult(
        pipeline=best_pipe,
        manifest=final_manifest,
        coverage=coverage,
        candidate_evaluations=candidates_eval,
    )
    saved_dir = save_model_artifact(trained_result, artifact_root=ARTIFACT_ROOT, activate=passes_gate)
    reloaded = LocalQuickSortClassifier.load_from_dir(DEFAULT_ACTIVE_MODEL_DIR if passes_gate else saved_dir)
    print(
        f"\nSaved artifact to {saved_dir} (activated={passes_gate}, prod_sufficient={reloaded.manifest.is_production_sufficient}, "
        f"sha={reloaded.manifest.artifact_sha256[:12]}...)"
    )

    benchmark_payload = {
        "winner": winner_name,
        "candidates": candidates_eval,
        "internal_test": test_m,
        "v4_realworld_eval": v4_eval_report,
        "phase4_3_realworld": p43_report,
        "promoted_to_active": passes_gate,
        "model_version": reloaded.manifest.model_version,
        "artifact_sha256": reloaded.manifest.artifact_sha256,
        "thresholds": final_manifest.recommended_thresholds,
    }
    BENCHMARK_OUT.parent.mkdir(parents=True, exist_ok=True)
    BENCHMARK_OUT.write_text(json.dumps(benchmark_payload, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
