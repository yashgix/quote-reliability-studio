"""B0 / B1 / B2 on claims about the development packets, scored per field value.

A claim is "use this amount, with this evidence, as this option's field in the proposal". So any value from an older
(superseded) version is wrong, and any value given where the document conflicts is wrong.

- natural: values the extraction model produced, with the quote it gave.
- injected: right values plus wrong variants built from the truth by this script (premium given as total, occurrence
  and aggregate swapped, another option's value, an older version's value, a number not printed on the cited line).
  They share this script's assumptions, so they test the checks only on known failure types.

B0 accepts everything. B1 accepts when the quoted text is on the cited page. B2 accepts only when every check passes.
Claims whose checks cannot run count as rejected by B1 and B2. Omitted and failed fields are not claims; they are
reported separately with the extraction counts.

Usage (from evals/): ../backend/.venv/bin/python baselines.py [--model M]
"""

import argparse
import json

from common import (
    SAMPLES,
    extracted,
    inputs_hash,
    make_account,
    packets,
    save_eval,
    score_document,
    use_eval_db,
)

from studio import reader, store
from studio.agent_tools import AccountTools, ToolError
from studio.app import selection
from studio.checks import baseline_accepts, normalize, status
from studio.money import format_cents
from studio.review import parsed, run_extraction, start_run

BASELINES = ("B0", "B1", "B2")


def judge(
    tools: AccountTools, doc_id: int, option: str, field: str, value_text: str, line_id: str, quote: str | None
) -> dict:
    try:
        checks = tools.checks_for(doc_id, option, field, value_text, line_id, quote, read=True)  # as the app stores
    except ToolError as exc:
        return {"error": str(exc)}
    return {
        "status": status(checks, True),
        **{b: baseline_accepts(b, checks) for b in BASELINES},
        "failed": [c.detail for c in checks if c.passed is False],
    }


def claim(
    set_name: str,
    truth: dict,
    doc: dict,
    option: str,
    field: str,
    value_text: str,
    line_id: str,
    is_correct: bool,
    kind: str,
    verdict: dict,
) -> dict:
    return {
        "set": set_name,
        "packet": truth["packet_id"],
        "document": doc["file"],
        "option": option,
        "field": field,
        "claimed": value_text,
        "line_id": line_id,
        "is_correct": is_correct,
        "kind": kind,
        **verdict,
    }


def natural_claims(tools: AccountTools, run_id: int, ids: dict[str, int], truth: dict) -> list[dict]:
    claims = []
    for doc in truth["documents"]:
        doc_id, found = ids[doc["file"]], extracted(run_id, ids[doc["file"]])
        for row in score_document(run_id, doc_id, doc):
            got = (found or {}).get((row["option"], row["field"]))
            if not got or row["got"] is None or not got["line_id"]:
                continue  # omitted, failed or computed from fee lines: not a single cited claim
            right = row["outcome"] == "correct" and not doc.get("superseded")
            kind = "older version" if doc.get("superseded") else "conflict" if row["expected"] is None else "model"
            ambiguous = doc.get("identity") == "ambiguous"  # should go to review whatever the value: its own row
            claims.append(
                claim(
                    "ambiguous" if ambiguous else "natural",
                    truth,
                    doc,
                    row["option"],
                    row["field"],
                    got["value_text"],
                    got["line_id"],
                    right and not ambiguous,
                    "ambiguous identity" if ambiguous else kind,
                    judge(
                        tools, doc_id, got["option_name"], row["field"], got["value_text"], got["line_id"], got["quote"]
                    ),
                )
            )
    return claims


def line_text(tools: AccountTools, doc_id: int, line_id: str) -> str | None:
    line = parsed(tools.docs[doc_id]).line(line_id)
    return line.text if line else None


def variants(doc: dict, found: dict) -> list[tuple[str, str, str, int, str]]:
    """(kind, option key, field, claimed cents, line id) for wrong claims built from the truth and real lines."""
    out = []
    for option in doc["options"]:
        key, fields = normalize(option["option_name"]), option["fields"]

        def cited(field, opt=key):
            got = found.get((opt, field))
            return got if got and got["line_id"] and got["cents"] is not None else None

        def truth_cents(field, fields=fields):
            return fields[field].get("cents")

        if truth_cents("taxes_fees") and cited("premium"):
            out.append(("premium given as total", key, "total", cited("premium")["cents"], cited("premium")["line_id"]))
        occurrence, aggregate = cited("each_occurrence"), cited("general_aggregate")
        if occurrence and aggregate and truth_cents("each_occurrence") != truth_cents("general_aggregate"):
            out.append(
                ("aggregate given as occurrence", key, "each_occurrence", aggregate["cents"], aggregate["line_id"])
            )
            out.append(
                ("occurrence given as aggregate", key, "general_aggregate", occurrence["cents"], occurrence["line_id"])
            )
        for other in doc["options"]:
            okey = normalize(other["option_name"])
            for field in ("premium", "total"):
                theirs = cited(field, okey)
                if okey != key and theirs and other["fields"][field].get("cents") != truth_cents(field):
                    out.append((f"other option's {field}", key, field, theirs["cents"], theirs["line_id"]))
        for field in ("premium", "total"):
            mine = cited(field)
            if mine and truth_cents(field):
                out.append(("number not on the cited line", key, field, truth_cents(field) + 10_000, mine["line_id"]))
    truth = {(normalize(o["option_name"]), f): v.get("cents") for o in doc["options"] for f, v in o["fields"].items()}
    return [v for v in out if v[3] != truth[(v[1], v[2])]]  # a "wrong" variant that equals the truth is dropped


def injected_claims(tools: AccountTools, run_id: int, ids: dict[str, int], truth: dict) -> list[dict]:
    claims = []
    for doc in truth["documents"]:
        doc_id, found = ids[doc["file"]], extracted(run_id, ids[doc["file"]]) or {}
        names = {key[0]: got["option_name"] for key, got in found.items()}
        if doc.get("superseded"):  # every value of an older version, claimed as current
            for (okey, field), got in found.items():
                if got["line_id"] and got["cents"] is not None:
                    claims.append(
                        claim(
                            "injected",
                            truth,
                            doc,
                            okey,
                            field,
                            got["value_text"],
                            got["line_id"],
                            False,
                            "older version's value",
                            judge(
                                tools,
                                doc_id,
                                got["option_name"],
                                field,
                                got["value_text"],
                                got["line_id"],
                                line_text(tools, doc_id, got["line_id"]),
                            ),
                        )
                    )
            continue
        for row in score_document(run_id, doc_id, doc):
            got = found.get((row["option"], row["field"]))
            if row["outcome"] == "correct" and got and got["line_id"] and doc.get("identity") != "ambiguous":
                claims.append(
                    claim(
                        "injected",
                        truth,
                        doc,
                        row["option"],
                        row["field"],
                        got["value_text"],
                        got["line_id"],
                        True,
                        "right value",
                        judge(
                            tools,
                            doc_id,
                            got["option_name"],
                            row["field"],
                            got["value_text"],
                            got["line_id"],
                            line_text(tools, doc_id, got["line_id"]),
                        ),
                    )
                )
        for kind, okey, field, cents, line_id in variants(doc, found):
            value_text = format_cents(cents)
            claims.append(
                claim(
                    "injected",
                    truth,
                    doc,
                    okey,
                    field,
                    value_text,
                    line_id,
                    False,
                    kind,
                    judge(
                        tools,
                        doc_id,
                        names.get(okey, okey),
                        field,
                        value_text,
                        line_id,
                        line_text(tools, doc_id, line_id),
                    ),
                )
            )
    return claims


def rates(claims: list[dict]) -> dict:
    wrong = [c for c in claims if not c["is_correct"]]
    right = [c for c in claims if c["is_correct"]]
    out = {
        "claims": len(claims),
        "wrong": len(wrong),
        "right": len(right),
        "could_not_check": sum("error" in c for c in claims),
        "b2_status": {
            s: sum(c.get("status") == s for c in claims) for s in ("verified", "needs_review", "discrepancy")
        },
    }
    for b in BASELINES:
        accepts = [c.get(b, b == "B0") for c in claims]
        accepted = [c for c, ok in zip(claims, accepts, strict=True) if ok]
        wrong_acc = sum(not c["is_correct"] for c in accepted)
        right_rej = sum(c["is_correct"] and not ok for c, ok in zip(claims, accepts, strict=True))
        out[b] = {
            "wrong_accepted": {"count": wrong_acc, "of": len(wrong)},
            "wrong_among_accepted": {"count": wrong_acc, "of": len(accepted)},
            "right_rejected": {"count": right_rej, "of": len(right)},
        }
    return out


def extraction_counts(rows: list[dict], cost: float) -> dict:
    fields = [r for r in rows if r["field"] is not None]
    return {
        "fields": len(fields),
        **{
            o: sum(r["outcome"] == o for r in rows)
            for o in (
                "correct",
                "abstained_correctly",
                "wrong_value",
                "missed",
                "extraction_failed",
                "option_missing",
                "invented_option",
            )
        },
        "cost_usd": round(cost, 4),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default=None)
    args = parser.parse_args()
    model = args.model or selection()["extraction"]
    reader.configure(selection().get("verification"))
    use_eval_db("baselines-dev")
    claims: list[dict] = []
    ext_rows: list[dict] = []
    for packet, truth in packets(SAMPLES):
        account_id, ids = make_account(packet, truth)
        run_id = start_run(account_id, model)
        run_extraction(run_id)
        tools = AccountTools(account_id)
        for doc in truth["documents"]:
            ext_rows += [
                {**r, "set": "extraction", "packet": truth["packet_id"]}
                for r in score_document(run_id, ids[doc["file"]], doc)
            ]
        claims += natural_claims(tools, run_id, ids, truth) + injected_claims(tools, run_id, ids, truth)
        print(f"{truth['packet_id']} done", flush=True)
    cost = store.get("SELECT COALESCE(SUM(cost_usd), 0) AS c FROM runs")["c"]
    summary = {
        "model": model,
        "unit": "one field value",
        "extraction": extraction_counts(ext_rows, cost),
        **{
            name: rates([c for c in claims if c["set"] == name])
            for name in ("natural", "injected", "ambiguous")
            if any(c["set"] == name for c in claims)
        },
    }
    notes = (
        "A claim is an amount with its evidence, proposed as an option's field. Values from older versions and "
        "values given where the document conflicts count as wrong. Injected variants are built by this script, "
        "so they share its assumptions. Claims whose checks could not run count as rejected by B1 and B2."
    )
    save_eval("baseline", "baselines-dev", "dev", summary, claims + ext_rows, notes, inputs_hash(SAMPLES))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
