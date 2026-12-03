import threading
from dataclasses import dataclass

import httpx
import pytest
from fastapi.testclient import TestClient
from helpers import MODEL, Script, record_quote, sample, summit_payload

from studio import app as studio_app
from studio import budget, llm, pdf, reader, review, settings, store


def refuse(*_, **__):
    raise AssertionError("a test tried to reach the model API")


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    """Every test gets its own database, upload folder and spending ledger, and no API key. No test can make a real
    model call."""
    original = store._path
    monkeypatch.setattr(store, "_local", threading.local())
    store.use(tmp_path / "t.sqlite")
    monkeypatch.setattr(store, "ROOT", tmp_path)
    monkeypatch.setattr(studio_app, "PAGES", tmp_path / "pages")
    monkeypatch.setattr(studio_app, "SELECTION", tmp_path / "selection.json")
    monkeypatch.setattr(settings, "ENV_FILE", tmp_path / ".env")
    monkeypatch.setattr(budget, "LEDGER", tmp_path / "spend.sqlite")
    for name in (llm.KEY_NAME, budget.TOTAL_CAP[0], budget.RUN_CAP[0]):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(httpx, "post", refuse)
    monkeypatch.setattr(reader, "_settings", {"model": None})
    monkeypatch.setattr(review, "_parsed", {})
    yield
    conn = getattr(store._local, "conn", None)
    if conn is not None:
        conn.close()
    store.use(original)


@pytest.fixture
def script(monkeypatch):
    """script(replies, repeat=False) replaces llm.call and returns the Script, which records each request."""

    def install(replies: list, repeat: bool = False) -> Script:
        fake = Script(replies, repeat)
        monkeypatch.setattr(llm, "call", fake)
        return fake

    return install


@dataclass
class Seeded:
    account_id: int
    doc_id: int
    run_id: int

    def value(self, option: str, field: str) -> dict:
        row = store.one(
            "SELECT * FROM field_values WHERE run_id = ? AND option_name = ? AND field = ?", self.run_id, option, field
        )
        assert row is not None
        return row


@pytest.fixture
def new_account():
    return lambda name="Acme": store.insert("accounts", name=name, origin="upload", created_at=store.now())


@pytest.fixture
def seed(new_account, script):
    """seed(edit=None) uploads dev-05, runs an extraction with a fake model and stores the values.
    `edit` changes the correct payload first, to plant a wrong value."""

    def build(edit=None) -> Seeded:
        account_id = new_account()
        doc_id = review.add_document(account_id, sample("dev-05"), "summit.pdf", "upload")
        payload = summit_payload(pdf.parse(sample("dev-05")))
        if edit:
            edit(payload)
        script([record_quote(payload)])
        run_id = review.start_run(account_id, MODEL)
        review.run_extraction(run_id)
        return Seeded(account_id, doc_id, run_id)

    return build


def wrong_occurrence(payload: dict) -> None:
    """Base each occurrence read from the aggregate line, the classic mix-up."""
    base = payload["options"][0]["each_occurrence"]
    parsed = pdf.parse(sample("dev-05"))
    base.update(value_text="$2,000,000", line_id="p1L8", quote=parsed.line("p1L8").text)


@pytest.fixture
def seeded(seed) -> Seeded:
    return seed()


@pytest.fixture
def seeded_wrong(seed) -> Seeded:
    return seed(wrong_occurrence)


@pytest.fixture
def client():
    return TestClient(studio_app.app, base_url="http://127.0.0.1")


@pytest.fixture
def api_key(monkeypatch):
    """A made-up key, so the app counts model access as ready. Nothing is ever sent."""
    monkeypatch.setenv(llm.KEY_NAME, "test-key-not-real-123456")
