"""Database rows to the JSON shapes the frontend reads (frontend/src/api.ts)."""

import json
from pathlib import Path

from . import store
from .checks import value_words
from .pdf import page_of
from .review import doc_views, outputs, parsed


def latest_run(account_id: int, done_only: bool = False) -> dict | None:
    sql = "SELECT * FROM runs WHERE account_id = ?" + (" AND status = 'done'" if done_only else "")
    return store.one(sql + " ORDER BY id DESC LIMIT 1", account_id)


def run_out(run: dict) -> dict:
    return {
        k: run[k]
        for k in (
            "id",
            "account_id",
            "model",
            "prompt_version",
            "status",
            "error",
            "latency_ms",
            "started_at",
            "finished_at",
        )
    } | {"cost_usd": round(run["cost_usd"], 6), "recorded": bool(run["recorded"])}


def documents_out(account_id: int) -> list[dict]:
    docs = store.rows("SELECT * FROM documents WHERE account_id = ? ORDER BY id", account_id)
    run = latest_run(account_id, done_only=True)
    outs = outputs(run["id"]) if run else {}
    views = doc_views(account_id, outs) if outs else {}
    by_name = {d["filename"]: d["id"] for d in docs}
    listed = []
    for doc in docs:
        out, view = outs.get(doc["id"]), views.get(doc["id"])
        newer = view.newer_version if view else None
        listed.append(
            {
                "id": doc["id"],
                "filename": doc["filename"],
                "page_count": doc["page_count"],
                "origin": doc["origin"],
                "text_ok": bool(doc["text_ok"]),
                "problem": doc["problem"],
                "pages": doc["pages"],
                "carrier": out.carrier.value_text if out else None,
                "quote_number": out.quote_number.value_text if out else None,
                "version_date": out.version_date.value_text if out else None,
                "superseded_by": next((i for name, i in by_name.items() if newer and f"({name})" in newer), None),
                "identity": view.identity.to_dict() if view and view.identity else None,
            }
        )
    return listed


def account_out(account: dict) -> dict:
    run = latest_run(account["id"])
    done = latest_run(account["id"], done_only=True)
    counts = value_counts(account["id"], done) if done else None
    return {
        **account,
        **names(account, done),
        "documents": documents_out(account["id"]),
        "latest_run": run_out(run) if run else None,
        "latest_done_run": run_out(done) if done else None,
        "open_flags": counts["current"]["open"] + counts["superseded"]["open"] if counts else 0,
        "open_flags_current": counts["current"]["open"] if counts else 0,
        "counts": counts,
    }


def superseded_documents(account_id: int, run_id: int) -> set[int]:
    """Documents of the run that a newer version of the same quote replaces."""
    return {doc_id for doc_id, view in doc_views(account_id, outputs(run_id)).items() if view.newer_version}


def newer_document(value: dict) -> int | None:
    """The newest revision of the value's document, when the run's version links establish one."""
    run = store.get("SELECT account_id FROM runs WHERE id = ?", value["run_id"])
    view = doc_views(run["account_id"], outputs(value["run_id"])).get(value["document_id"])
    if view is None or not view.newer_version:
        return None
    docs = store.rows("SELECT id, filename FROM documents WHERE account_id = ?", run["account_id"])
    named = [d["id"] for d in docs if f"({d['filename']})" in view.newer_version]
    return named[0] if len(named) == 1 else None


COUNTED = ("values", "verified", "discrepancy", "needs_review", "missing", "decided", "open")


def value_counts(account_id: int, run: dict) -> dict:
    """Value counts of a done run, split between current documents and superseded versions."""
    old = superseded_documents(account_id, run["id"])
    counts = {scope: dict.fromkeys(COUNTED, 0) for scope in ("current", "superseded")}
    for row in store.rows(
        "SELECT document_id, status, EXISTS (SELECT 1 FROM decisions d WHERE d.value_id = v.id) AS decided "
        "FROM field_values v WHERE run_id = ?",
        run["id"],
    ):
        scope = counts["superseded" if row["document_id"] in old else "current"]
        scope["values"] += 1
        scope[row["status"]] += 1
        scope["decided"] += row["decided"]
        scope["open"] += row["status"] in ("discrepancy", "needs_review") and not row["decided"]
    return counts


SAMPLES = Path(__file__).resolve().parents[2] / "samples"


def names(account: dict, done: dict | None) -> dict:
    """A human title (the carriers the latest extraction read) and a one-line description (the
    sample's own description for seeded accounts). The stored name stays the key."""
    carriers: dict[str, str] = {}  # by name without case and spacing: the first printed form
    for row in (
        store.rows("SELECT output_json FROM extractions WHERE run_id = ? ORDER BY id", done["id"]) if done else []
    ):
        carrier = ((row["output"] or {}).get("carrier") or {}).get("value_text")
        if carrier:
            carriers.setdefault(" ".join(carrier.lower().split()), carrier)
    seed = account["name"].rsplit(" ", 1)[-1]
    truth = SAMPLES / "dev" / seed / "truth.json"
    description = None
    if account["origin"] == "synthetic" and truth.exists():
        text = json.loads(truth.read_text()).get("description", "")
        description = text[:1].upper() + text[1:] if text else None
    return {"display_name": " & ".join(carriers.values()) or None, "description": description}


def verification(checks: list[dict]) -> dict | None:
    """The second reader's part in a value's checks, for display."""
    note = next((c for c in checks if c["name"] == "second_reader"), None)
    if note is None:
        return None
    placed = [c for c in checks if c["name"] == "option_matches" and c["detail"].startswith("The second reader")]
    if any(c["passed"] is False for c in placed):
        result = "disagrees"
    elif note["passed"]:
        result = "agrees"
    else:
        result = "unclear"
    return {"method": "second_model_read", "result": result, "reason": note["detail"]}


def evidence(document_id: int, line_id: str | None, quote: str | None, cents: int | None) -> dict | None:
    if not line_id or page_of(line_id) is None:
        return None
    doc = store.one("SELECT * FROM documents WHERE id = ?", document_id)
    line = parsed(doc).line(line_id) if doc and doc["text_ok"] else None
    box = line.bbox if line else None
    words = value_words(line, cents) if line and cents is not None else []
    if words:
        box = (
            min(w.x0 for w in words),
            min(w.top for w in words),
            max(w.x1 for w in words),
            max(w.bottom for w in words),
        )
    return {
        "document_id": document_id,
        "page": page_of(line_id),
        "line_id": line_id,
        "quote": quote or (line.text if line else ""),
        "bbox": list(box) if box else None,
        "line_bbox": list(line.bbox) if line else None,
    }


def decision_out(decision: dict | None) -> dict | None:
    if decision is None:
        return None
    value = store.get("SELECT document_id FROM field_values WHERE id = ?", decision["value_id"])
    return {
        k: decision[k]
        for k in ("id", "value_id", "action", "value_text", "value_cents", "note", "investigation_id", "created_at")
    } | {"evidence": evidence(value["document_id"], decision["line_id"], decision["quote"], decision["value_cents"])}


def value_out(value: dict) -> dict:
    decision = store.one("SELECT * FROM decisions WHERE value_id = ? ORDER BY id DESC LIMIT 1", value["id"])
    return {
        k: value[k]
        for k in (
            "id",
            "run_id",
            "document_id",
            "option_name",
            "field",
            "value_text",
            "value_cents",
            "status",
            "checks",
            "label",
            "note",
        )
    } | {
        "evidence": evidence(value["document_id"], value["line_id"], value["quote"], value["value_cents"]),
        "parts": value["parts"],
        "decision": decision_out(decision),
        "verification": verification(value["checks"]),
        "investigation": latest_investigation(value["id"]),
        "current": is_current(value),
    }


def is_current(value: dict) -> bool:
    """Whether the value belongs to its account's latest done extraction (older runs' values cannot be decided)."""
    run = store.get("SELECT account_id FROM runs WHERE id = ?", value["run_id"])
    latest = latest_run(run["account_id"], done_only=True)
    return latest is not None and latest["id"] == value["run_id"]


def latest_investigation(value_id: int) -> dict | None:
    """The newest investigation of this value, so the UI opens it instead of paying for another."""
    row = store.one(
        "SELECT id, status, verdict, review FROM investigations WHERE value_id = ? ORDER BY id DESC LIMIT 1", value_id
    )
    return dict(row) if row else None


def investigation_out(inv: dict) -> dict:
    finding = inv["finding"] or {}
    evidence_out = [evidence(e["document_id"], e["line_id"], e["quote"], None) for e in finding.get("evidence", [])]
    return {
        k: inv[k]
        for k in (
            "id",
            "account_id",
            "value_id",
            "complaint",
            "model",
            "status",
            "error",
            "verdict",
            "explanation",
            "review",
            "review_note",
            "cost_usd",
            "turns",
            "tool_calls",
            "latency_ms",
            "stop_reason",
            "trace",
            "created_at",
        )
    } | {
        "simulated": bool(inv["simulated"]),
        "proposal_verified": bool(inv["proposal_verified"]),
        "proposal_checks": inv["proposal_checks"] or [],
        "proposed_value_text": finding.get("proposed_value_text"),
        "proposed_field": finding.get("field"),
        "proposed_option": finding.get("option_name"),
        "proposed_document_id": (finding.get("checked_on") or [finding.get("document_id")])[0],
        "evidence": [e for e in evidence_out if e],
        "subject": subject(inv["value_id"]),
        "binding": inv["binding"] or ("flagged" if inv["value_id"] else "none"),  # some stored rows have none
        "binding_candidates": inv["binding_candidates"] or [],
        "binding_note": inv["binding_note"],
    }


def subject(value_id: int | None) -> dict | None:
    """The questioned value as it was stored, even when a later extraction has replaced it."""
    value = store.one("SELECT * FROM field_values WHERE id = ?", value_id) if value_id else None
    return value_out(value) if value else None


def case_out(case: dict) -> dict:
    replays = store.rows("SELECT * FROM replays WHERE case_id = ? ORDER BY id DESC", case["id"])
    key = scenario_key(case)
    return {
        k: case[k]
        for k in (
            "id",
            "account_id",
            "document_id",
            "option_name",
            "field",
            "expected_cents",
            "investigation_id",
            "decision_id",
            "title",
            "created_at",
        )
    } | {
        "original": case["original"],
        "expected_page": page_of(case["expected_line_id"]) if case["expected_line_id"] else None,
        "last_result": replay_out(replays[0]) if replays else None,
        "replays": [replay_out(r) for r in replays],
        "scenario_key": key,
        "scenario_case_ids": [
            c["id"]
            for c in store.rows(
                "SELECT * FROM regression_cases WHERE account_id = ? AND document_id = ? ORDER BY id",
                case["account_id"],
                case["document_id"],
            )
            if scenario_key(c) == key
        ],
    }


def scenario_key(case: dict) -> str:
    """Cases with the same key test the same thing: one account, document, option, field and expected value."""
    parts = ("account_id", "document_id", "option_name", "field", "expected_cents")
    return ":".join(str(case[k]) for k in parts)


def replay_out(replay: dict) -> dict:
    return {
        "id": replay["id"],
        "case_id": replay["case_id"],
        "mode": replay["mode"],
        "passed": bool(replay["passed"]),
        "detail": replay["detail"],
        "cost_usd": replay["cost_usd"],
        "at": replay["at"],
    }


def eval_out(run: dict) -> dict:
    """A stored result never changes; later notes (a correction, a cause found afterwards) are annotations."""
    annotations = store.rows(
        "SELECT kind, text, created_at FROM eval_annotations WHERE eval_id = ? ORDER BY id", run["id"]
    )
    return {k: run[k] for k in ("id", "kind", "name", "data_split", "created_at", "summary", "rows", "notes")} | {
        "commit": run["commit_sha"],
        "annotations": annotations,
    }
