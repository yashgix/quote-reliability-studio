"""Shared helpers for the evaluation scripts: load packets, build accounts, score against ground truth, save results.

Every evaluation gets its own folder under data/evals/ (database and uploaded copies of the PDFs). Its result is
written to evals/results/<name>-<time>.json, never over an earlier one, and shown on the Evaluate page.
"""

import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from studio import store  # noqa: E402
from studio.checks import FIELDS, normalize  # noqa: E402
from studio.money import parse_cents  # noqa: E402
from studio.review import add_document, option_cents, outputs, parsed  # noqa: E402

APP_DB = store.DB_PATH
SAMPLES = ROOT / "samples/dev"
STAMP = f"{time.strftime('%Y%m%d-%H%M%S')}-{os.getpid()}"


def commit() -> str:
    """The commit, marked -dirty if code that affects results (backend, prompts, evals) has local changes."""
    sha = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout
    dirty = subprocess.run(
        ["git", "status", "--porcelain", "--", "backend", "evals", ":!evals/results"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    ).stdout
    return sha.strip() + ("-dirty" if dirty.strip() else "") if sha.strip() else "unversioned"


COMMIT = commit()  # read at start: a run can take many minutes, and the checkout may move meanwhile


def use_eval_db(name: str) -> Path:
    folder = ROOT / "data/evals" / f"{name}-{STAMP}"
    folder.mkdir(parents=True, exist_ok=True)
    store.use(folder / "db.sqlite")
    return folder


def packets(folder: Path) -> list[tuple[Path, dict]]:
    return [(p, json.loads((p / "truth.json").read_text())) for p in sorted(folder.iterdir()) if p.is_dir()]


def make_account(packet: Path, truth: dict) -> tuple[int, dict[str, int]]:
    """An account with the packet's PDFs; returns its id and {filename: document id}."""
    account_id = store.insert("accounts", name=f"eval {truth['packet_id']}", origin="synthetic", created_at=store.now())
    ids = {pdf.name: add_document(account_id, pdf, pdf.name, "synthetic") for pdf in sorted(packet.glob("*.pdf"))}
    return account_id, ids


def extracted(run_id: int, doc_id: int) -> dict[tuple[str, str], dict] | None:
    """{(normalized option, field): {cents, line_id, quote, status}} for one document, or None if extraction failed."""
    out = outputs(run_id).get(doc_id)
    if out is None:
        return None
    pdf = parsed(store.get("SELECT * FROM documents WHERE id = ?", doc_id))
    statuses = {
        (normalize(r["option_name"]), r["field"]): r["status"]
        for r in store.rows(
            "SELECT option_name, field, status FROM field_values WHERE run_id = ? AND document_id = ?", run_id, doc_id
        )
    }
    found = {}
    for option in out.options:
        cents = option_cents(option, pdf)  # the same fee rule as the app, read from the printed page
        for field in FIELDS:
            cited = getattr(option, field)
            direct = cited.value_text is not None
            key = (normalize(option.option_name), field)
            found[key] = {
                "cents": cents[field] if field in cents else parse_cents(cited.value_text),
                "line_id": cited.line_id if direct else None,
                "quote": cited.quote if direct else None,
                "value_text": cited.value_text,
                "option_name": option.option_name,
                "status": statuses.get(key),
            }
    return found


def score_document(run_id: int, doc_id: int, doc_truth: dict) -> list[dict]:
    """One row per truth field, plus one row per invented option. `outcome` is one of: correct, wrong_value,
    missed, abstained_correctly (empty where the truth is a conflict or on an unreadable page), extraction_failed,
    option_missing, invented_option."""
    found = extracted(run_id, doc_id)
    unreadable = set(doc_truth.get("pages_without_text", []))
    truth_options = {normalize(o["option_name"]) for o in doc_truth["options"]}
    rows = []
    for option in doc_truth["options"]:
        key_option = normalize(option["option_name"])
        for field in FIELDS:
            truth = option["fields"][field]
            empty_is_right = truth.get("cents") is None or truth.get("page") in unreadable
            expected = None if empty_is_right else truth["cents"]
            got = (found or {}).get((key_option, field), {})
            cents = got.get("cents")
            if found is None:
                outcome = "extraction_failed"
            elif not any(key[0] == key_option for key in found):
                outcome = "option_missing"  # never a correct abstention
            elif empty_is_right:
                outcome = "abstained_correctly" if cents is None else "wrong_value"
            elif cents is None:
                outcome = "missed"
            else:
                outcome = "correct" if cents == expected else "wrong_value"
            rows.append(
                {
                    "document": doc_truth["file"],
                    "superseded": bool(doc_truth.get("superseded")),
                    "option": key_option,
                    "field": field,
                    "expected": expected,
                    "got": cents,
                    "outcome": outcome,
                    "correct": outcome in ("correct", "abstained_correctly"),
                    "status": got.get("status"),
                    "evidence_page_ok": outcome == "correct"
                    and bool(got.get("line_id"))
                    and str(got["line_id"]).startswith(f"p{truth.get('page')}L"),
                    "conflict": "conflict" in truth,
                    "unreadable": truth.get("page") in unreadable,
                }
            )
    for key_option in sorted({o for o, _ in (found or {})} - truth_options):
        rows.append(
            {
                "document": doc_truth["file"],
                "option": key_option,
                "field": None,
                "outcome": "invented_option",
                "correct": False,
            }
        )
    return rows


def inputs_hash(folder: Path) -> dict:
    """Hashes of what a run read: the packets (PDFs and truth files) and the prompts."""
    digest = hashlib.sha256()
    for path in sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix in (".pdf", ".json")):
        digest.update(path.relative_to(folder).as_posix().encode() + b"\0" + path.read_bytes())
    prompts = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()[:12] for p in sorted((ROOT / "backend/prompts").glob("*.md"))
    }
    return {"packets": digest.hexdigest()[:16], "prompts": prompts}


def save_eval(
    kind: str, name: str, split: str, summary: dict, rows: list[dict], notes: str, inputs: dict | None = None
) -> int:
    """Write the result to evals/results/<name>-<time>.json and to the app database."""
    results = ROOT / "evals/results"
    results.mkdir(parents=True, exist_ok=True)
    summary = {**summary, "inputs": inputs or {}}
    record = {  # the commit is the one read when this script started (COMMIT), not when it ends
        "inputs": inputs or {},
        "kind": kind,
        "name": name,
        "data_split": split,
        "commit": COMMIT,
        "created_at": store.now(),
        "summary": summary,
        "rows": rows,
        "notes": notes,
    }
    (results / f"{name}-{STAMP}.json").write_text(json.dumps(record, indent=1) + "\n")
    store.use(APP_DB)
    return store.insert(
        "eval_runs",
        kind=kind,
        name=name,
        data_split=split,
        commit_sha=record["commit"],
        created_at=record["created_at"],
        summary=summary,
        rows=rows,
        notes=notes,
    )
