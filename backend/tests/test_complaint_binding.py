"""A complaint is tied to the recorded value it questions before the agent starts."""

import sys
from pathlib import Path

import pytest
from helpers import MODEL, NULL, cited, option, record_quote, reply, sample, summit_payload, tool_use

from studio import actions, agent, pdf, review, store
from studio.actions import ActionError

PROBE = "The $21,500.00 premium is wrong; the carrier says it should be $27,900.00."


def submit(seeded, verdict, option_name, field, value, line, questioned=None):
    args = {
        "verdict": verdict,
        "explanation": "Read from the quote summary.",
        "document_id": seeded.doc_id,
        "option_name": option_name,
        "field": field,
        "proposed_value_text": value,
        "evidence": [{"document_id": seeded.doc_id, "line_id": line, "quote": "Annual Premium"}],
    }
    return reply([tool_use("submit_finding", args | ({"questioned_value_text": questioned} if questioned else {}))])


def investigate(account_id, complaint, value_id=None):
    inv_id = agent.start(account_id, MODEL, value_id, complaint, simulated=True)
    agent.Investigation(inv_id).run()
    return store.get("SELECT * FROM investigations WHERE id = ?", inv_id)


def decisions_on(value_id):
    return store.rows("SELECT * FROM decisions WHERE value_id = ?", value_id)


def read_base_premium_as(text, line):
    def edit(payload):
        parsed = pdf.parse(sample("dev-05"))
        payload["options"][0]["premium"] = cited(parsed, line, text)

    return edit


# the other amount of the same account


def test_the_other_amount_is_a_restated_question_the_reviewer_must_confirm(seeded, script):
    other = submit(seeded, "no_error", "Enhanced", "premium", "$27,900.00", "p1L6", questioned="$27,900.00")
    script([other])
    inv = investigate(seeded.account_id, PROBE)
    base, enhanced = seeded.value("Base", "premium")["id"], seeded.value("Enhanced", "premium")["id"]
    for note, confirmed in ((None, None), ("The broker means Enhanced.", None), (None, enhanced)):
        with pytest.raises(ActionError) as refused:
            actions.approve_investigation(inv["id"], note, confirmed)
        assert refused.value.code == 422
    assert decisions_on(enhanced) == []
    assert (inv["binding"], inv["value_id"]) == ("restated", enhanced)
    assert [c["value_id"] for c in inv["binding_candidates"]] == [base]


def test_a_restated_question_is_approved_only_on_the_value_the_finding_judged(seeded, script):
    script([submit(seeded, "no_error", "Enhanced", "premium", "$27,900.00", "p1L6", questioned="$27,900.00")])
    inv = investigate(seeded.account_id, PROBE)
    enhanced = seeded.value("Enhanced", "premium")["id"]
    with pytest.raises(ActionError):
        actions.approve_investigation(inv["id"], "The broker means Enhanced.", seeded.value("Base", "premium")["id"])
    result = actions.approve_investigation(inv["id"], "The broker means Enhanced.", enhanced)
    assert (result["decision"]["value_id"], result["decision"]["action"]) == (enhanced, "approved")


def test_a_questioned_amount_that_is_not_recorded_is_repaired_then_stopped(seeded, script):
    unrecorded = submit(seeded, "no_error", "Base", "premium", "$12,000.00", "p1L6", questioned="$12,000.00")
    fake = script([unrecorded, unrecorded])
    inv = investigate(seeded.account_id, PROBE)
    assert "must be a recorded value of this account" in fake.calls[1]["messages"][-1]["content"][0]["content"]
    assert (inv["status"], inv["binding"]) == ("stopped", "bound")


def test_the_premium_amount_of_a_total_question_can_be_restated_to_the_total(seeded, script):
    complaint = "For Base we only pay the $21,500.00 premium, correct? Nothing else due at binding?"
    total = submit(seeded, "no_error", "Base", "total", "$22,624.00", "p2L9", questioned="$22,624.00")
    fake = script([total])
    inv = investigate(seeded.account_id, complaint)
    assert "judge that one" in fake.calls[0]["messages"][0]["content"][0]["text"]
    assert (inv["status"], inv["binding"], inv["value_id"]) == ("done", "restated", seeded.value("Base", "total")["id"])
    assert inv["binding_candidates"][0]["field"] == "premium"


# the clear case


def test_a_complaint_naming_one_recorded_value_is_bound_and_told_to_the_agent(seeded, script):
    fake = script([submit(seeded, "no_error", "Base", "premium", "$21,500.00", "p1L6")])
    inv = investigate(seeded.account_id, "Is the $21,500.00 premium right?")
    base = seeded.value("Base", "premium")
    assert (inv["binding"], inv["value_id"]) == ("bound", base["id"])
    assert [c["value_id"] for c in inv["binding_candidates"]] == [base["id"]]
    question = fake.calls[0]["messages"][0]["content"][0]["text"]
    assert "Is the $21,500.00 premium right?" in question
    assert "its amounts match only the premium recorded for option 'Base'" in question
    assert "probably the questioned value (questioned_value_text $21,500.00)" in question
    assert actions.approve_investigation(inv["id"], None)["decision"]["action"] == "approved"


def test_a_field_word_in_the_clause_picks_the_field(seed, script):
    seeded = seed(read_base_premium_as("$22,624.00", "p2L9"))  # the premium read from the total line
    script([])
    binding = agent.bind(seeded.account_id, "The $22,624.00 premium looks wrong.")
    assert (binding.kind, binding.value_id) == ("bound", seeded.value("Base", "premium")["id"])
    total = agent.bind(seeded.account_id, "Is the total of $22,624.00 right?")
    assert (total.kind, total.value_id) == ("bound", seeded.value("Base", "total")["id"])


def test_carrier_shorthand_names_the_field(seed):
    seeded = seed(read_base_premium_as("$22,624.00", "p2L9"))
    binding = agent.bind(seeded.account_id, "Prem. shows $22,624.00?")
    assert binding.value_id == seeded.value("Base", "premium")["id"]


def test_a_named_option_picks_between_equal_amounts(seed):
    seeded = seed(read_base_premium_as("$27,900.00", "p1L6"))
    binding = agent.bind(seeded.account_id, "The Base premium shows $27,900.00. Is that right?")
    assert (binding.kind, binding.value_id) == ("bound", seeded.value("Base", "premium")["id"])


def test_a_value_of_another_option_than_the_one_named_needs_confirmation(seeded, script):
    base = seeded.value("Base", "deductible")["id"]
    other = agent.bind(seeded.account_id, "The Enhanced deductible shows $5,000. Correct?")
    assert (other.kind, other.value_id) == ("mismatched", base)
    assert other.note == "the complaint names option Enhanced, not this value's"
    assert agent.bind(seeded.account_id, "The Base deductible shows $5,000. Correct?").kind == "bound"
    script([submit(seeded, "no_error", "Base", "deductible", "$5,000", "p1L12")])
    inv = investigate(seeded.account_id, "The Enhanced deductible shows $5,000. Correct?")
    for note, confirmed in ((None, None), ("Checked.", None), (None, base)):
        with pytest.raises(ActionError) as refused:
            actions.approve_investigation(inv["id"], note, confirmed)
        assert refused.value.code == 422
    assert actions.approve_investigation(inv["id"], "Checked.", base)["decision"]["value_id"] == base


def test_a_word_only_one_option_has_names_that_option():
    options = {"Primary $1M/$2M", "Primary $2M/$4M"}
    assert agent.options_named("A $5,000 deductible for the $2M/$4M option?", options) == {"Primary $2M/$4M"}
    assert agent.options_named("Is the primary deductible $5,000?", options) == set()


# the ambiguous case


def test_an_ambiguous_complaint_in_an_eval_run_is_unresolved_without_a_model_call(seed, script):
    seeded = seed(read_base_premium_as("$27,900.00", "p1L6"))
    fake = script([])
    inv = investigate(seeded.account_id, "The premium shows $27,900.00. Is that right?")
    assert fake.calls == []
    assert (inv["status"], inv["verdict"], inv["binding"], inv["value_id"]) == (
        "done",
        "insufficient_evidence",
        "ambiguous",
        None,
    )
    assert {c["option_name"] for c in inv["binding_candidates"]} == {"Base", "Enhanced"}
    assert "several recorded values" in inv["explanation"]
    assert actions.approve_investigation(inv["id"], None) == {"decision": None, "case": None}


def test_two_amounts_without_a_field_word_are_ambiguous(seeded):
    binding = agent.bind(seeded.account_id, "It says $21,500.00 but the carrier says $27,900.00.")
    assert binding.kind == "ambiguous"
    assert len(binding.candidates) == 2


def test_a_chosen_value_binds_the_complaint(seed, script):
    seeded = seed(read_base_premium_as("$27,900.00", "p1L6"))
    enhanced = seeded.value("Enhanced", "premium")
    fake = script([submit(seeded, "no_error", "Enhanced", "premium", "$27,900.00", "p1L6")])
    inv = investigate(seeded.account_id, "The premium shows $27,900.00. Is that right?", enhanced["id"])
    assert (inv["binding"], inv["value_id"], inv["verdict"]) == ("chosen", enhanced["id"], "no_error")
    assert (
        "The reviewer says it is about the premium recorded for option 'Enhanced'"
        in (fake.calls[0]["messages"][0]["content"][0]["text"])
    )


def test_a_chosen_value_cannot_be_restated(seed, script):
    seeded = seed(read_base_premium_as("$27,900.00", "p1L6"))
    base = seeded.value("Base", "premium")
    other = submit(seeded, "no_error", "Base", "total", "$22,624.00", "p2L9", questioned="$22,624.00")
    fake = script([other, other])
    inv = investigate(seeded.account_id, "The premium shows $27,900.00.", base["id"])
    assert "must be the value under question, $27,900" in fake.calls[1]["messages"][-1]["content"][0]["content"]
    assert (inv["status"], inv["binding"], inv["value_id"]) == ("stopped", "chosen", base["id"])


# approval only ever writes a decision on the bound value


def test_approval_never_corrects_a_value_other_than_the_bound_one(seed, script):
    seeded = seed(read_base_premium_as("$22,624.00", "p2L9"))
    elsewhere = submit(seeded, "confirmed_error", "Enhanced", "premium", "$27,900.00", "p1L6", questioned="$22,624.00")
    fake = script([elsewhere, elsewhere])
    inv = investigate(seeded.account_id, "The $22,624.00 premium looks wrong.")
    assert "must stay on the questioned value" in fake.calls[1]["messages"][-1]["content"][0]["content"]
    assert (inv["status"], inv["value_id"]) == ("stopped", seeded.value("Base", "premium")["id"])
    with pytest.raises(ActionError):
        actions.approve_investigation(inv["id"], None)
    assert store.rows("SELECT * FROM decisions") == []


# the finding keeps the whole subject, not only its amount


def two_carriers(new_account, script):
    """dev-05 (Summit) and dev-07 (Tidewater) in one account: unrelated quotes."""
    account_id = new_account()
    summit = review.add_document(account_id, sample("dev-05"), "summit.pdf", "upload")
    tidewater = review.add_document(account_id, sample("dev-07"), "tidewater.pdf", "upload")
    parsed = pdf.parse(sample("dev-07"))
    other = {
        "carrier": cited(parsed, "p1L1", "Tidewater Insurance"),
        "quote_number": cited(parsed, "p1L3", "Q-19330"),
        "version_date": cited(parsed, "p1L3", "2026-11-17"),
        "options": [
            option(parsed, "Base", {"premium": ("p1L6", "$6,400.00"), "general_aggregate": ("p1L8", "$2,000,000")})
        ],
        "notes": [],
    }
    script([record_quote(summit_payload(pdf.parse(sample("dev-05")))), record_quote(other)])
    run_id = review.start_run(account_id, MODEL)
    review.run_extraction(run_id)
    value = store.get(
        "SELECT * FROM field_values WHERE run_id = ? AND document_id = ? AND option_name = ? AND field = ?",
        run_id,
        summit,
        "Base",
        "premium",
    )
    return account_id, summit, tidewater, value


def finding_at(document_id, option_name, field, value, line, questioned):
    args = {
        "verdict": "confirmed_error",
        "explanation": "Another value.",
        "document_id": document_id,
        "option_name": option_name,
        "field": field,
        "proposed_value_text": value,
        "questioned_value_text": questioned,
        "evidence": [{"document_id": document_id, "line_id": line, "quote": "x"}],
    }
    return reply([tool_use("submit_finding", args)])


def test_a_chosen_premium_cannot_be_rejected_by_another_carriers_aggregate(new_account, script):
    account_id, _, tidewater, premium = two_carriers(new_account, script)
    probe = finding_at(tidewater, "Base", "general_aggregate", "$2,000,000", "p1L8", "$21,500.00")
    fake = script([probe, probe])
    inv = investigate(account_id, "The $21,500.00 premium looks wrong.", premium["id"])
    assert inv["status"] == "stopped"
    assert "must stay on the questioned value" in fake.calls[1]["messages"][-1]["content"][0]["content"]
    with pytest.raises(ActionError):
        actions.approve_investigation(inv["id"], "ok", premium["id"])
    assert store.rows("SELECT * FROM decisions") == []


@pytest.mark.parametrize("complaint", [None, "Is the $21,500.00 premium right?"])
@pytest.mark.parametrize(
    ("option_name", "field", "value", "line"),
    [("Base", "total", "$22,624.00", "p2L9"), ("Enhanced", "premium", "$27,900.00", "p1L6")],
)
def test_another_field_or_option_is_refused(seeded, script, complaint, option_name, field, value, line):
    premium = seeded.value("Base", "premium")
    other = finding_at(seeded.doc_id, option_name, field, value, line, "$21,500.00")
    script([other, other])
    inv = investigate(seeded.account_id, complaint, None if complaint else premium["id"])
    assert (inv["status"], inv["value_id"]) == ("stopped", premium["id"])


def test_a_finding_that_answers_with_the_wrong_document_is_refused_at_approval_too(new_account, script):
    account_id, _, tidewater, premium = two_carriers(new_account, script)
    inv_id = agent.start(account_id, MODEL, premium["id"], None, simulated=False)
    finding = {"verdict": "confirmed_error", "document_id": tidewater, "option_name": "Base", "field": "premium"}
    store.update(
        "investigations",
        inv_id,
        status="done",
        verdict="confirmed_error",
        proposal_verified=1,
        finding=finding | {"proposed_value_text": "$6,400.00", "checked_on": [tidewater, "p1L6"]},
    )
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, "ok")
    assert refused.value.code == 409
    assert store.rows("SELECT * FROM decisions") == []


def test_the_newer_revision_of_the_same_quote_may_replace_the_value(new_account, script):
    account_id = westbrook(new_account, script)
    old, new = store.rows("SELECT * FROM field_values WHERE field = 'premium' ORDER BY id")
    script([finding_at(new["document_id"], "Quote", "premium", "$16,750.00", "p1L14", "$18,200.00")])
    inv = investigate(account_id, "Is the $18,200.00 premium current?", old["id"])
    assert (inv["status"], inv["verdict"], inv["proposal_verified"]) == ("done", "confirmed_error", 1)
    result = actions.approve_investigation(inv["id"], None)
    assert (result["decision"]["value_id"], result["decision"]["action"]) == (old["id"], "rejected")


def test_a_restated_value_must_be_a_complete_recorded_subject(seeded, script):
    no_place = finding_at(seeded.doc_id, "Enhanced", "premium", "$27,900.00", "p1L6", "$27,900.00")
    no_place.content[0]["input"]["document_id"] = None  # names the option and field but not the document
    fake = script([no_place, no_place])
    inv = investigate(seeded.account_id, PROBE)
    assert "must be a recorded value of this account" in fake.calls[1]["messages"][-1]["content"][0]["content"]
    assert (inv["status"], inv["binding"]) == ("stopped", "bound")


# no candidates


def test_a_complaint_with_no_recorded_amount_keeps_the_old_rule_and_needs_a_note(seeded, script):
    script([submit(seeded, "no_error", "Base", "premium", "$21,500.00", "p1L6")])
    inv = investigate(seeded.account_id, "Client says the Base price we sent is way off.")
    assert (inv["binding"], inv["value_id"], inv["verdict"]) == ("none", None, "no_error")
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv["id"], None)
    assert refused.value.code == 422
    result = actions.approve_investigation(inv["id"], "The Base premium is the only price on the quote.")
    assert result["decision"]["value_id"] == seeded.value("Base", "premium")["id"]


# quote versions


def westbrook(new_account, script):
    """An account with two versions of one quote; the premium and the occurrence limit are the values read."""
    account_id = new_account()
    replies = []
    for name, date in (("westbrook-Q-30962.pdf", "2026-11-04"), ("westbrook-Q-30962-r2.pdf", "2026-11-12")):
        review.add_document(account_id, sample("dev-03", name), name, "upload")
        parsed = pdf.parse(sample("dev-03", name))
        amount = parsed.line("p1L14").text.split()[-1]
        payload = {
            "carrier": NULL,
            "quote_number": cited(parsed, "p1L2", "Q-30962"),
            "version_date": cited(parsed, "p1L3", date),
            "options": [
                option(parsed, "Quote", {"premium": ("p1L14", amount), "each_occurrence": ("p1L9", "$1,000,000")})
            ],
            "notes": [],
        }
        replies.append(record_quote(payload))
    script(replies)
    review.run_extraction(review.start_run(account_id, MODEL))
    return account_id


def test_a_superseded_version_counts_only_when_no_current_value_matches(new_account, script):
    account_id = westbrook(new_account, script)
    old = agent.bind(account_id, "Is the $18,200.00 premium right?")
    assert (old.kind, old.candidates[0]["filename"], old.candidates[0]["superseded"]) == (
        "bound",
        "westbrook-Q-30962.pdf",
        True,
    )
    both = agent.bind(account_id, "Is the each occurrence limit $1,000,000?")
    assert (both.kind, both.candidates[0]["filename"]) == ("bound", "westbrook-Q-30962-r2.pdf")


# the complaint's own words name another subject than the value its amount matched


def test_a_clause_naming_another_option_than_the_matched_value_needs_confirmation(seeded, script):
    complaint = "Base each occurrence is recorded as $2,000,000, which looks like the Enhanced number. Please check."
    enhanced = seeded.value("Enhanced", "each_occurrence")["id"]
    fake = script([finding_at(seeded.doc_id, "Enhanced", "each_occurrence", "$2,000,000", "p1L7", "$2,000,000")])
    fake.replies[0].content[0]["input"]["verdict"] = "no_error"
    inv = investigate(seeded.account_id, complaint)
    assert (inv["binding"], inv["value_id"], inv["verdict"]) == ("mismatched", enhanced, "no_error")
    assert "names option Base" in inv["binding_note"]
    assert "may be about another value" in fake.calls[0]["messages"][0]["content"][0]["text"]
    for note, confirmed in ((None, None), ("Checked.", None), (None, enhanced)):
        with pytest.raises(ActionError) as refused:
            actions.approve_investigation(inv["id"], note, confirmed)
        assert refused.value.code == 422
    result = actions.approve_investigation(inv["id"], "The broker means Enhanced after all.", enhanced)
    assert result["decision"]["value_id"] == enhanced


def test_a_complaint_naming_another_document_than_the_matched_value_needs_confirmation(new_account, script):
    account_id = westbrook(new_account, script)
    binding = agent.bind(account_id, "The R2 premium was recorded as $18,200.00, which looks like the old number.")
    assert (binding.kind, binding.candidates[0]["filename"]) == ("mismatched", "westbrook-Q-30962.pdf")
    assert binding.note == "the complaint names westbrook-Q-30962-r2.pdf"


def test_a_complaint_naming_the_matched_values_own_subject_needs_no_confirmation(seeded, new_account, script):
    assert agent.bind(seeded.account_id, "Enhanced each occurrence is $2,000,000. Right?").kind == "bound"
    account_id = westbrook(new_account, script)
    assert agent.bind(account_id, "The R2 premium was recorded as $16,750.00. Right?").kind == "bound"
    script([submit(seeded, "no_error", "Base", "premium", "$21,500.00", "p1L6")])
    inv = investigate(seeded.account_id, "The Base premium shows $21,500.00. Right?")
    assert inv["binding"] == "bound"
    assert actions.approve_investigation(inv["id"], None)["decision"]["action"] == "approved"


# eval scoring (evals/model_comparison.py)


def test_a_no_error_answer_on_the_claimed_original_file_is_in_the_right_place(new_account):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "evals"))
    from model_comparison import right_place

    account_id = new_account()
    original = store.insert(
        "documents",
        account_id=account_id,
        filename="orig.pdf",
        path="x",
        sha256="0" * 64,
        page_count=1,
        origin="upload",
        pages=[],
        text_ok=1,
        created_at=store.now(),
    )
    truth = {
        "documents": [
            {"file": "orig.pdf", "quote_number": "Q-1", "superseded": True},
            {"file": "rev.pdf", "quote_number": "Q-1-R1"},
        ]
    }
    case = {"claim": {"file": "orig.pdf", "option_name": "Plan A", "field": "general_aggregate"}}
    finding = {"option_name": "Plan A", "field": "general_aggregate", "checked_on": [original, "p1L1"]}
    assert right_place(finding | {"verdict": "no_error"}, case, truth)
    assert not right_place(finding | {"verdict": "confirmed_error"}, case, truth)


# ways out of a mismatched binding


def test_a_clause_naming_the_matched_option_and_another_one_needs_confirmation(seeded):
    complaint = "Base each occurrence is recorded as $2,000,000 and Enhanced is our other option."
    binding = agent.bind(seeded.account_id, complaint)
    assert (binding.kind, binding.value_id) == ("mismatched", seeded.value("Enhanced", "each_occurrence")["id"])
    assert binding.note == "the complaint names option Base"


def renewals(new_account, script):
    """original.pdf (dev-05) and two renewal files (dev-07) in one account."""
    account_id = new_account()
    review.add_document(account_id, sample("dev-05"), "original.pdf", "upload")
    for name in ("renewal-north.pdf", "renewal-south.pdf"):
        review.add_document(account_id, sample("dev-07"), name, "upload")
    parsed = pdf.parse(sample("dev-07"))
    tidewater = {
        "carrier": cited(parsed, "p1L1", "Tidewater Insurance"),
        "quote_number": cited(parsed, "p1L3", "Q-19330"),
        "version_date": cited(parsed, "p1L3", "2026-11-17"),
        "options": [option(parsed, "Base", {"premium": ("p1L6", "$6,400.00")})],
        "notes": [],
    }
    script(
        [record_quote(summit_payload(pdf.parse(sample("dev-05")))), record_quote(tidewater), record_quote(tidewater)]
    )
    review.run_extraction(review.start_run(account_id, MODEL))
    return account_id


def test_a_word_that_names_other_documents_only_needs_confirmation(new_account, script):
    binding = agent.bind(renewals(new_account, script), "The renewal premium is recorded as $21,500.00. Right?")
    assert (binding.kind, binding.candidates[0]["filename"]) == ("mismatched", "original.pdf")
    assert binding.note == "the complaint names renewal-north.pdf, renewal-south.pdf"


def test_a_whole_file_name_names_only_that_document(new_account, script):
    account_id = westbrook(new_account, script)
    other = agent.bind(account_id, "westbrook-Q-30962.pdf shows a premium of $16,750.00?")
    assert (other.kind, other.candidates[0]["filename"]) == ("mismatched", "westbrook-Q-30962-r2.pdf")
    assert other.note == "the complaint names westbrook-Q-30962.pdf"
    same = agent.bind(account_id, "westbrook-Q-30962-r2.pdf shows a premium of $16,750.00?")
    assert same.kind == "bound"


def test_a_finding_bound_before_the_subject_check_is_checked_at_approval(seeded, script):
    complaint = "Base each occurrence is recorded as $2,000,000, which looks like the Enhanced number."
    enhanced = seeded.value("Enhanced", "each_occurrence")["id"]
    fake = script([finding_at(seeded.doc_id, "Enhanced", "each_occurrence", "$2,000,000", "p1L7", "$2,000,000")])
    fake.replies[0].content[0]["input"]["verdict"] = "no_error"
    inv = investigate(seeded.account_id, complaint)
    store.update("investigations", inv["id"], binding="bound", binding_note=None)  # as stored before the rule
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv["id"], None)
    assert refused.value.code == 422
    assert "names option Base" in refused.value.detail
    assert store.get("SELECT binding FROM investigations WHERE id = ?", inv["id"])["binding"] == "mismatched"
    assert actions.approve_investigation(inv["id"], "Checked.", enhanced)["decision"]["value_id"] == enhanced


# names inside longer clauses


def reissue_pair(new_account, script, reissue_total="$10,758.40"):
    """GL-24018-R2.pdf and GL-24018-R2-reissue.pdf: both print quote number GL-24018-R2."""
    folder = Path(__file__).resolve().parents[2] / "samples/multi-quote/cs3-11"
    account_id = new_account()
    replies = []
    for name, dated, total in (
        ("GL-24018-R2.pdf", "06/24/2026", "$10,259.20"),
        ("GL-24018-R2-reissue.pdf", "07/02/2026", reissue_total),
    ):
        review.add_document(account_id, folder / name, name, "upload")
        parsed = pdf.parse(folder / name)
        payload = {
            "carrier": cited(parsed, "p1L1", "FENWICK & DRAY UNDERWRITING"),
            "quote_number": cited(parsed, "p1L3", "GL-24018-R2"),
            "version_date": cited(parsed, "p1L4", dated),
            "options": [option(parsed, "Plan 1", {"total": ("p1L16", total)})],
            "notes": [],
        }
        replies.append(record_quote(payload))
    script(replies)
    review.run_extraction(review.start_run(account_id, MODEL))
    return account_id


def test_a_file_name_with_its_extension_names_exactly_that_document(new_account, script):
    account_id = reissue_pair(new_account, script)
    other = agent.bind(account_id, "GL-24018-R2.pdf total is $10,758.40?")
    assert (other.kind, other.candidates[0]["filename"]) == ("mismatched", "GL-24018-R2-reissue.pdf")
    assert other.note == "the complaint names GL-24018-R2.pdf"
    assert agent.bind(account_id, "GL-24018-R2-reissue.pdf total is $10,758.40?").kind == "bound"


def test_another_option_in_the_amounts_sentence_counts_across_commas(seeded):
    complaint = "Base each occurrence is recorded, incorrectly, as $2,000,000; Enhanced is the other option."
    binding = agent.bind(seeded.account_id, complaint)
    assert (binding.kind, binding.value_id) == ("mismatched", seeded.value("Enhanced", "each_occurrence")["id"])


def test_a_finding_stored_as_none_is_bound_again_at_approval(seeded, script):
    enhanced = seeded.value("Enhanced", "each_occurrence")["id"]
    fake = script([finding_at(seeded.doc_id, "Enhanced", "each_occurrence", "$2,000,000", "p1L7", "$2,000,000")])
    fake.replies[0].content[0]["input"]["verdict"] = "no_error"
    inv = investigate(seeded.account_id, "For Base, each occurrence is recorded as $2,000,000")
    store.update("investigations", inv["id"], binding="none", value_id=None, binding_note=None)  # as stored before
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv["id"], "A note alone.")
    assert refused.value.code == 422
    stored = store.get("SELECT binding, binding_note, value_id FROM investigations WHERE id = ?", inv["id"])
    assert (stored["binding"], stored["value_id"]) == ("mismatched", None)
    assert stored["binding_note"] == "the complaint names option Base, not this value's"
    assert actions.approve_investigation(inv["id"], "Checked.", enhanced)["decision"]["value_id"] == enhanced


def test_approving_a_value_of_an_unclear_version_needs_a_note_even_if_stored_as_verified(new_account, script):
    account_id = reissue_pair(new_account, script)
    value = store.get(
        "SELECT v.id FROM field_values v JOIN documents d ON d.id = v.document_id "
        "WHERE d.account_id = ? AND d.filename = 'GL-24018-R2-reissue.pdf' AND v.field = 'total'",
        account_id,
    )
    store.update("field_values", value["id"], status="verified")  # as stored before both documents went to review
    with pytest.raises(ActionError) as refused:
        actions.decide(value["id"], "approved", None, None, None)
    assert refused.value.code == 422
    assert "current version" in refused.value.detail
    assert (
        actions.decide(value["id"], "approved", None, None, "Checked with the carrier.")["decision"]["action"]
        == "approved"
    )


# names anywhere in the complaint, and the unclear-version note on every decision


def test_names_after_an_abbreviation_still_count(seeded, new_account, script):
    option = agent.bind(seeded.account_id, "Base each occurrence is recorded, cf. Enhanced, as $2,000,000.")
    assert (option.kind, option.value_id) == ("mismatched", seeded.value("Enhanced", "each_occurrence")["id"])
    complaint = "GL-24018-R2.pdf total is recorded, cf. GL-24018-R2-reissue.pdf, as $10,758.40."
    document = agent.bind(reissue_pair(new_account, script), complaint)
    assert (document.kind, document.note) == ("mismatched", "the complaint names GL-24018-R2.pdf")


def test_rebinding_at_approval_reads_names_anywhere_in_the_complaint(new_account, script):
    account_id = reissue_pair(new_account, script)
    reissue = store.get("SELECT * FROM field_values WHERE field = 'total' AND value_cents = 1075840")
    complaint = "GL-24018-R2.pdf total is recorded, cf. GL-24018-R2-reissue.pdf, as $10,758.40."
    no_error = finding_at(reissue["document_id"], "Plan 1", "total", "$10,758.40", "p1L16", "$10,758.40")
    no_error.content[0]["input"]["verdict"] = "no_error"
    script([no_error])
    inv = investigate(account_id, complaint)
    store.update("investigations", inv["id"], binding="bound", binding_note=None)  # as stored before the rule
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv["id"], "Checked.")
    assert "confirm_question_value_id" in refused.value.detail


def unclear_correction(new_account, script):
    """The reissue's Plan 1 total read from the Plan 2 column, in a pair whose versions are unclear."""
    account_id = reissue_pair(new_account, script, reissue_total="$12,672.00")
    value = store.get("SELECT * FROM field_values WHERE field = 'total' AND value_cents = 1267200")
    assert actions.version_unclear(value, account_id)
    return account_id, value


def test_an_investigation_correction_on_an_unclear_version_needs_a_note(new_account, script):
    account_id, value = unclear_correction(new_account, script)
    hashes = {str(d["id"]): d["sha256"] for d in store.rows("SELECT id, sha256 FROM documents")}
    finding = {
        "verdict": "confirmed_error",
        "document_id": value["document_id"],
        "option_name": "Plan 1",
        "field": "total",
        "proposed_value_text": "$10,758.40",
        "checked_on": [value["document_id"], "p1L16"],
    }
    inv_id = store.insert(
        "investigations",
        account_id=account_id,
        value_id=value["id"],
        simulated=0,
        model=MODEL,
        status="done",
        verdict="confirmed_error",
        proposal_verified=1,  # stored before the unclear-version rule
        document_hashes=hashes,
        finding=finding,
        binding="flagged",
        created_at=store.now(),
    )
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, None)
    assert (refused.value.code, refused.value.detail) == (422, actions.UNCLEAR_VERSION)
    assert actions.approve_investigation(inv_id, "R2 reissue is current.")["decision"]["action"] == "corrected"


@pytest.mark.parametrize(("action", "text", "line"), [("corrected", "$10,758.40", "p1L16"), ("rejected", None, None)])
def test_a_hand_decision_on_an_unclear_version_needs_a_note(new_account, script, action, text, line):
    _, value = unclear_correction(new_account, script)
    with pytest.raises(ActionError) as refused:
        actions.decide(value["id"], action, text, line, None)
    assert refused.value.detail == actions.UNCLEAR_VERSION
    assert actions.decide(value["id"], action, text, line, "Checked.")["decision"]["action"] == action


def test_a_file_name_does_not_hide_other_document_words(new_account, script):
    complaint = "The renewal premium was wrongly copied as $21,500.00 from original.pdf. Please check the renewal."
    binding = agent.bind(renewals(new_account, script), complaint)
    assert (binding.kind, binding.candidates[0]["filename"]) == ("mismatched", "original.pdf")
    assert binding.note == "the complaint names renewal-north.pdf, renewal-south.pdf"
