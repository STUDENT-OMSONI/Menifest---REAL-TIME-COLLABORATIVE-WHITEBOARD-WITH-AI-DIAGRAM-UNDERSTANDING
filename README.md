# Manifest

**Real-time collaborative whiteboard with diagram understanding** — AI2026TID08, B.Tech (AI & Data Science),
Samrat Ashok Technological Institute, Vidisha.

Several people sketch an ER diagram or flowchart on one shared canvas. One click turns the sketch into a
validated SQL schema (ER) or pseudocode / Mermaid (flowchart). No redrawing in another tool.

![ER to SQL](docs/img/er-to-sql.png)

## Run it

Needs Python 3.11+ and Node 20+.

```bash
make setup     # pip install + npm install
make run       # builds the front end, serves everything on http://localhost:8000
```

Open <http://localhost:8000>, press **Start a board**, and send the link to a friend. Try
**Board → Load ER example → Generate** first.

Optional: copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY` to let a language model write the output
(it is checked by actually running the SQL, and falls back to the built-in rules if it fails). Without a key
everything works using the rules.

For development: `make dev` (API on :8000, Vite on :5173 — open 5173).

## Using it

| Do this | Get this |
|---|---|
| Pick a shape (R, D, O, P) and click or drag | Entity / step, relationship / decision, attribute, start/end |
| Press **W** and sketch a box, diamond, oval, pill or line | The CNN snaps it to a clean shape. Wrong? Click another reading on the yellow chip |
| Draw a box with several strokes | Treated as one drawing |
| Write small letters in a shape with the pen | Read by in-browser OCR and added as its label / attribute |
| Write `1`, `N`, `Yes`, `No` beside a connector | Becomes that connector's label |
| Double-click a shape or connector | Type its text. In a rectangle, line 1 is the table name and each further line an attribute; add `(PK)` to mark a key, or `name: type` to set a type |
| **Make the code** | SQL (PostgreSQL / MySQL / SQLite), Mermaid (ER diagram or flowchart, drawn in the panel), or pseudocode, plus the assumptions made |
| Board → **Tidy up the layout** | Shapes are re-arranged into clean rows or columns; Ctrl+Z undoes it |
| Board → **Download as a picture** | PNG of the whole board |
| Board → **Save a version…** / **Earlier versions** | Named snapshots shared with everyone on the board; go back to any of them |
| Add `(required)` to an attribute line | `NOT NULL` in the SQL (also `(unique)`, `name: type`) |

Cardinality: label the two connectors of a relationship diamond with `1` / `N` / `M`. One-to-many becomes a
foreign key, many-to-many a junction table, and anything unlabeled is flagged in "Assumptions made".

## How it works (maps to the synopsis)

```
Client canvas (React + Konva)
   │  Yjs CRDT over WebSocket ───────────────►  FastAPI + pycrdt-websocket relay ──► SQLite (board history)
   │
   ├─ pen strokes ─► /api/recognize  ─► CNN shape classifier (PyTorch-trained, numpy-served)
   ├─ small strokes ─► Tesseract (WebAssembly, in the browser) ─► text labels
   └─ Generate ─► /api/generate:  graph builder ─► interpreter (LLM, else rules) ─► executes the SQL to prove it runs
```

| Synopsis stage | Where |
|---|---|
| 1 Client canvas | `frontend/src/components/Canvas.jsx` |
| 2 Real-time sync (CRDT) | `frontend/src/lib/board.js`, `backend/app/main.py` (relay + persistence) |
| 3 Shape + text recognition | `backend/ml/` (data + training), `backend/app/cnn.py`, `frontend/src/lib/ocr.js` |
| 4 Graph builder | `backend/app/graph.py` |
| 5 Interpretation | `backend/app/interpret.py` (LLM + validation + repair), `backend/app/rules.py` |
| 6 Output / export | `frontend/src/components/OutputPanel.jsx`, `backend/app/validate.py` |

Evaluation: see [docs/EVALUATION.md](docs/EVALUATION.md). Tests: `make test` (27 backend + 8 frontend tests).
Browser end-to-end: `cd frontend && npx playwright install chromium && node e2e/e2e.cjs`.

## Differences from the synopsis — read before your viva

- **Training data is synthetic, not Quick, Draw!** (hosted on Google Cloud Storage; also has no pill/connector
  class). The app saves corrections to `data/sketches.jsonl` so you can measure and retrain on *real* sketches.
  Do this; it is the honest accuracy figure.
- **SQLite instead of PostgreSQL.** Board history uses `pycrdt-store`'s SQLite store; zero setup. Nothing else
  depends on a database. Swapping in PostgreSQL means writing a different `YStore`.
- **OCR is Tesseract.js in the browser** (the synopsis's "in-browser OCR"), not pytesseract/EasyOCR on the server.
  Neat print works; cursive does not.
- **The CNN is trained with PyTorch but served with numpy** (weights in `backend/app/models/`), so the server
  needs no deep-learning runtime. A test proves the numpy forward pass equals the torch network.
- **Mermaid and pseudocode of flowcharts, and ER SQL, have a rule-based engine as well as the LLM**, so the
  system always answers and the LLM can be benchmarked against it.
- **Not verified here:** the real LLM API (no key available — tested with a stand-in client), the Dockerfile
  (no Docker available), PostgreSQL, and use on phones.
- Out of scope as in the synopsis: editing the SQL and having the diagram follow, stored procedures, ORM code.

## Put it online

`render.yaml` and the `Dockerfile` are ready for Render, Railway or any Docker host. Free tiers have no
permanent disk, so boards reset when the service restarts; attach a disk to keep them. Not tested here
(no Docker available in the build environment).

## Retrain the shape model

```bash
pip install -r backend/requirements-train.txt
cd backend && python -m ml.train                       # about 20 minutes on 2 CPU cores
python -m ml.train --real ../data/sketches.jsonl       # include sketches collected in the app
```

## Layout

```
backend/app      API, sync relay, graph builder, interpreter, CNN inference
backend/ml       sketch generator and training
backend/eval     the three measurements from the synopsis
backend/tests    pytest
frontend/src     React app        frontend/e2e   browser test        frontend/scripts   latency + sync checks
docs             evaluation and screenshots
```
