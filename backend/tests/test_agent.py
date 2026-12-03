import time

import pytest
from helpers import MODEL, reply, text, tool_use

from studio import agent, llm, store
from studio.agent import Limits

DEFAULT = Limits()


def investigate(seeded, script_, replies, limits=DEFAULT, repeat=False, value=("Base", "each_occurrence")):
    fake = script_(replies, repeat)
    value_id = seeded.value(*value)["id"]
    inv_id = agent.start(seeded.account_id, MODEL, value_id, None, simulated=False)
    agent.Investigation(inv_id, limits).run()
    return store.get("SELECT * FROM investigations WHERE id = ?", inv_id), fake


def finding(seeded, verdict="confirmed_error", value="$1,000,000", line="p1L7", **extra):
    args = {
        "verdict": verdict,
        "explanation": "The aggregate line was read for the occurrence limit.",
        "document_id": seeded.doc_id,
        "option_name": "Base",
        "field": "each_occurrence",
        "proposed_value_text": value,
        "evidence": [{"document_id": seeded.doc_id, "line_id": line, "quote": "Each Occurrence"}],
    }
    return reply([tool_use("submit_finding", args | extra)])


def tool_names(inv):
    return [s["tool"] for s in inv["trace"] if s["kind"] == "tool"]


# the normal run


def test_tools_then_a_finding_ends_done(seeded_wrong, script):
    check = tool_use(
        "check_value",
        {
            "document_id": seeded_wrong.doc_id,
            "option_name": "Base",
            "field": "each_occurrence",
            "value_text": "$1,000,000",
            "line_id": "p1L7",
        },
    )
    inv, _ = investigate(seeded_wrong, script, [reply([text("Checking."), check], 0.01), finding(seeded_wrong)])
    assert (inv["status"], inv["verdict"]) == ("done", "confirmed_error")
    assert [s["kind"] for s in inv["trace"]] == ["model", "tool", "model", "tool"]
    assert tool_names(inv) == ["check_value", "submit_finding"]
    assert inv["trace"][0]["model"] == MODEL
    assert inv["trace"][0]["text"] == "Checking."
    assert inv["trace"][1]["output_summary"] == "status verified"


def test_cost_turns_and_tool_calls_are_summed(seeded_wrong, script):
    listing = tool_use("list_documents", {})
    inv, _ = investigate(seeded_wrong, script, [reply([listing], 0.01), finding(seeded_wrong)])
    assert (inv["turns"], inv["tool_calls"]) == (2, 1)
    assert inv["cost_usd"] == pytest.approx(0.011)
    assert sum(s.get("cost_usd", 0) for s in inv["trace"]) == pytest.approx(0.011)


def test_the_flagged_value_is_in_the_question(seeded_wrong, script):
    _, fake = investigate(seeded_wrong, script, [finding(seeded_wrong)])
    question = fake.calls[0]["messages"][0]["content"][0]["text"]
    assert "each occurrence limit" in question
    assert "$2,000,000" in question
    assert "is for the general aggregate limit" in question


def test_every_call_carries_the_pinned_tools(seeded_wrong, script):
    _, fake = investigate(seeded_wrong, script, [finding(seeded_wrong)])
    assert [t["name"] for t in fake.calls[0]["tools"]] == list(agent.TOOL_NAMES)


def test_a_complaint_starts_without_a_value(seeded, script):
    fake = script([finding(seeded, "no_error", value=None)])
    inv_id = agent.start(seeded.account_id, MODEL, None, "My limit looks wrong", simulated=True)
    agent.Investigation(inv_id).run()
    assert "My limit looks wrong" in fake.calls[0]["messages"][0]["content"][0]["text"]
    assert store.get("SELECT * FROM investigations WHERE id = ?", inv_id)["status"] == "done"


# the limits


def test_never_submitting_stops_at_the_turn_limit(seeded_wrong, script):
    inv, fake = investigate(seeded_wrong, script, [reply([text("thinking")])], Limits(max_turns=3), repeat=True)
    assert (inv["status"], len(fake.calls), inv["turns"]) == ("stopped", 3, 3)
    assert "limit of 3 model turns" in inv["stop_reason"]
    assert inv["verdict"] is None


def test_too_many_tool_calls_stops_the_run(seeded_wrong, script):
    two = reply([tool_use("list_documents", {}, "a"), tool_use("list_documents", {}, "b")])
    inv, _ = investigate(seeded_wrong, script, [two], Limits(max_tool_calls=1))
    assert inv["status"] == "stopped"
    assert "limit of 1 tool calls" in inv["stop_reason"]
    assert inv["tool_calls"] == 1


def test_the_deadline_stops_before_a_model_call(seeded_wrong, script):
    inv, fake = investigate(seeded_wrong, script, [finding(seeded_wrong)], Limits(deadline_s=-1))
    assert (inv["status"], len(fake.calls)) == ("stopped", 0)
    assert "time limit" in inv["stop_reason"]


def test_the_cost_guard_stops_before_the_first_call(seeded_wrong, script, monkeypatch):
    monkeypatch.setattr(agent, "COST_CAPS", {MODEL: 0.001})
    inv, fake = investigate(seeded_wrong, script, [finding(seeded_wrong)])
    assert (inv["status"], len(fake.calls), inv["cost_usd"]) == ("stopped", 0, 0)
    assert "cost limit" in inv["stop_reason"]


def test_the_cost_guard_counts_what_was_already_spent(seeded_wrong, script, monkeypatch):
    cap = 0.05
    monkeypatch.setattr(agent, "COST_CAPS", {MODEL: cap})
    spend = reply([tool_use("list_documents", {})], cost=cap - 0.001)
    inv, fake = investigate(seeded_wrong, script, [spend, finding(seeded_wrong)])
    assert (inv["status"], len(fake.calls)) == ("stopped", 1)
    assert inv["verdict"] is None
    assert "cost limit" in inv["stop_reason"]


def test_a_cost_just_under_the_cap_still_runs(seeded_wrong, script, monkeypatch):
    monkeypatch.setattr(agent, "COST_CAPS", {MODEL: 1.0})
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong)])
    assert inv["status"] == "done"


def test_cancelling_stops_before_the_next_call(seeded_wrong, script, monkeypatch):
    fake = script([reply([tool_use("list_documents", {})]), finding(seeded_wrong)])
    inv_id = agent.start(seeded_wrong.account_id, MODEL, None, "a complaint", simulated=False)

    def call_then_cancel(*args, timeout=None):
        result = fake(*args)
        store.update("investigations", inv_id, status="cancelling")
        return result

    monkeypatch.setattr(llm, "call", call_then_cancel)
    agent.Investigation(inv_id).run()
    inv = store.get("SELECT * FROM investigations WHERE id = ?", inv_id)
    assert (inv["status"], inv["stop_reason"], len(fake.calls)) == ("stopped", "cancelled by the reviewer", 1)


def test_a_model_error_fails_the_run_with_its_message(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [llm.ModelError("The model call did not go through.")])
    assert (inv["status"], inv["error"]) == ("failed", "The model call did not go through.")


# tool errors


def error_result(fake):
    return fake.calls[1]["messages"][-1]["content"][0]


def test_an_unknown_tool_is_an_error_result_not_a_crash(seeded_wrong, script):
    inv, fake = investigate(
        seeded_wrong, script, [reply([tool_use("delete_everything", {}, "x1")]), finding(seeded_wrong)]
    )
    answer = error_result(fake)
    assert (answer["tool_use_id"], answer["is_error"]) == ("x1", True)
    assert "unknown tool" in answer["content"]
    assert inv["status"] == "done"
    assert inv["trace"][1]["is_error"] is True


def test_missing_arguments_are_an_error_result(seeded_wrong, script):
    inv, fake = investigate(
        seeded_wrong, script, [reply([tool_use("read_page", {"document_id": 1})]), finding(seeded_wrong)]
    )
    assert error_result(fake)["is_error"] is True
    assert "bad arguments" in error_result(fake)["content"]
    assert inv["status"] == "done"


def test_extra_arguments_are_an_error_result(seeded_wrong, script):
    call = tool_use("list_documents", {"verbose": True})
    inv, fake = investigate(seeded_wrong, script, [reply([call]), finding(seeded_wrong)])
    assert error_result(fake)["is_error"] is True
    assert inv["status"] == "done"


def test_a_page_outside_the_document_is_an_error_result(seeded_wrong, script):
    call = tool_use("read_page", {"document_id": seeded_wrong.doc_id, "page": 9})
    inv, fake = investigate(seeded_wrong, script, [reply([call]), finding(seeded_wrong)])
    assert error_result(fake)["is_error"] is True
    assert inv["status"] == "done"


def test_another_accounts_document_is_not_readable(seeded_wrong, script):
    call = tool_use("read_page", {"document_id": 999, "page": 1})
    _, fake = investigate(seeded_wrong, script, [reply([call]), finding(seeded_wrong)])
    assert "not in this account" in error_result(fake)["content"]


def test_a_text_search_returns_the_matching_lines(seeded_wrong, script):
    call = tool_use("search_documents", {"query": "deductible", "document_id": None})
    _, fake = investigate(seeded_wrong, script, [reply([call]), finding(seeded_wrong)])
    assert "p1L12" in error_result(fake)["content"]
    assert error_result(fake)["is_error"] is False


def test_a_search_by_amount_finds_every_printed_form(seeded_wrong, script):
    call = tool_use("search_documents", {"query": "$22,624", "document_id": None})
    _, fake = investigate(seeded_wrong, script, [reply([call]), finding(seeded_wrong)])
    assert "p2L9" in error_result(fake)["content"]


def test_a_non_text_query_is_an_error_result(seeded_wrong, script):
    call = tool_use("search_documents", {"query": 123, "document_id": None})
    inv, _ = investigate(seeded_wrong, script, [reply([call]), finding(seeded_wrong)])
    assert inv["status"] == "done"


# the proposal check


def verified(inv):
    return bool(inv["proposal_verified"])


def test_a_proposal_that_passes_every_check_is_verified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong)])
    assert verified(inv)
    assert all(c["passed"] is not False for c in inv["proposal_checks"])


def test_a_proposal_whose_value_is_not_on_the_evidence_line_is_unverified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, value="$1,500,000")])
    assert (inv["status"], verified(inv)) == ("done", False)
    assert any(c["name"] == "value_on_line" and c["passed"] is False for c in inv["proposal_checks"])


def test_a_proposal_on_the_wrong_label_is_unverified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, "no_error", value="$2,000,000", line="p1L8")])
    assert not verified(inv)


def test_a_proposal_in_the_wrong_option_column_is_unverified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, "no_error", value="$2,000,000", line="p1L7")])
    assert not verified(inv)


def test_the_first_evidence_line_that_passes_makes_it_verified(seeded_wrong, script):
    evidence = [
        {"document_id": seeded_wrong.doc_id, "line_id": "p1L8", "quote": "General Aggregate"},
        {"document_id": seeded_wrong.doc_id, "line_id": "p1L7", "quote": "Each Occurrence"},
    ]
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, evidence=evidence)])
    assert verified(inv)


def test_an_unknown_line_in_the_evidence_is_unverified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, line="p9L1")])
    assert not verified(inv)


def test_insufficient_evidence_is_never_verified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, "insufficient_evidence")])
    assert (inv["status"], verified(inv), inv["proposal_checks"]) == ("done", False, [])


def test_a_finding_without_a_proposed_value_is_not_verified(seeded_wrong, script):
    inv, _ = investigate(seeded_wrong, script, [finding(seeded_wrong, "no_error", value=None)])
    assert (inv["status"], verified(inv)) == ("done", False)


def test_a_finding_that_breaks_the_schema_twice_stops_the_run(seeded_wrong, script):
    broken = reply([tool_use("submit_finding", {"verdict": "confirmed_error"})])
    inv, _ = investigate(seeded_wrong, script, [broken, broken])
    assert inv["status"] == "stopped"
    assert "not accepted twice" in inv["stop_reason"]


def test_a_broken_finding_gets_one_repair_turn(seeded_wrong, script):
    broken = reply([tool_use("submit_finding", {"verdict": "confirmed_error"})])
    inv, calls = investigate(seeded_wrong, script, [broken, finding(seeded_wrong)])
    assert inv["status"] == "done"
    repair = calls.calls[-1]["messages"][-1]["content"][0]
    assert repair["type"] == "tool_result" and repair["is_error"] and "not accepted" in repair["content"]


def test_no_error_with_a_different_value_is_sent_back(seeded_wrong, script):
    inv, calls = investigate(seeded_wrong, script, [finding(seeded_wrong, "no_error"), finding(seeded_wrong)])
    repair = calls.calls[-1]["messages"][-1]["content"][0]
    assert repair["is_error"] and "no_error means the questioned value ($2,000,000)" in repair["content"]
    assert (inv["status"], inv["verdict"]) == ("done", "confirmed_error")


def test_confirmed_error_that_keeps_the_value_is_sent_back(seeded_wrong, script):
    same = finding(seeded_wrong, value="$2,000,000")
    inv, _ = investigate(seeded_wrong, script, [same, same])
    assert inv["status"] == "stopped" and "other than the questioned $2,000,000" in inv["stop_reason"]


def test_a_complaint_is_held_to_the_value_the_agent_says_it_judged(seeded_wrong, script):
    fake = script([finding(seeded_wrong, "no_error", questioned_value_text="$2,000,000"), finding(seeded_wrong)])
    inv_id = agent.start(seeded_wrong.account_id, MODEL, None, "The occurrence limit looks off.", simulated=True)
    agent.Investigation(inv_id).run()
    inv = store.get("SELECT * FROM investigations WHERE id = ?", inv_id)
    assert "no_error means" in fake.calls[-1]["messages"][-1]["content"][0]["content"]
    assert inv["verdict"] == "confirmed_error"


def test_an_unknown_option_in_the_finding_is_unverified(seeded_wrong, script):
    bad = finding(seeded_wrong, option_name="Platinum")
    inv, _ = investigate(seeded_wrong, script, [bad, bad])  # a wrong subject gets one repair turn, then stops
    assert inv["status"] == "stopped" and not verified(inv)


def test_no_tool_runs_after_the_time_limit(seeded, script, monkeypatch):
    late = reply([tool_use("list_documents", {})])
    fake = script([late])

    def slow(*args, timeout=None):
        time.sleep(0.3)
        return fake(*args)

    monkeypatch.setattr(llm, "call", slow)
    monkeypatch.setattr(agent.Investigation, "model_turn", lambda self, messages: llm.call(MODEL, "", [], []))
    value_id = seeded.value("Base", "each_occurrence")["id"]
    inv_id = agent.start(seeded.account_id, MODEL, value_id, None, simulated=False)
    agent.Investigation(inv_id, Limits(deadline_s=0.2)).run()
    inv = store.get("SELECT * FROM investigations WHERE id = ?", inv_id)
    assert inv["status"] == "stopped" and "before every tool ran" in inv["stop_reason"]
    assert inv["tool_calls"] == 0
