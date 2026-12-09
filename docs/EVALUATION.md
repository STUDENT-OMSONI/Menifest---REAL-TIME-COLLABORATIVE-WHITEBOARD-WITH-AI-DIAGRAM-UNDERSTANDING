# Evaluation

The synopsis names three measurements. All three are reproducible with `make eval` (server running for the
latency run). Numbers below were measured on a 2-vCPU cloud machine; raw results are in `backend/eval/results/`.

## 1. Recognition accuracy

Freehand drawings are classified by a small CNN (89,510 parameters, 32x32 input, three conv blocks) into
six classes: rectangle, diamond, ellipse, pill (terminator), line, and "ink" (anything else, including
handwriting).

| Test | Result |
|---|---|
| Held-out drawings, 6,000 (1,000 per class, unseen seed) | **99.7 %** |
| Drawings the app snaps without asking (confidence >= 0.85) | 98.7 % of drawings, **99.85 %** of those correct |
| Pen tremor 2x / 4x the training amount | 99.5 % / 99.8 % |
| Rotated up to 25 degrees | 97.8 % |
| Sheared | 99.5 % |
| Sparse points (corners cut) | 99.5 % |
| Earlier geometric classifier, same single-stroke drawings | 65.5 % (CNN: 99.6 %) |

**How to read this honestly.** The training data are *synthetic* strokes (`backend/ml/synth.py`), because
Quick, Draw! is hosted where the build machine could not reach it and has no pill or connector category. The
test set comes from the same generator with a different seed, so 99.7 % measures "can the network learn the
generator", not "how does it do on a stranger's hand". The stress tests apply perturbations after generation
and are the better indicator, but training also used some noise and tilt (see `_harden`), so they are not fully
independent either. The honest number for a report is the one on **real sketches**, and the app collects
them: every time a person corrects a suggestion chip, the strokes and the right label are appended to
`data/sketches.jsonl`. Draw 100-200 shapes with classmates, then:

    cd backend && python -m eval.recognition      # scores the collected sketches
    python -m ml.train --real ../data/sketches.jsonl   # retrain with them mixed in

Expect the real-hand figure to be lower than 99 %. That is why low-confidence drawings are never snapped
silently: they stay as ink and the chip offers the likely readings.

Handwriting (letters) is read by Tesseract in the browser. It reads neat print well and cursive poorly, so a
low-confidence reading is shown in a box for one-click correction instead of being applied.

## 2. Output correctness

12 reference ER diagrams (1:N, N:M with relationship attributes, 1:1, ternary, recursive 1:N and N:M, attributes
drawn as ellipses, no cardinality, no key, connectors with no binding) and 5 flowcharts (linear, if/else,
while, nested decisions, retry loop). `backend/eval/ddl_correctness.py`.

| Measure | Built-in rules |
|---|---|
| DDL executes without error, 3 dialects x 12 diagrams | **36 / 36** |
| Tables, primary keys and foreign keys match the intended design | **12 / 12** |
| Pseudocode matches the expected control flow | **5 / 5** |
| Mermaid output well formed | **5 / 5** |

The language-model path is covered by tests with a stand-in client (retry once on a failed run, then fall back
to the rules). **It has not been run against the real API in this build** because no key was available.
`python -m eval.ddl_correctness --llm` scores it on the same references once `ANTHROPIC_API_KEY` is set.
The expectations were written by hand from the diagrams, then the engine was checked against them; the first
run found a real naming bug in self-referencing junction tables, which was fixed.

## 3. Collaboration latency

`frontend/scripts/latency.mjs`: one writer makes 60 edits at about 40 per second; every other client records
when each arrives. Same client library as the browser.

| Clients in the room | p50 | p95 | max | edits lost |
|---|---|---|---|---|
| 2 | 0.6 ms | 1.2 ms | 2.3 ms | 0 |
| 5 | 0.7 ms | 1.1 ms | 4.7 ms | 0 |
| 10 | 0.6 ms | 0.9 ms | 2.4 ms | 0 |
| 20 | 0.7 ms | 1.1 ms | 3.8 ms | 0 |
| 40 | 0.8 ms | 1.5 ms | 8.2 ms | 0 |

This is loopback with all clients in one process, so it measures the server and CRDT work, not the internet.
Over a real network add the round-trip time. The objective of "sub-second synchronisation" is met with a very
large margin. Also verified: concurrent edits converge to the same state, cursors propagate, late joiners get the
whole board, and a board survives a server restart.

## Browser end-to-end

`frontend/e2e/e2e.cjs` drives two real Chromium windows on one board: connection, presence, shape placed by
A appears for B, freehand diamond / oval / four-stroke box snap correctly, handwriting is read and added to an
entity, both windows converge, Generate validates, and a late joiner receives the board. All checks pass.
