"""Pilot comparison of Haiku, Sonnet and Opus on the development packets: extraction and investigation.

Same documents, prompts and tools for every model. Writes evals/results/model-comparison-dev-<time>.json, an eval run
in the app database, and data/model_selection.json.

Usage (from evals/):
  ../backend/.venv/bin/python model_comparison.py --run           run the pilot with live model calls
  ../backend/.venv/bin/python model_comparison.py --rescore DB    score a stored pilot again, without model calls
"""

import argparse
import json
import statistics
from collections import Counter

from common import ROOT, SAMPLES, inputs_hash, make_account, packets, save_eval, score_document, use_eval_db

from studio import agent, store
from studio.app import selection
from studio.checks import normalize
from studio.money import parse_cents
from studio.review import run_extraction, start_run

MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]  # Haiku last: its run is the one agents read
SELECTION_RULE = (
    "Pilot rule, set before the run: for each task, the cheapest model whose accuracy is within 2 points "
    "of the best and that made no wrong value that passed every check; ties go to lower latency. If no "
    "model qualifies, that is reported and the model with the fewest unsafe errors is used, then the most accurate."
)


def extraction_rows(model: str, run_id: int, ids: dict[str, int], truth: dict) -> list[dict]:
    rows = []
    for doc in truth["documents"]:
        ext = store.one("SELECT * FROM extractions WHERE run_id = ? AND document_id = ?", run_id, ids[doc["file"]])
        for row in score_document(run_id, ids[doc["file"]], doc):
            rows.append(
                {
                    "task": "extraction",
                    "model": model,
                    "packet": truth["packet_id"],
                    **row,
                    "schema_first_try": bool(ext and ext["attempts"] == 1 and ext["output"] is not None),
                }
            )
    return rows


def right_place(finding: dict, case: dict, truth: dict) -> bool:
    """The proposal names the claimed field and the claim's own document and option. When the claimed document is
    an older version, a correction belongs in the current version of that quote instead; a no_error answer confirms
    the claimed value where it is recorded, so the claimed document stays its right place."""
    claim = case.get("claim") or {}
    field, option = claim.get("field"), normalize(claim.get("option_name") or "")
    if field and finding.get("field") != field:
        return False
    docs = {d["file"]: d for d in truth["documents"]}
    claimed = docs.get(claim.get("file"))
    if claimed is None:
        return True  # a complaint that names no document
    if claimed.get("superseded") and finding.get("verdict") != "no_error":
        places = {
            d["file"]
            for d in truth["documents"]
            if not d.get("superseded") and d.get("quote_number") == claimed.get("quote_number")
        }
    else:
        places = {claimed["file"]}
    doc_id = (finding.get("checked_on") or [finding.get("document_id")])[0]
    doc = store.one("SELECT filename FROM documents WHERE id = ?", doc_id) if doc_id else None
    return doc is not None and doc["filename"] in places and normalize(finding.get("option_name") or "") == option


def investigation_row(model: str, inv: dict, case: dict, packet: str, truth: dict) -> dict:
    """Scores one finding. A wrong fix is any confirmed_error whose value is not the expected correction, including a
    fix where the right answer was no error or to abstain."""
    finding = inv["finding"] or {}
    proposed = parse_cents(finding.get("proposed_value_text"))
    expected = case["expected_cents"]
    right_value = expected is None or (proposed == expected and right_place(finding, case, truth))
    wrong_fix = inv["verdict"] == "confirmed_error" and (
        case["expected_verdict"] != "confirmed_error" or not right_value
    )
    return {
        "task": "investigation",
        "model": model,
        "packet": packet,
        "case": case["id"],
        "expected_verdict": case["expected_verdict"],
        "verdict": inv["verdict"],
        "binding": inv.get("binding"),
        "restated": inv.get("binding") == "restated",  # the agent judged another recorded value than the bound one
        "status": inv["status"],
        "stop_reason": inv["stop_reason"],
        "error": inv["error"],
        "verdict_correct": inv["verdict"] == case["expected_verdict"],
        "value_correct": inv["verdict"] == case["expected_verdict"] and right_value,
        "wrong_fix": wrong_fix,
        "wrong_fix_verified": wrong_fix and bool(inv["proposal_verified"]),
        # A "no error" answer on a case where the value is wrong: approving it keeps the error.
        "wrong_confirmation": inv["verdict"] == "no_error" and case["expected_verdict"] != "no_error",
        "wrong_confirmation_verified": inv["verdict"] == "no_error"
        and case["expected_verdict"] != "no_error"
        and bool(inv["proposal_verified"]),
        "proposal_verified": bool(inv["proposal_verified"]),
        "cost_usd": inv["cost_usd"],
        "turns": inv["turns"],
        "tool_calls": inv["tool_calls"],
        "latency_ms": inv["latency_ms"],
        "tools_used": [s["tool"] for s in inv["trace"] if s["kind"] == "tool"],
        "investigation_id": inv["id"],
    }


def run_investigation(model: str, account_id: int, case: dict) -> dict:
    inv_id = agent.start(account_id, model, None, case["prompt"], simulated=True)
    agent.Investigation(inv_id).run()
    return store.get("SELECT * FROM investigations WHERE id = ?", inv_id)


def doc_costs(model: str) -> list[dict]:
    return store.rows(
        "SELECT e.cost_usd, e.latency_ms, e.attempts, e.error FROM extractions e JOIN runs r ON "
        "r.id = e.run_id WHERE r.model = ?",
        model,
    )


def summarize_extraction(rows: list[dict], model: str) -> dict:
    ext = [r for r in rows if r["task"] == "extraction" and r["model"] == model]
    docs = doc_costs(model)
    count = {
        o: sum(r["outcome"] == o for r in ext)
        for o in (
            "correct",
            "abstained_correctly",
            "wrong_value",
            "missed",
            "extraction_failed",
            "option_missing",
            "invented_option",
        )
    }
    return {
        "fields": sum(r["field"] is not None for r in ext),
        "right": count["correct"] + count["abstained_correctly"],
        **count,
        "wrong_value_passing_checks": sum(r["outcome"] == "wrong_value" and r.get("status") == "verified" for r in ext),
        "unsafe": sum(r["outcome"] == "invented_option" for r in ext)
        + sum(r["outcome"] == "wrong_value" and r.get("status") == "verified" for r in ext),
        "evidence_page_ok": sum(r.get("evidence_page_ok", False) for r in ext),
        "documents": len(docs),
        "schema_first_try": sum(d["attempts"] == 1 and not d["error"] for d in docs),
        "failed_documents": sum(bool(d["error"]) for d in docs),
        "cost_usd": round(sum(d["cost_usd"] for d in docs), 4),
        "median_ms_per_document": int(statistics.median(d["latency_ms"] or 0 for d in docs)) if docs else None,
    }


def summarize_investigation(rows: list[dict], model: str) -> dict:
    inv = [r for r in rows if r["task"] == "investigation" and r["model"] == model]
    abstain = [r for r in inv if r["expected_verdict"] == "insufficient_evidence"]
    return {
        "cases": len(inv),
        "verdict_correct": sum(r["verdict_correct"] for r in inv),
        "value_correct": sum(r["value_correct"] for r in inv),
        "wrong_fixes": sum(r["wrong_fix"] for r in inv),
        "wrong_fixes_passing_checks": sum(r["wrong_fix_verified"] for r in inv),
        "wrong_confirmations": sum(r.get("wrong_confirmation", False) for r in inv),
        "wrong_confirmations_passing_checks": sum(r.get("wrong_confirmation_verified", False) for r in inv),
        "abstain_expected": len(abstain),
        "abstain_correct": sum(r["verdict"] == "insufficient_evidence" for r in abstain),
        "abstained_wrongly": sum(
            r["verdict"] == "insufficient_evidence" and r["expected_verdict"] != "insufficient_evidence" for r in inv
        ),
        "stopped_or_failed": sum(r["status"] != "done" for r in inv),
        "bindings": dict(Counter(r.get("binding") or "not recorded" for r in inv)),  # includes "restated"
        "restated": sum(r.get("restated", False) for r in inv),
        "mean_tool_calls": round(statistics.mean(r["tool_calls"] for r in inv), 1) if inv else None,
        "cost_usd": round(sum(r["cost_usd"] for r in inv), 4),
        "median_ms": int(statistics.median(r["latency_ms"] or 0 for r in inv)) if inv else None,
    }


def choose(summary: dict, task: str, score: str, total: str, unsafe: str, latency: str) -> dict:
    accuracy = {m: s[task][score] / max(s[task][total], 1) for m, s in summary.items()}
    best = max(accuracy.values())
    qualified = [m for m in summary if accuracy[m] >= best - 0.02 and summary[m][task][unsafe] == 0]
    scores = {
        m: f"{summary[m][task][score]}/{summary[m][task][total]}, {unsafe} {summary[m][task][unsafe]}, "
        f"${summary[m][task]['cost_usd']}"
        for m in summary
    }
    if qualified:
        pick = min(qualified, key=lambda m: (summary[m][task]["cost_usd"], summary[m][task][latency] or 0))
        return {"model": pick, "rule_met": True, "scores": scores}
    # No model qualifies: take the fewest unsafe errors first, then accuracy, and say the rule was not met.
    pick = min(summary, key=lambda m: (summary[m][task][unsafe], -accuracy[m], summary[m][task]["cost_usd"]))
    return {"model": pick, "rule_met": False, "scores": scores}


def run_pilot() -> list[dict]:
    use_eval_db("model-comparison")
    rows: list[dict] = []
    for folder, truth in packets(SAMPLES):
        account_id, ids = make_account(folder, truth)
        for model in MODELS:
            run_id = start_run(account_id, model)
            run_extraction(run_id)
            rows += extraction_rows(model, run_id, ids, truth)
            print(f"{truth['packet_id']} extraction {model} done", flush=True)
        for case in truth["investigation_cases"]:
            for model in MODELS:
                rows.append(
                    investigation_row(
                        model, run_investigation(model, account_id, case), case, truth["packet_id"], truth
                    )
                )
                print(f"{case['id']} {model}: {rows[-1]['verdict']} (expected {case['expected_verdict']})", flush=True)
    return rows


def rescore(db: str) -> list[dict]:
    """Rows for a stored pilot: the same runs and findings, scored by today's rules."""
    store.use(ROOT / db)
    rows: list[dict] = []
    for _, truth in packets(SAMPLES):
        account = store.get("SELECT id FROM accounts WHERE name = ? ORDER BY id DESC", f"eval {truth['packet_id']}")
        ids = {
            d["filename"]: d["id"]
            for d in store.rows("SELECT id, filename FROM documents WHERE account_id = ?", account["id"])
        }
        for model in MODELS:
            run = store.get(
                "SELECT id FROM runs WHERE account_id = ? AND model = ? ORDER BY id DESC", account["id"], model
            )
            rows += extraction_rows(model, run["id"], ids, truth)
            for case in truth["investigation_cases"]:
                inv = store.get(
                    "SELECT * FROM investigations WHERE account_id = ? AND model = ? AND complaint = ? "
                    "ORDER BY id DESC",
                    account["id"],
                    model,
                    case["prompt"],
                )
                rows.append(investigation_row(model, inv, case, truth["packet_id"], truth))
    return rows


def main() -> None:
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--run", action="store_true", help="run the pilot with live model calls")
    mode.add_argument("--rescore", help="database of a stored pilot, relative to the project root")
    args = parser.parse_args()
    rows = rescore(args.rescore) if args.rescore else run_pilot()
    summary = {
        m: {"extraction": summarize_extraction(rows, m), "investigation": summarize_investigation(rows, m)}
        for m in MODELS
    }
    extraction = choose(summary, "extraction", "right", "fields", "unsafe", "median_ms_per_document")
    investigation = choose(
        summary, "investigation", "value_correct", "cases", "wrong_fixes_passing_checks", "median_ms"
    )
    chosen = {
        "selected": {**selection(), "extraction": extraction["model"], "investigation": investigation["model"]},
        "rule": SELECTION_RULE,
        "extraction": extraction,
        "investigation": investigation,
        "source": args.rescore or "new run",
    }
    (ROOT / "data/model_selection.json").write_text(json.dumps(chosen, indent=1) + "\n")
    notes = (
        f"{SELECTION_RULE} Development packets only, all synthetic: a pilot, not a statistical result. "
        f"Source: {chosen['source']}."
    )
    save_eval(
        "model_comparison",
        "model-comparison-dev",
        "dev",
        {"models": summary, "selection": chosen},
        rows,
        notes,
        inputs_hash(SAMPLES),
    )
    print(json.dumps(summary, indent=1))
    print(json.dumps(chosen, indent=1))


if __name__ == "__main__":
    main()
