"""The language-model stage, exercised with a stand-in client (no API key or network needed)."""
import sys
import types

import pytest

from app import interpret as I
from app.graph import build_graph
from app.samples import ER_UNIVERSITY

GOOD = """```sql
CREATE TABLE department (dept_id INTEGER PRIMARY KEY, name VARCHAR(80));
CREATE TABLE course (course_id INTEGER PRIMARY KEY, dept_id INTEGER REFERENCES department(dept_id));
```
- Assumed names are unique."""
BAD = "```sql\nCREATE TABEL oops (id INTEGER);\n```"


class FakeAnthropic:
    """Replies with each canned answer in turn, and records what it was asked."""
    replies: list[str] = []
    calls: list[dict] = []

    def __init__(self, *a, **k):
        self.messages = types.SimpleNamespace(create=self._create)

    def _create(self, **kw):
        FakeAnthropic.calls.append(kw)
        text = FakeAnthropic.replies.pop(0)
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=text)])


@pytest.fixture(autouse=True)
def _isolate_anthropic_env(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)


@pytest.fixture
def fake(monkeypatch):
    FakeAnthropic.replies, FakeAnthropic.calls = [], []
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    monkeypatch.setitem(sys.modules, "anthropic", types.SimpleNamespace(Anthropic=FakeAnthropic))
    return FakeAnthropic


def run(**kw):
    return I.interpret(build_graph(ER_UNIVERSITY), "sql", "postgresql", **kw)


def test_valid_model_output_is_used_and_validated(fake):
    fake.replies = [GOOD]
    r = run(mode="auto")
    assert r["engine"] == "llm" and r["valid"] and [t["name"] for t in r["schema"]] == ["department", "course"]
    assert "Assumed names are unique." in r["notes"]
    prompt = fake.calls[0]["messages"][0]["content"]
    assert "dialect postgresql" in prompt and '"nodes"' in prompt     # the graph, not the pixels, is what the model sees


def test_one_repair_attempt_then_success(fake):
    fake.replies = [BAD, GOOD]
    r = run(mode="llm")
    assert r["engine"] == "llm" and r["valid"] and len(fake.calls) == 2
    assert "failed with this error" in fake.calls[1]["messages"][0]["content"]


def test_falls_back_to_rules_when_the_model_keeps_failing(fake):
    fake.replies = [BAD, BAD]
    r = run(mode="auto")
    assert r["engine"] == "rules" and r["valid"]
    assert any("fell back" in n for n in r["notes"])


def test_falls_back_when_the_call_itself_fails(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")

    class Boom:
        def __init__(self, *a, **k):
            raise ConnectionError("network down")
    monkeypatch.setitem(sys.modules, "anthropic", types.SimpleNamespace(Anthropic=Boom))
    r = run(mode="auto")
    assert r["engine"] == "rules" and r["valid"] and any("failed" in n for n in r["notes"])


def test_user_instructions_reach_the_model(fake):
    fake.replies = [GOOD]
    run(mode="llm", instructions="prefix every table with app_")
    assert "prefix every table with app_" in fake.calls[0]["messages"][0]["content"]


def test_no_key_means_rules(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert run(mode="auto")["engine"] == "rules"
    assert any("not set" in n for n in run(mode="llm")["notes"])
