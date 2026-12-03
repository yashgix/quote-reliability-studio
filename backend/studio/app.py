"""HTTP API for the local web app. Model work runs in background threads and the UI polls for progress."""

import json
import tempfile
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import actions, agent, budget, llm, reader, store, views
from .pdf import render_png
from .review import add_document, parsed, run_extraction, start_run

SELECTION = store.ROOT / "data/model_selection.json"
DEFAULT_SELECTION = {
    "extraction": "claude-haiku-5-5",
    "verification": "claude-sonnet-5-5",  # the second reader
    "investigation": "claude-opus-5-5",
}
PAGES = store.ROOT / "data/pages"

MAX_UPLOAD_BYTES = 20_000_000


def reconcile_interrupted() -> None:
    """Jobs run in this process's threads; any still marked running after a restart were cut off."""
    store.db().execute(
        "UPDATE runs SET status = 'failed', error = 'Interrupted by a server restart.', finished_at = ? "
        "WHERE status = 'running'",
        (store.now(),),
    )
    store.db().execute(
        "UPDATE investigations SET status = 'failed', error = 'Interrupted by a server restart.' "
        "WHERE status IN ('running', 'cancelling')"
    )


@asynccontextmanager
async def lifespan(_: FastAPI):
    reconcile_interrupted()
    reader.configure(selection().get("verification"))  # off when no model is selected for it
    yield


app = FastAPI(title="Quote Reliability Studio", lifespan=lifespan)


MAX_FILES = 4
MAX_BODY_BYTES = MAX_UPLOAD_BYTES * MAX_FILES


class BodyLimit:
    """Refuses a request body over MAX_BODY_BYTES, counted as it streams in, so a missing or false Content-Length
    cannot get a large upload past the multipart parser."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.inner(scope, receive, send)
        declared = dict(scope.get("headers") or []).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > MAX_BODY_BYTES:
            return await too_large(scope, receive, send)
        seen = 0

        async def counted():
            nonlocal seen
            message = await receive()
            seen += len(message.get("body", b""))
            if seen > MAX_BODY_BYTES:
                raise HTTPException(413, "Upload too large (at most four files of 20 MB).")
            return message

        return await self.inner(scope, counted, send)


async def too_large(scope, receive, send):
    response = JSONResponse({"detail": "Upload too large (at most four files of 20 MB)."}, status_code=413)
    await response(scope, receive, send)


app.add_middleware(BodyLimit)

LOCAL_HOSTS = ["127.0.0.1", "localhost"]


class OwnPagesOnly:
    """The server spends from your API key, so a request that changes anything must not come from another website."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] not in ("GET", "HEAD"):
            origin = dict(scope.get("headers") or []).get(b"origin")
            if origin is not None and urlsplit(origin.decode("latin-1")).hostname not in LOCAL_HOSTS:
                response = JSONResponse({"detail": "Requests from other websites are refused."}, status_code=403)
                return await response(scope, receive, send)
        return await self.inner(scope, receive, send)


app.add_middleware(OwnPagesOnly)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=LOCAL_HOSTS)  # also stops DNS rebinding


@app.exception_handler(actions.ActionError)
def action_error(_: Request, exc: actions.ActionError) -> JSONResponse:
    return JSONResponse({"detail": exc.detail}, status_code=exc.code)


def selection() -> dict:
    return json.loads(SELECTION.read_text())["selected"] if SELECTION.exists() else DEFAULT_SELECTION


def background(target, *args) -> None:
    threading.Thread(target=target, args=args, daemon=True).start()


def found(row: dict | None, what: str) -> dict:
    if row is None:
        raise HTTPException(404, f"No such {what}.")
    return row


class NewAccount(BaseModel):
    name: str


class ExtractRequest(BaseModel):
    model: str | None = None


class DecisionRequest(BaseModel):
    action: str
    value_text: str | None = None
    line_id: str | None = None
    note: str | None = None


class InvestigationRequest(BaseModel):
    account_id: int
    value_id: int | None = None
    complaint: str | None = None
    model: str | None = None
    simulated: bool = False


class Note(BaseModel):
    note: str | None = None


class Approval(Note):
    confirm_question_value_id: int | None = None  # needed when the agent restated the question as another value


class ReplayRequest(BaseModel):
    mode: str
    ids: list[int] | None = None


def ready() -> None:
    if problem := llm.problem():
        raise HTTPException(503, problem)


def model_access() -> dict:
    problem = llm.problem()
    try:
        total, per_run = budget.cap_usd(budget.TOTAL_CAP), budget.cap_usd(budget.RUN_CAP)
    except budget.OverBudget:
        total, per_run = 0.0, 0.0
    return {
        "ok": problem is None,
        "problem": problem,
        "spent_usd": round(budget.spent_usd(), 4),
        "total_cap_usd": total,
        "run_cap_usd": per_run,
    }


@app.get("/api/health")
def health() -> dict:
    chosen = selection()
    return {
        "model_access": model_access(),
        "agent": {
            "max_tool_calls": agent.Limits.max_tool_calls,
            "max_turns": agent.Limits.max_turns,
            "deadline_s": agent.Limits.deadline_s,
            "cost_caps_usd": agent.COST_CAPS,
            "tools": [t["name"] for t in llm.TOOLS if t["name"] not in ("record_quote", "record_readings")],
        },
        "models": [
            {
                "id": model,
                "label": llm.LABELS[model],
                "input_usd_per_mtok": price[0],
                "output_usd_per_mtok": price[1],
                "selected_for": [task for task, chosen_model in chosen.items() if chosen_model == model],
            }
            for model, price in llm.PRICES.items()
        ],
    }


@app.get("/api/accounts")
def list_accounts() -> list[dict]:
    return [views.account_out(a) for a in store.rows("SELECT * FROM accounts ORDER BY id DESC")]


@app.post("/api/accounts")
def create_account(body: NewAccount) -> dict:
    if not body.name.strip():
        raise HTTPException(400, "An account needs a name.")
    account_id = store.insert("accounts", name=body.name.strip(), origin="upload", created_at=store.now())
    return views.account_out(store.get("SELECT * FROM accounts WHERE id = ?", account_id))


@app.get("/api/accounts/{account_id}")
def get_account(account_id: int) -> dict:
    return views.account_out(found(store.one("SELECT * FROM accounts WHERE id = ?", account_id), "account"))


@app.post("/api/accounts/{account_id}/documents")
def upload(account_id: int, files: list[UploadFile]) -> list[dict]:
    found(store.one("SELECT * FROM accounts WHERE id = ?", account_id), "account")
    if len(files) > MAX_FILES:
        raise HTTPException(400, f"Upload at most {MAX_FILES} files at a time.")
    for file in files:
        if not (file.filename or "").lower().endswith(".pdf"):
            raise HTTPException(400, f"{file.filename} is not a PDF.")
        data = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(400, f"{file.filename} is larger than {MAX_UPLOAD_BYTES // 1_000_000} MB.")
        with tempfile.NamedTemporaryFile(suffix=".pdf") as tmp:
            tmp.write(data)
            tmp.flush()
            add_document(account_id, Path(tmp.name), file.filename or "upload.pdf", "upload")
    return views.documents_out(account_id)


@app.get("/api/documents/{document_id}/pages/{page}.png")
def page_image(document_id: int, page: int) -> Response:
    doc = found(store.one("SELECT * FROM documents WHERE id = ?", document_id), "document")
    if not 1 <= page <= doc["page_count"]:
        raise HTTPException(404, "No such page.")
    cached = PAGES / f"{doc['sha256']}-{page}.png"
    if not cached.exists():
        PAGES.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(render_png(Path(doc["path"]), page))
    return Response(cached.read_bytes(), media_type="image/png", headers={"Cache-Control": "max-age=86400"})


@app.get("/api/documents/{document_id}/lines")
def page_lines(document_id: int, page: int) -> list[dict]:
    doc = found(store.one("SELECT * FROM documents WHERE id = ?", document_id), "document")
    if not doc["text_ok"] or not 1 <= page <= doc["page_count"]:
        return []
    return [
        {"id": line.id, "page": page, "text": line.text, "bbox": list(line.bbox)}
        for line in parsed(doc).pages[page - 1].lines
    ]


@app.post("/api/accounts/{account_id}/extract")
def extract(account_id: int, body: ExtractRequest) -> dict:
    found(store.one("SELECT * FROM accounts WHERE id = ?", account_id), "account")
    if store.one("SELECT id FROM runs WHERE account_id = ? AND status = 'running'", account_id):
        raise HTTPException(409, "An extraction is already running for this account.")
    if not store.one("SELECT id FROM documents WHERE account_id = ? AND text_ok = 1", account_id):
        raise HTTPException(400, "Upload at least one readable PDF first.")
    model = body.model or selection()["extraction"]
    if model not in llm.PRICES:
        raise HTTPException(400, "Unknown model.")
    ready()
    run_id = start_run(account_id, model)
    background(safe_extraction, run_id)
    return views.run_out(store.get("SELECT * FROM runs WHERE id = ?", run_id))


def safe_extraction(run_id: int) -> None:
    try:
        run_extraction(run_id)
    except Exception as exc:  # a background thread has no caller; the run row carries the failure
        store.update(
            "runs",
            run_id,
            status="failed",
            error=f"Unexpected error: {type(exc).__name__}: {exc}",
            finished_at=store.now(),
        )


@app.get("/api/accounts/{account_id}/complaints")
def sample_complaints(account_id: int) -> list[dict]:
    """Simulated broker complaints seeded for synthetic accounts (always labelled as simulated in the UI)."""
    return store.rows("SELECT id, text FROM sample_complaints WHERE account_id = ? ORDER BY id", account_id)


@app.get("/api/runs/{run_id}")
def get_run(run_id: int) -> dict:
    return views.run_out(found(store.one("SELECT * FROM runs WHERE id = ?", run_id), "run"))


@app.get("/api/accounts/{account_id}/runs")
def account_runs(account_id: int) -> list[dict]:
    found(store.one("SELECT * FROM accounts WHERE id = ?", account_id), "account")
    return [
        views.run_out(r) for r in store.rows("SELECT * FROM runs WHERE account_id = ? ORDER BY id DESC", account_id)
    ]


@app.get("/api/accounts/{account_id}/values")
def account_values(account_id: int) -> list[dict]:
    run = views.latest_run(account_id, done_only=True)
    if not run:
        return []
    return [
        views.value_out(v) for v in store.rows("SELECT * FROM field_values WHERE run_id = ? ORDER BY id", run["id"])
    ]


@app.post("/api/values/{value_id}/decision")
def decision(value_id: int, body: DecisionRequest) -> dict:
    result = actions.decide(value_id, body.action, body.value_text, body.line_id, body.note)
    return (views.decision_out(result["decision"]) or {}) | {
        "regression_case": views.case_out(result["case"]) if result["case"] else None
    }


@app.post("/api/investigations", response_model=None)
def new_investigation(body: InvestigationRequest) -> dict | JSONResponse:
    found(store.one("SELECT * FROM accounts WHERE id = ?", body.account_id), "account")
    complaint = (body.complaint or "").strip() or None
    if not (body.value_id or complaint):
        raise HTTPException(400, "Give a flagged value, a complaint, or a complaint with the value it is about.")
    value = store.one(
        "SELECT v.run_id FROM field_values v JOIN runs r ON r.id = v.run_id WHERE v.id = ? AND r.account_id = ?",
        body.value_id,
        body.account_id,
    )
    if body.value_id and not value:
        raise HTTPException(400, "That value does not belong to this account.")
    done = views.latest_run(body.account_id, done_only=True)
    if not done:
        raise HTTPException(400, "Run an extraction for this account first.")
    if value and value["run_id"] != done["id"]:
        raise HTTPException(409, f"That value is from extraction run {value['run_id']}; run {done['id']} replaced it.")
    binding = agent.binding_for(body.account_id, body.value_id, complaint)
    if binding.kind == "ambiguous":
        return JSONResponse(
            {
                "detail": "The complaint names several recorded values. Choose the one it is about.",
                "candidates": binding.candidates,
            },
            status_code=409,
        )
    ready()
    model = body.model or selection()["investigation"]
    if model not in llm.PRICES:
        raise HTTPException(400, "Unknown model.")
    inv_id = agent.start(body.account_id, model, body.value_id, complaint, body.simulated, binding)
    background(safe_investigation, inv_id)
    return views.investigation_out(store.get("SELECT * FROM investigations WHERE id = ?", inv_id))


def safe_investigation(inv_id: int) -> None:
    try:
        agent.Investigation(inv_id).run()
    except Exception as exc:  # the investigation row carries the failure
        store.update("investigations", inv_id, status="failed", error=f"Unexpected error: {type(exc).__name__}: {exc}")


@app.get("/api/investigations")
def list_investigations(account_id: int | None = None) -> list[dict]:
    sql = "SELECT * FROM investigations" + (" WHERE account_id = ?" if account_id else "") + " ORDER BY id DESC"
    return [views.investigation_out(i) for i in store.rows(sql, *([account_id] if account_id else []))]


@app.get("/api/investigations/{inv_id}")
def get_investigation(inv_id: int) -> dict:
    return views.investigation_out(
        found(store.one("SELECT * FROM investigations WHERE id = ?", inv_id), "investigation")
    )


@app.post("/api/investigations/{inv_id}/cancel")
def cancel(inv_id: int) -> dict:
    inv = found(store.one("SELECT * FROM investigations WHERE id = ?", inv_id), "investigation")
    if inv["status"] == "running":
        store.update("investigations", inv_id, status="cancelling")
    return get_investigation(inv_id)


@app.post("/api/investigations/{inv_id}/approve")
def approve(inv_id: int, body: Approval) -> dict:
    result = actions.approve_investigation(inv_id, body.note, body.confirm_question_value_id)
    return {
        "investigation": get_investigation(inv_id),
        "decision": views.decision_out(result["decision"]),
        "regression_case": views.case_out(result["case"]) if result["case"] else None,
    }


@app.post("/api/investigations/{inv_id}/reject")
def reject(inv_id: int, body: Note) -> dict:
    inv = found(store.one("SELECT * FROM investigations WHERE id = ?", inv_id), "investigation")
    if inv["review"] != "pending":
        raise HTTPException(409, "This investigation was already reviewed.")
    if inv["status"] in ("running", "cancelling"):
        raise HTTPException(409, "This investigation is still running. Cancel it, then reject it.")
    store.update("investigations", inv_id, review="rejected", review_note=body.note, reviewed_at=store.now())
    return get_investigation(inv_id)


@app.get("/api/regressions")
def regressions() -> list[dict]:
    return [views.case_out(c) for c in store.rows("SELECT * FROM regression_cases ORDER BY id DESC")]


@app.post("/api/regressions/replay")
def replay(body: ReplayRequest) -> list[dict]:
    if body.mode not in ("checks", "extract"):
        raise HTTPException(400, "mode is checks or extract")
    if body.mode == "extract":
        ready()
    ids = body.ids or [c["id"] for c in store.rows("SELECT id FROM regression_cases ORDER BY id")]
    model = selection()["extraction"]
    return [views.replay_out(actions.replay(case_id, body.mode, model)) for case_id in ids]


@app.get("/api/evals")
def evals() -> list[dict]:
    return [views.eval_out(r) for r in store.rows("SELECT * FROM eval_runs ORDER BY id DESC")]


@app.get("/api/evals/{eval_id}")
def get_eval(eval_id: int) -> dict:
    return views.eval_out(found(store.one("SELECT * FROM eval_runs WHERE id = ?", eval_id), "evaluation"))
