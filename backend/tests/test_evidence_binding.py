"""Evidence and label binding: a label, option or reading counts only when the printed words tie it to the amount."""

from pathlib import Path

from helpers import make_pdf, reply, tool_use

from studio import agent, reader, store
from studio.checks import DocView, run_checks, status
from studio.pdf import parse


def view(tmp_path: Path, items: list[tuple[float, float, str]], options=("Quote",)) -> DocView:
    return DocView(1, "s.pdf", parse(make_pdf(tmp_path / "s.pdf", [items])), list(options))


def verdict(doc: DocView, option: str, field: str, value: str, line: str, readings=None, values=None) -> str:
    return status(run_checks(doc, option, field, value, line, None, values or {}, readings), True)


def test_a_line_with_a_current_and_a_prior_amount_still_competes(tmp_path):
    doc = view(
        tmp_path,
        [(20, 60, "Premium $10,000.00"), (20, 100, "Revised premium $12,000.00 replaces prior premium $10,000.00")],
    )
    assert verdict(doc, "Quote", "premium", "$10,000.00", "p1L1") == "needs_review"
    assert verdict(doc, "Quote", "premium", "$12,000.00", "p1L2") == "needs_review"  # the amendment keeps review


def test_the_current_amount_on_a_mixed_line_is_not_called_another_version(tmp_path):
    doc = view(tmp_path, [(20, 60, "Revised premium $12,000.00 replaces prior premium $10,000.00")])
    found = run_checks(doc, "Quote", "premium", "$12,000.00", "p1L1", None, {})
    assert next(c for c in found if c.name == "current_version").passed is True
    found = run_checks(doc, "Quote", "premium", "$10,000.00", "p1L1", None, {})
    assert next(c for c in found if c.name == "current_version").passed is False


def test_label_and_option_from_different_prints_are_not_combined(tmp_path):
    doc = view(
        tmp_path,
        [(20, 60, "Option A Occ. $1,000,000 Option B Cyber $1,000,000")],
        options=("Option A", "Option B"),
    )
    assert verdict(doc, "Option B", "each_occurrence", "$1,000,000", "p1L1") != "verified"


def test_prem_next_to_damage_is_premises(tmp_path):
    doc = view(tmp_path, [(20, 60, "Damage to Prem. (Each Occurrence) $100,000")])
    assert verdict(doc, "Quote", "premium", "$100,000", "p1L1") != "verified"


def test_a_qualifier_above_the_cited_header_line_counts(tmp_path):
    items = [(300, 74, "Aggregate"), (20, 100, "Limit"), (300, 100, "$2,000,000")]
    plain = view(tmp_path, items)
    assert reader.label_bound(plain, reader.spots(plain, "p1L2", 1)[0], "Aggregate", "p1L1", "general_aggregate")
    doc = view(tmp_path, [(300, 60, "Cyber"), *items])
    assert not reader.label_bound(doc, reader.spots(doc, "p1L3", 1)[0], "Aggregate", "p1L2", "general_aggregate")


def test_a_label_across_a_clause_break_is_not_bound(tmp_path):
    doc = view(tmp_path, [(20, 60, "The general aggregate is unavailable; the cyber limit is $2,000,000")])
    spot = reader.spots(doc, "p1L1", 1)[0]
    assert not reader.label_bound(doc, spot, "general aggregate", "p1L1", "general_aggregate")


def test_a_label_in_its_own_clause_is_bound(tmp_path):
    doc = view(tmp_path, [(20, 60, "The general aggregate limit is $2,000,000")])
    spot = reader.spots(doc, "p1L1", 1)[0]
    assert reader.label_bound(doc, spot, "general aggregate", "p1L1", "general_aggregate")


def test_an_option_not_printed_on_the_cited_line_is_not_bound(tmp_path):
    doc = view(
        tmp_path, [(20, 60, "Coverage Schedule"), (20, 100, "Deductible $1,000")], options=("Option A", "Option B")
    )
    spot = reader.spots(doc, "p1L2", 1)[0]
    assert reader.option_bound(doc, spot, "Option A", "p1L1") is None


def test_a_malformed_reading_is_not_used():
    assert reader.valid_answers([tool_use("record_readings", {"readings": None})], 1)[1]
    two = [tool_use("record_readings", {"readings": []}, "a"), tool_use("record_readings", {"readings": []}, "b")]
    assert reader.valid_answers(two, 1)[1]
    good = {
        "spot": 1,
        "field": "premium",
        "label_words": "Premium",
        "label_line": "p1L1",
        "option_words": None,
        "option_line": None,
        "reason": "row label",
    }
    assert reader.valid_answers([tool_use("record_readings", {"readings": [good, good]})], 1)[1]
    assert reader.valid_answers([tool_use("record_readings", {"readings": [good]})], 1) == ([good], None)


def test_a_complaint_answer_must_judge_an_amount_the_complaint_names(seeded_wrong, script):
    wrong = {
        "verdict": "no_error",
        "explanation": "It is right.",
        "document_id": seeded_wrong.doc_id,
        "option_name": "Base",
        "field": "each_occurrence",
        "proposed_value_text": "$1,000,000",
        "questioned_value_text": "$1,000,000",
        "evidence": [{"document_id": seeded_wrong.doc_id, "line_id": "p1L7", "quote": "Each Occurrence"}],
    }
    fixed = {**wrong, "verdict": "confirmed_error", "questioned_value_text": "$2,000,000"}
    fake = script([reply([tool_use("submit_finding", wrong)]), reply([tool_use("submit_finding", fixed)])])
    inv_id = agent.start(
        seeded_wrong.account_id,
        "claude-haiku-5-5",
        None,
        "The Base $2,000,000 occurrence limit is wrong.",
        simulated=True,
    )
    agent.Investigation(inv_id).run()
    assert (
        "must be a recorded value of this account: the likely one, $2,000,000"
        in fake.calls[-1]["messages"][-1]["content"][0]["content"]
    )
    assert store.get("SELECT verdict FROM investigations WHERE id = ?", inv_id)["verdict"] == "confirmed_error"


# harder cases


def test_a_prior_sentence_covers_every_amount_after_it(tmp_path):
    doc = view(tmp_path, [(20, 60, "Prior premium $10,000.00 total $11,000.00")])
    values = {"premium": 1_000_000, "taxes_fees": 100_000, "total": 1_100_000}
    assert verdict(doc, "Quote", "total", "$11,000.00", "p1L1", values=values) == "needs_review"


def test_an_offset_qualifier_still_belongs_to_the_header(tmp_path):
    items = [(200, 60, "Cyber"), (200, 74, "General Aggregate"), (20, 100, "Limit"), (300, 100, "$2,000,000")]
    doc = view(tmp_path, items)
    assert not reader.label_bound(
        doc, reader.spots(doc, "p1L3", 1)[0], "General Aggregate", "p1L2", "general_aggregate"
    )


def test_prem_beside_premises_is_not_premium(tmp_path):
    doc = view(tmp_path, [(20, 60, "Premises (Prem.) Limit $100,000")])
    assert verdict(doc, "Quote", "premium", "$100,000", "p1L1") != "verified"


def test_version_and_label_must_fit_one_print(tmp_path):
    doc = view(tmp_path, [(20, 60, "Current Cyber $1,000,000 prior Occ. $1,000,000")])
    assert verdict(doc, "Quote", "each_occurrence", "$1,000,000", "p1L1") != "verified"


def test_odd_types_are_refused():
    base = {"label_words": None, "label_line": None, "option_words": None, "option_line": None, "reason": "x"}
    for bad in ({**base, "spot": 1, "field": []}, {**base, "spot": True, "field": "premium"}):
        assert reader.valid_answers([tool_use("record_readings", {"readings": [bad]})], 1)[1]
    missing = {"spot": 1, "field": "premium", "reason": "x"}
    assert reader.valid_answers([tool_use("record_readings", {"readings": [missing]})], 1)[1]
