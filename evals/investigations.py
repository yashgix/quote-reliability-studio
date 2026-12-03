"""Investigation reliability: every case of the development packets, run once.

Usage (from evals/): ../backend/.venv/bin/python investigations.py [--model M] [--cases ID ...]
"""

import argparse
import json

from common import SAMPLES, inputs_hash, make_account, packets, save_eval, use_eval_db
from model_comparison import investigation_row, run_investigation, summarize_investigation

from studio import reader
from studio.app import selection
from studio.review import run_extraction, start_run

NOTES = (
    "Each case is a complaint or flagged claim with a known answer, run once as a simulated complaint. Before the "
    "agent starts, the complaint is bound to the recorded value it names (bindings counts how; restated means "
    "the agent judged another recorded value instead, which a reviewer must confirm); a complaint that "
    "names several recorded values is not investigated and counts as insufficient_evidence. A wrong "
    "fix is any confirmed error whose value is not the expected correction, including one where the right "
    "answer was no error or to abstain; wrong_fixes_passing_checks are the ones a reviewer could approve in "
    "one click."
)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default=None)
    parser.add_argument("--cases", nargs="+", help="only these case ids, saved apart from full results")
    args = parser.parse_args()
    model = args.model or selection()["investigation"]
    reader.configure(selection().get("verification"))  # the extraction step reads as in the app; agent tools do not
    use_eval_db("investigations-dev")
    rows = []
    for packet, truth in packets(SAMPLES):
        cases = [c for c in truth["investigation_cases"] if not args.cases or c["id"] in args.cases]
        if not cases:
            continue
        account_id, _ = make_account(packet, truth)
        run_extraction(start_run(account_id, selection()["extraction"]))
        for case in cases:
            row = investigation_row(model, run_investigation(model, account_id, case), case, truth["packet_id"], truth)
            rows.append(row)
            print(f"{case['id']}: {row['verdict']} (expected {case['expected_verdict']})", flush=True)
    if not rows:
        raise SystemExit("No case has that id.")
    summary = {
        "model": model,
        "extraction_model": selection()["extraction"],
        "unit": "one investigation case",
        **summarize_investigation(rows, model),
    }
    chosen = "-recheck" if args.cases else ""
    name, split = f"investigations-dev{chosen}-{model}", "dev (chosen cases, run again)" if args.cases else "dev"
    save_eval("investigation", name, split, summary, rows, NOTES, inputs_hash(SAMPLES))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
