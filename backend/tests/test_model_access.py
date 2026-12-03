"""Your own API key, the spending caps and what is allowed to leave or reach the server. A fake `httpx.post` stands in
for the API, so nothing here touches the network."""

import io
import json
import time

import httpx
import pypdfium2
import pytest
from fastapi.testclient import TestClient
from helpers import MODEL, record_quote, sample, summit_payload

from studio import app as studio_app
from studio import budget, llm, pdf, settings, store
from studio.agent_tools import AccountTools, ToolError

KEY = "test-key-not-real-123456"
QUOTE_TOOL = llm.tools("record_quote")


def answer(content=None, model=MODEL, stop="end_turn", tokens=(1000, 100)) -> dict:
    return {
        "model": model,
        "stop_reason": stop,
        "content": content or [{"type": "text", "text": "ok"}],
        "usage": {"input_tokens": tokens[0], "output_tokens": tokens[1]},
    }


@pytest.fixture
def api(monkeypatch, api_key):
    """api(item, ...) makes each post return the next item: a reply body, an (HTTP status, body) pair or an error."""
    sent = []

    def install(*items):
        queue = list(items)

        def post(url, **kwargs):
            sent.append((url, kwargs))
            item = queue.pop(0)
            if isinstance(item, Exception):
                raise item
            status, body = item if isinstance(item, tuple) else (200, item)
            return httpx.Response(status, json=body)

        monkeypatch.setattr(httpx, "post", post)
        return sent

    return install


def ask(model=MODEL, content="read this"):
    messages = [{"role": "user", "content": [{"type": "text", "text": content}]}]
    return llm.call(model, "system", messages, QUOTE_TOOL)


def test_without_a_key_nothing_is_sent():
    with pytest.raises(llm.ModelError, match="No API key is set"):
        ask()
    assert budget.spent_usd() == 0


def test_the_key_is_read_from_the_env_file_and_the_environment_wins(monkeypatch):
    settings.ENV_FILE.write_text("# a comment\nexport ANTHROPIC_API_KEY='from-the-file-123'\n")
    assert llm.api_key() == "from-the-file-123"
    monkeypatch.setenv(llm.KEY_NAME, "from-the-shell-123")
    assert llm.api_key() == "from-the-shell-123"


@pytest.mark.parametrize("bad", ["short", "has spaces in the key", "curly’quote-key-123", "line\nbreak-key-123"])
def test_a_key_with_unexpected_characters_is_refused_without_quoting_it(monkeypatch, bad):
    monkeypatch.setenv(llm.KEY_NAME, bad)
    with pytest.raises(llm.ModelError) as raised:
        ask()
    assert str(raised.value) == llm.BAD_KEY


def test_a_call_sends_the_key_to_the_api_only_and_records_its_cost(api):
    sent = api(answer(tokens=(1000, 100)))
    reply = ask()
    url, kwargs = sent[0]
    assert url == llm.API_URL == "https://api.anthropic.com/v1/messages"
    assert kwargs["headers"]["x-api-key"] == KEY
    assert KEY not in kwargs["content"].decode()
    body = json.loads(kwargs["content"])
    assert (body["model"], body["max_tokens"]) == (MODEL, llm.MAX_OUTPUT_TOKENS)
    assert (reply.stop, reply.input_tokens, reply.output_tokens) == ("ok", 1000, 100)
    assert reply.cost_usd == pytest.approx((1000 * 0.10 + 100 * 0.50) / 1e6)
    assert budget.spent_usd() == pytest.approx(reply.cost_usd)


def test_a_long_prompt_is_priced_at_the_dearer_rate():
    assert llm.cost_usd(MODEL, 200_000, 0, 1000) == pytest.approx((200_000 * 0.50 + 1000 * 2.50) / 1e6)


def test_cached_tokens_are_never_counted_below_the_input_price():
    assert llm.cost_usd(MODEL, 0, 1000, 0) >= llm.cost_usd(MODEL, 1000, 0, 0)


def test_an_unknown_model_is_refused_before_anything_is_sent(api):
    sent = api(answer())
    with pytest.raises(llm.ModelError, match="Unknown model"):
        ask("claude-other")
    assert sent == []


@pytest.mark.parametrize(
    ("name", "value", "kind"), [(budget.RUN_CAP[0], "0.001", "per-run"), (budget.TOTAL_CAP[0], "0", "total")]
)
def test_a_call_that_could_pass_a_cap_is_not_sent(api, monkeypatch, name, value, kind):
    sent = api(answer())
    monkeypatch.setenv(name, value)
    with pytest.raises(llm.ModelError, match=f"{kind} spending cap"):
        ask()
    assert sent == [] and budget.spent_usd() == 0


@pytest.mark.parametrize("value", ["lots", "-1", "inf", "nan"])
def test_a_cap_that_cannot_be_read_stops_every_call(api, monkeypatch, value):
    sent = api(answer())
    monkeypatch.setenv(budget.TOTAL_CAP[0], value)
    with pytest.raises(llm.ModelError, match="must be a dollar amount"):
        ask()
    assert sent == []


def test_calls_of_one_run_share_the_run_cap(api, monkeypatch):
    worst = llm.worst_case_usd(MODEL, 500)
    monkeypatch.setenv(budget.RUN_CAP[0], str(worst * 1.5))
    sent = api(answer(tokens=(0, 8000)), answer(), answer())
    with budget.run():
        ask()
        with pytest.raises(llm.ModelError, match="per-run spending cap"):
            ask()
    ask()  # a new run starts from zero
    assert len(sent) == 2


def test_the_total_cap_counts_what_earlier_runs_spent(api, monkeypatch):
    sent = api(answer(tokens=(0, 8000)), answer())
    monkeypatch.setenv(budget.TOTAL_CAP[0], str(llm.worst_case_usd(MODEL, 500) * 1.5))
    ask()
    with pytest.raises(llm.ModelError, match="total spending cap"):
        ask()
    assert len(sent) == 1


@pytest.mark.parametrize(
    ("failure", "stays_counted"),
    [
        (httpx.ReadTimeout("slow"), True),
        ((500, {"type": "error", "error": {"type": "api_error"}}), True),
        ((529, {}), True),
        (httpx.ConnectError("down"), False),
        ((400, {"type": "error", "error": {"type": "invalid_request_error"}}), False),
        ((429, {"type": "error", "error": {"type": "rate_limit_error"}}), False),
    ],
)
def test_a_failed_call_stays_counted_only_when_it_may_have_been_charged(api, failure, stays_counted):
    api(failure)
    with pytest.raises(llm.ModelError):
        ask()
    assert (budget.spent_usd() > 0) is stays_counted


def test_a_refused_key_says_where_to_look(api):
    api((401, {"type": "error", "error": {"type": "authentication_error", "message": KEY}}))
    with pytest.raises(llm.ModelError) as raised:
        ask()
    assert "Check the API key" in str(raised.value) and KEY not in str(raised.value)


def test_an_error_that_quotes_the_key_shows_only_its_type(api):
    api(RuntimeError(f"bad header x-api-key: {KEY}"))
    with pytest.raises(llm.ModelError) as raised:
        ask()
    assert "RuntimeError" in str(raised.value) and KEY not in str(raised.value)
    assert raised.value.__cause__ is None and raised.value.__context__ is None


def test_a_reply_that_contains_the_key_is_thrown_away(api):
    api(answer([{"type": "text", "text": f"your key is {KEY}"}]))
    with pytest.raises(llm.ModelError) as raised:
        ask()
    assert KEY not in str(raised.value)


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (answer(stop="max_tokens"), "truncated"),
        (answer(stop="refusal"), "refused"),
        (answer([{"type": "tool_use", "id": "t", "name": "run_shell", "input": {}}], stop="tool_use"), "not accept"),
        (answer([{"type": "server_tool_use", "id": "t"}]), "not accept"),
    ],
)
def test_a_reply_the_app_cannot_use_is_charged_and_refused(api, body, message):
    api(body)
    with pytest.raises(llm.ModelError, match=message) as raised:
        ask()
    assert raised.value.cost_usd == pytest.approx(budget.spent_usd())
    assert raised.value.cost_usd > 0


@pytest.mark.parametrize("body", [answer(model="claude-opus-5-5"), {"model": MODEL}, ["not an object"]])
def test_an_unreadable_reply_keeps_the_worst_case_counted(api, body):
    api(body)
    with pytest.raises(llm.ModelError, match="could not be read"):
        ask()
    assert budget.spent_usd() >= llm.worst_case_usd(MODEL, 100)


def test_an_extraction_through_the_app_never_stores_or_returns_the_key(api, monkeypatch):
    payload = record_quote(summit_payload(pdf.parse(sample("dev-05")))).content
    api(answer(payload, stop="tool_use"))
    monkeypatch.setattr(studio_app, "background", lambda target, *args: target(*args))
    client = TestClient(studio_app.app, base_url="http://127.0.0.1")
    account = client.post("/api/accounts", json={"name": "Summit"}).json()
    files = {"files": ("summit.pdf", sample("dev-05").read_bytes(), "application/pdf")}
    client.post(f"/api/accounts/{account['id']}/documents", files=files)
    response = client.post(f"/api/accounts/{account['id']}/extract", json={})
    assert response.json()["status"] == "done"
    assert response.json()["cost_usd"] > 0
    stored = "\n".join(store.db().iterdump())
    assert KEY not in stored and KEY not in response.text
    assert KEY.encode() not in budget.LEDGER.read_bytes()


# only this computer's own pages may use the server


@pytest.mark.parametrize("origin", ["https://example.com", "null", "http://127.0.0.1.example.com"])
def test_another_website_cannot_change_anything(client, origin):
    response = client.post("/api/accounts", json={"name": "x"}, headers={"Origin": origin})
    assert response.status_code == 403
    assert store.rows("SELECT id FROM accounts") == []


@pytest.mark.parametrize("origin", ["http://127.0.0.1:5173", "http://localhost:5173"])
def test_the_apps_own_page_can(client, origin):
    assert client.post("/api/accounts", json={"name": "x"}, headers={"Origin": origin}).status_code == 200


def test_another_host_name_is_refused():
    assert TestClient(studio_app.app, base_url="http://rebound.example.com").get("/api/accounts").status_code == 400


def test_an_extract_replay_without_a_key_is_a_503_and_records_nothing(client):
    assert client.post("/api/regressions/replay", json={"mode": "extract"}).status_code == 503
    assert store.rows("SELECT id FROM replays") == []


def test_a_key_hidden_by_json_escapes_is_still_thrown_away(monkeypatch, api_key):
    escaped = "".join(f"\\u{ord(char):04x}" for char in KEY)
    body = json.dumps(answer([{"type": "text", "text": "HERE"}])).replace("HERE", escaped)
    monkeypatch.setattr(httpx, "post", lambda url, **_: httpx.Response(200, content=body.encode()))
    assert KEY not in body
    with pytest.raises(llm.ModelError, match="contained the API key"):
        ask()


def test_the_reservation_covers_a_reply_whose_input_was_all_cached():
    assert llm.worst_case_usd(MODEL, 500) >= llm.cost_usd(MODEL, 0, 500 + llm.OVERHEAD_TOKENS, llm.MAX_OUTPUT_TOKENS)


def test_a_reply_that_cost_more_than_reserved_is_counted_and_not_used(api):
    api(answer(tokens=(10_000_000, 100)))
    with pytest.raises(llm.ModelError, match="more than was reserved") as raised:
        ask()
    assert raised.value.cost_usd == pytest.approx(budget.spent_usd())


def test_a_slow_answer_is_cut_at_the_time_limit(monkeypatch, api_key):
    def slow(url, **_):
        time.sleep(1.5)
        return httpx.Response(200, json=answer())

    monkeypatch.setattr(httpx, "post", slow)
    started = time.monotonic()
    with pytest.raises(llm.ModelError, match="interrupted"):
        llm.call(MODEL, "system", [], QUOTE_TOOL, timeout=0.3)
    assert time.monotonic() - started < 1.0
    assert budget.spent_usd() > 0


def test_an_expired_call_sends_nothing(api):
    sent = api(answer())
    with pytest.raises(llm.ModelError, match="time limit ran out"):
        llm.call(MODEL, "system", [], QUOTE_TOOL, timeout=0)
    assert sent == [] and budget.spent_usd() == 0


def pdf_file(width: float, height: float) -> bytes:
    document, out = pypdfium2.PdfDocument.new(), io.BytesIO()
    document.new_page(width, height)
    document.save(out)
    return out.getvalue()


def upload(*files: bytes):
    client = TestClient(studio_app.app, base_url="http://127.0.0.1")
    account = client.post("/api/accounts", json={"name": "Uploads"}).json()
    parts = [("files", (f"{index}.pdf", data, "application/pdf")) for index, data in enumerate(files)]
    return client.post(f"/api/accounts/{account['id']}/documents", files=parts)


def test_a_page_too_large_to_show_is_refused_and_never_rendered():
    document = upload(pdf_file(100_000, 100_000)).json()[0]
    assert "larger than this app can show" in document["problem"]
    assert document["page_count"] == 0


def test_a_document_with_too_much_text_is_refused(monkeypatch):
    monkeypatch.setattr(pdf, "MAX_CHARS", 100)
    document = upload(sample("dev-05").read_bytes()).json()[0]
    assert "more text than this app reads" in document["problem"]


def test_more_than_four_files_at_once_are_refused():
    assert upload(*[pdf_file(612, 792)] * 5).status_code == 400


def test_the_agent_never_reads_a_refused_document(monkeypatch):
    monkeypatch.setattr(pdf, "MAX_PAGES", 1)
    document = upload(sample("dev-05").read_bytes(), sample("dev-04").read_bytes()).json()
    tools = AccountTools(store.get("SELECT account_id FROM documents WHERE id = ?", document[0]["id"])["account_id"])
    refused = [d for d in document if d["problem"]]
    assert refused
    for item in refused:
        with pytest.raises(ToolError, match="cannot be read"):
            tools.read_page(item["id"], 1)
    stored = store.rows("SELECT sha256 FROM documents")
    assert len({row["sha256"] for row in stored}) == len(stored)
