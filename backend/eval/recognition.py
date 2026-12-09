"""Recognition accuracy of the freehand shape classifier.

    python -m eval.recognition

Reports, on drawings the network has never seen (a fresh random seed, different from training):
  * overall and per-class accuracy, and the confusion matrix
  * the accuracy/coverage trade-off at the confidence thresholds the app uses
  * the same drawings scored by the earlier geometric classifier in the front end (single-stroke
    drawings only, since it cannot read a box drawn in several strokes), as a baseline
  * accuracy on sketches collected from real use (data/sketches.jsonl), when there are any

Run from backend/. Results go to eval/results/recognition.json.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from app import cnn
from app.strokes import rasterize
from ml.synth import CLASSES, sample

HERE = Path(__file__).parent
ROOT = HERE.parents[1]
SEED, PER_CLASS = 424242, 1000


def predict(net, drawings):
    x = np.stack([rasterize(d) for d in drawings])[:, None]
    return net.probs(x)


def confusion(y, p):
    m = np.zeros((len(CLASSES), len(CLASSES)), dtype=int)
    for a, b in zip(y, p):
        m[a, b] += 1
    return m


def baseline(drawings, labels):
    """Score the front-end geometric classifier (frontend/src/lib/recognize.js) with node."""
    node = shutil.which("node")
    script = ROOT / "frontend" / "scripts" / "baseline-eval.mjs"
    if not node or not script.exists():
        return None
    single = [i for i, d in enumerate(drawings) if len(d) == 1]
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump([drawings[i][0] for i in single], f)
        path = f.name
    out = subprocess.run([node, str(script), path], capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        return None
    guess = json.loads(out.stdout)
    y = np.array([labels[i] for i in single])
    g = np.array([CLASSES.index(k) if k in CLASSES else CLASSES.index("ink") for k in guess])
    return {"drawings": len(single), "accuracy": float((y == g).mean()), "indices": single}


def _rotate(d, rng, deg):
    th = np.radians(rng.uniform(-deg, deg))
    r = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
    c = np.mean([p for s in d for p in s], axis=0)
    return [((np.asarray(s) - c) @ r.T + c).tolist() for s in d]


def _jitter(d, rng, frac):
    span = max(np.ptp([p[0] for s in d for p in s]), np.ptp([p[1] for s in d for p in s]), 1)
    return [(np.asarray(s) + rng.normal(0, frac * span, np.asarray(s).shape)).tolist() for s in d]


def _shear(d, rng, amt):
    k = rng.uniform(-amt, amt)
    return [(np.asarray(s) @ np.array([[1, 0], [k, 1]])).tolist() for s in d]


def _sparse(d, rng, keep):
    """A slow, jerky pen: only every `keep`-th point survives, so corners are cut."""
    return [s[::keep] + ([s[-1]] if (len(s) - 1) % keep else []) for s in d]


PERTURBATIONS = {
    "pen tremor, 2x the training amount": lambda d, r: _jitter(d, r, 0.015),
    "pen tremor, 4x the training amount": lambda d, r: _jitter(d, r, 0.03),
    "rotated up to 25 degrees": lambda d, r: _rotate(d, r, 25),
    "sheared": lambda d, r: _shear(d, r, 0.35),
    "sparse points (corners cut)": lambda d, r: _sparse(d, r, 6),
}


def main():
    net = cnn.net()
    rng = np.random.default_rng(SEED)
    drawings, labels = [], []
    for ci, c in enumerate(CLASSES):
        for _ in range(PER_CLASS):
            drawings.append(sample(c, rng))
            labels.append(ci)
    y = np.array(labels)
    pr = predict(net, drawings)
    p = pr.argmax(1)
    conf = pr.max(1)
    acc = float((p == y).mean())
    cm = confusion(y, p)

    print(f"CNN: {net.info['params']:,} parameters, trained on {net.info['trained_on']}")
    print(f"Held-out test: {len(y)} drawings ({PER_CLASS} per class, seed {SEED})")
    print(f"  accuracy {acc:.4f}\n")
    print(f"  {'class':<11}{'recall':>8}{'precision':>11}")
    per = {}
    for i, c in enumerate(CLASSES):
        rec = cm[i, i] / cm[i].sum()
        prec = cm[i, i] / max(1, cm[:, i].sum())
        per[c] = {"recall": float(rec), "precision": float(prec)}
        print(f"  {c:<11}{rec:>8.3f}{prec:>11.3f}")
    print("\n  confusion (rows = drawn, columns = predicted)")
    print("  " + " " * 11 + "".join(f"{c[:6]:>8}" for c in CLASSES))
    for i, c in enumerate(CLASSES):
        print(f"  {c:<11}" + "".join(f"{v:>8}" for v in cm[i]))

    print("\n  confidence threshold: share of drawings snapped without asking, and how often those are right")
    thr = {}
    for t in (0.5, 0.7, 0.85, 0.95):
        m = conf >= t
        thr[str(t)] = {"coverage": float(m.mean()), "accuracy_when_snapped": float((p[m] == y[m]).mean())}
        print(f"  >= {t:<5} snapped {m.mean():6.1%}   correct {(p[m] == y[m]).mean():6.2%}")

    result = {"cnn": {"test_drawings": len(y), "accuracy": acc, "per_class": per, "confusion": cm.tolist(),
                       "thresholds": thr, "params": net.info["params"], "trained_on": net.info["trained_on"]}}

    # Stress tests: the same drawings made harder in ways the training generator did not vary.
    print("\n  Stress tests (accuracy on perturbed copies of 100 drawings per class)")
    stress = {}
    for name, fn in PERTURBATIONS.items():
        prng = np.random.default_rng(SEED + 1)
        pert, py = [], []
        for ci in range(len(CLASSES)):
            for d in drawings[ci * PER_CLASS: ci * PER_CLASS + 100]:
                pert.append(fn(d, prng)); py.append(ci)
        a = float((predict(net, pert).argmax(1) == np.array(py)).mean())
        stress[name] = a
        print(f"    {name:<34}{a:6.1%}")
    result["stress"] = stress

    base = baseline(drawings, labels)
    if base:
        idx = np.array(base.pop("indices"))
        same = float((p[idx] == y[idx]).mean())
        print(f"\n  Single-stroke drawings only ({base['drawings']}):")
        print(f"    geometric baseline {base['accuracy']:.4f}   CNN {same:.4f}")
        result["baseline_geometric"] = {**base, "cnn_on_same_drawings": same}

    real = ROOT / "data" / "sketches.jsonl"
    if real.exists():
        rows = [json.loads(l) for l in real.read_text().splitlines() if l.strip()]
        rows = [r for r in rows if r["label"] in CLASSES]
        if rows:
            ry = np.array([CLASSES.index(r["label"]) for r in rows])
            rp = predict(net, [r["strokes"] for r in rows]).argmax(1)
            print(f"\n  Sketches collected in the app: {len(rows)}   accuracy {(rp == ry).mean():.3f}")
            result["collected"] = {"sketches": len(rows), "accuracy": float((rp == ry).mean())}
    else:
        print("\n  (No collected sketches yet. Corrections made on the suggestion chip are saved to data/sketches.jsonl.)")

    (HERE / "results").mkdir(exist_ok=True)
    (HERE / "results" / "recognition.json").write_text(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
