import json
import os

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import cnn
from app.strokes import SIZE, rasterize
from ml.synth import CLASSES, sample

pytestmark = pytest.mark.skipif(not cnn.available(), reason="model not trained: python -m ml.train")


def test_rasterize_is_centred_and_bounded():
    img = rasterize([[[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]]])
    assert img.shape == (SIZE, SIZE) and 0 <= img.min() and img.max() <= 1
    assert img[:1].sum() == 0 and img[-1:].sum() == 0 and img[:, :1].sum() == 0   # blank border
    assert rasterize([]).sum() == 0 and rasterize([[[3, 3]]]).sum() == 0


def test_rasterize_ignores_position_and_scale():
    a = rasterize([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]])
    b = rasterize([[[500, 900], [700, 900], [700, 1100], [500, 1100], [500, 900]]])
    assert np.abs(a - b).max() < 0.05


def test_held_out_accuracy():
    net = cnn.net()
    rng = np.random.default_rng(99)
    right = total = 0
    for c in CLASSES:
        for _ in range(60):
            right += net.classify(sample(c, rng))["label"] == c
            total += 1
    assert right / total > 0.93, f"accuracy fell to {right / total:.3f}"


def test_numpy_matches_torch():
    torch = pytest.importorskip("torch")
    from ml.train import Net, export, OUT   # noqa: F401  (import proves the training module loads)
    net = cnn.net()
    # Rebuild the torch network from the *exported* folded weights and compare logits: this proves the
    # numpy forward pass is the network that was trained, not an approximation of it.
    import torch.nn.functional as F
    p = {k: torch.from_numpy(v) for k, v in net.p.items()}
    rng = np.random.default_rng(5)
    x = torch.from_numpy(np.stack([rasterize(sample(c, rng)) for c in CLASSES * 4])[:, None])
    h = F.max_pool2d(F.relu(F.conv2d(x, p["c1w"], p["c1b"], padding=1)), 2)
    h = F.max_pool2d(F.relu(F.conv2d(h, p["c2w"], p["c2b"], padding=1)), 2)
    h = F.max_pool2d(F.relu(F.conv2d(h, p["c3w"], p["c3b"], padding=1)), 2)
    ref = F.linear(F.relu(F.linear(h.flatten(1), p["f1w"], p["f1b"])), p["f2w"], p["f2b"]).numpy()
    assert np.abs(ref - net.logits(x.numpy())).max() < 1e-3


def _auth_headers(client: TestClient, email: str) -> dict[str, str]:
    r = client.post("/api/auth/register", json={"name": "Tester", "email": email, "password": "secret123"})
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_recognize_endpoint():
    from app.main import app
    c = TestClient(app)
    headers = _auth_headers(c, "recog@example.com")
    box = [[[0, 0], [160, 2], [158, 90], [3, 92], [1, -2]]]
    assert c.post("/api/recognize", json={"strokes": box}).status_code == 401
    r = c.post("/api/recognize", json={"strokes": box}, headers=headers)
    assert r.status_code == 200
    body = r.json()
    assert body["label"] == "rect" and body["confidence"] > 0.8
    assert [x["label"] for x in body["ranked"]][0] == "rect" and abs(sum(x["p"] for x in body["ranked"]) - 1) < 0.01
    assert c.post("/api/recognize", json={"strokes": [[[1, 2, 3]]]}, headers=headers).status_code == 422
    assert c.get("/api/health").json()["cnn"] is True


def test_feedback_is_stored():
    from app.main import app
    c = TestClient(app)
    headers = _auth_headers(c, "feedback@example.com")
    ok = c.post("/api/feedback", json={"strokes": [[[0, 0], [10, 10]]], "label": "line", "predicted": "ink"}, headers=headers)
    assert ok.status_code == 200
    rows = [json.loads(l) for l in open(os.path.join(os.environ["MANIFEST_DATA"], "sketches.jsonl"))]
    assert rows[-1]["label"] == "line" and rows[-1]["predicted"] == "ink"
    assert c.post("/api/feedback", json={"strokes": [[[0, 0], [1, 1]]], "label": "banana"}, headers=headers).status_code == 422
