import pytest
from helpers import MODEL, reply, sample, summit_payload, tool_use

from studio import actions, agent, pdf, store
from studio.actions import ActionError


def fix_occurrence(seeded, value="$1,000,000", line="p1L7"):
    value_id = seeded.value("Base", "each_occurrence")["id"]
    return actions.decide(value_id, "corrected", value, line, "fixed")


def count(table):
    return store.get(f"SELECT COUNT(*) AS n FROM {table}")["n"]


def snapshot(value):
    return {k: value[k] for k in ("value_text", "value_cents", "line_id", "quote", "status", "checks")}


# decide


def test_a_correction_that_fails_a_discrepancy_check_is_refused(seeded_wrong):
    with pytest.raises(ActionError) as refused:
        fix_occurrence(seeded_wrong, "$2,000,000", "p1L8")
    assert refused.value.code == 422
    assert refused.value.detail.startswith("The correction does not hold up")
    assert (count("decisions"), count("regression_cases")) == (0, 0)


def test_a_correction_in_the_wrong_column_is_refused(seeded_wrong):
    with pytest.raises(ActionError, match="'Enhanced', not 'Base'"):
        fix_occurrence(seeded_wrong, "$2,000,000", "p1L7")


def test_a_correction_needs_a_value_and_a_line(seeded_wrong):
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    with pytest.raises(ActionError) as refused:
        actions.decide(value_id, "corrected", "$1,000,000", None, None)
    assert refused.value.code == 422


def test_an_accepted_correction_stores_a_decision(seeded_wrong):
    decision = fix_occurrence(seeded_wrong)["decision"]
    assert (decision["action"], decision["value_cents"], decision["line_id"]) == ("corrected", 100_000_000, "p1L7")
    doc = store.get("SELECT sha256 FROM documents WHERE id = ?", seeded_wrong.doc_id)
    assert decision["document_sha256"] == doc["sha256"]
    assert decision["note"] == "fixed"


def test_an_accepted_correction_creates_a_case_with_the_original_kept(seeded_wrong):
    case = fix_occurrence(seeded_wrong)["case"]
    assert (case["expected_cents"], case["expected_line_id"]) == (100_000_000, "p1L7")
    assert case["original"]["value_text"] == "$2,000,000"
    assert case["original"]["line_id"] == "p1L8"
    assert case["original"]["status"] == "discrepancy"
    assert case["title"] == "Base each occurrence: $2,000,000 should be $1,000,000"


def test_the_original_value_row_is_not_changed_by_a_correction(seeded_wrong):
    before = seeded_wrong.value("Base", "each_occurrence")
    fix_occurrence(seeded_wrong)
    assert seeded_wrong.value("Base", "each_occurrence") == before


def test_approving_a_value_creates_no_case(seeded):
    value_id = seeded.value("Base", "premium")["id"]
    result = actions.decide(value_id, "approved", None, None, "looks right")
    assert result["decision"]["action"] == "approved"
    assert result["decision"]["value_cents"] == 2_150_000
    assert (result["case"], count("regression_cases")) == (None, 0)


def test_correcting_to_the_same_value_creates_no_case(seeded):
    value_id = seeded.value("Base", "premium")["id"]
    result = actions.decide(value_id, "corrected", "$21,500.00", "p1L6", None)
    assert (result["decision"]["action"], result["case"]) == ("corrected", None)


def test_rejecting_creates_no_case(seeded_wrong):
    result = actions.decide(seeded_wrong.value("Base", "each_occurrence")["id"], "rejected", None, None, None)
    assert (result["decision"]["action"], result["case"]) == ("rejected", None)


def test_an_unknown_action_is_a_400(seeded):
    with pytest.raises(ActionError) as refused:
        actions.decide(seeded.value("Base", "premium")["id"], "shrug", None, None, None)
    assert refused.value.code == 400


def test_an_unknown_value_is_a_404():
    with pytest.raises(ActionError) as refused:
        actions.decide(999, "approved", None, None, None)
    assert refused.value.code == 404


# replay


def replay(case_id, mode="checks"):
    return actions.replay(case_id, mode, MODEL)


def test_checks_replay_passes_when_the_checks_still_flag_the_wrong_value(seeded_wrong):
    case = fix_occurrence(seeded_wrong)["case"]
    result = replay(case["id"])
    assert (bool(result["passed"]), result["mode"], result["cost_usd"]) == (True, "checks", 0)
    assert result["detail"].startswith("Today's checks flag it (discrepancy)")
    assert count("replays") == 1


def test_checks_replay_fails_when_the_checks_accept_the_wrong_value(seeded_wrong):
    case = fix_occurrence(seeded_wrong)["case"]
    accepted = snapshot(seeded_wrong.value("Base", "premium"))
    store.update("regression_cases", case["id"], field="premium", original={**case["original"], **accepted})
    result = replay(case["id"])
    assert bool(result["passed"]) is False
    assert "accept the original wrong value $21,500.00" in result["detail"]


def test_checks_replay_of_a_missing_value_passes(seeded):
    original = {**snapshot(seeded.value("Base", "deductible")), "value_text": None, "status": "missing"}
    case_id = store.insert(
        "regression_cases",
        account_id=seeded.account_id,
        document_id=seeded.doc_id,
        option_name="Base",
        field="deductible",
        original=original,
        expected_cents=500_000,
        decision_id=1,
        title="t",
        created_at=store.now(),
    )
    assert bool(replay(case_id)["passed"]) is True


def test_replay_of_an_unknown_case_is_a_404():
    with pytest.raises(ActionError) as refused:
        replay(99)
    assert refused.value.code == 404


def extract_reply(value):
    payload = summit_payload(pdf.parse(sample("dev-05")))
    payload["options"][0]["each_occurrence"]["value_text"] = value
    return reply([tool_use("record_quote", payload)], 0.005)


def test_extract_replay_fails_while_the_model_still_reads_the_old_value(seeded_wrong, script):
    case = fix_occurrence(seeded_wrong)["case"]
    script([extract_reply("$2,000,000")])
    result = replay(case["id"], "extract")
    assert bool(result["passed"]) is False
    assert result["detail"].startswith("The new extraction reads $2,000,000")
    assert result["cost_usd"] == 0.005


def test_extract_replay_passes_once_the_model_reads_the_approved_value(seeded_wrong, script):
    case = fix_occurrence(seeded_wrong)["case"]
    script([extract_reply("$1,000,000")])
    assert bool(replay(case["id"], "extract")["passed"]) is True


def test_extract_replay_reports_a_failed_extraction(seeded_wrong, script):
    case = fix_occurrence(seeded_wrong)["case"]
    script([reply([{"type": "text", "text": "no"}])], repeat=True)
    result = replay(case["id"], "extract")
    assert bool(result["passed"]) is False
    assert result["detail"].startswith("Extraction failed")


# approving an investigation


def make_investigation(seeded, **fields):
    hashes = {str(d["id"]): d["sha256"] for d in store.rows("SELECT id, sha256 FROM documents")}
    row = {
        "account_id": seeded.account_id,
        "value_id": seeded.value("Base", "each_occurrence")["id"],
        "simulated": 0,
        "model": MODEL,
        "status": "done",
        "verdict": "confirmed_error",
        "proposal_verified": 1,
        "document_hashes": hashes,
        "finding": {
            "document_id": seeded.doc_id,
            "option_name": "Base",
            "field": "each_occurrence",
            "proposed_value_text": "$1,000,000",
            "checked_on": [seeded.doc_id, "p1L7"],
        },
        "created_at": store.now(),
    }
    return store.insert("investigations", **{**row, **fields})


def test_approval_applies_a_verified_correction_and_makes_a_case(seeded_wrong):
    inv_id = make_investigation(seeded_wrong)
    result = actions.approve_investigation(inv_id, "ok")
    assert result["decision"]["action"] == "corrected"
    assert result["decision"]["investigation_id"] == inv_id
    assert result["case"]["investigation_id"] == inv_id
    inv = store.get("SELECT * FROM investigations WHERE id = ?", inv_id)
    assert (inv["review"], inv["review_note"]) == ("approved", "ok")


def test_approval_finds_the_value_for_a_complaint_investigation(seeded_wrong):
    inv_id = make_investigation(seeded_wrong, value_id=None, complaint="occurrence looks wrong")
    with pytest.raises(ActionError) as unbound:  # nothing bound the complaint to a value: the reviewer says why
        actions.approve_investigation(inv_id, None)
    assert unbound.value.code == 422
    assert actions.approve_investigation(inv_id, "Checked by hand")["case"]["expected_cents"] == 100_000_000


def test_approval_is_refused_when_the_documents_changed(seeded_wrong):
    inv_id = make_investigation(seeded_wrong, document_hashes={str(seeded_wrong.doc_id): "0" * 64})
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, None)
    assert refused.value.code == 409
    assert "documents changed" in refused.value.detail
    assert (count("decisions"), store.get("SELECT review FROM investigations")["review"]) == (0, "pending")


def test_approval_is_refused_when_a_document_was_added(seeded_wrong):
    inv_id = make_investigation(seeded_wrong)
    store.insert(
        "documents",
        account_id=seeded_wrong.account_id,
        filename="new.pdf",
        path="x",
        sha256="1" * 64,
        page_count=1,
        origin="upload",
        pages=[],
        text_ok=1,
        created_at=store.now(),
    )
    with pytest.raises(ActionError, match="documents changed"):
        actions.approve_investigation(inv_id, None)


def test_an_unverified_confirmed_error_cannot_be_approved(seeded_wrong):
    inv_id = make_investigation(seeded_wrong, proposal_verified=0)
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, None)
    assert refused.value.code == 409
    assert "failed a check" in refused.value.detail
    assert count("decisions") == 0


WARNING_ONLY = [
    {"name": "on_page", "passed": True, "severity": "discrepancy", "detail": "The quoted text is on page 1."},
    {"name": "amendment_mention", "passed": False, "severity": "review", "detail": "Line p3L5 may change this."},
]


def test_a_finding_with_only_warnings_needs_a_reason_to_be_approved(seeded_wrong):
    inv_id = make_investigation(seeded_wrong, proposal_verified=0, proposal_checks=WARNING_ONLY)
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, "  ")
    assert refused.value.code == 422 and count("decisions") == 0
    result = actions.approve_investigation(inv_id, "Endorsement 2 applies from binding.")
    assert result["decision"]["action"] == "corrected" and result["case"] is not None


def test_a_finding_that_fails_a_check_cannot_be_approved_even_with_a_reason(seeded_wrong):
    failing = [*WARNING_ONLY, {"name": "label_matches", "passed": False, "severity": "discrepancy", "detail": "x"}]
    inv_id = make_investigation(seeded_wrong, proposal_verified=0, proposal_checks=failing)
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, "I am sure.")
    assert refused.value.code == 409 and count("decisions") == 0


def test_no_error_approval_approves_the_value_without_a_case(seeded):
    inv_id = make_investigation(seeded, verdict="no_error", proposal_verified=1)
    result = actions.approve_investigation(inv_id, None)
    assert (result["decision"]["action"], result["case"]) == ("approved", None)


def test_an_unchecked_no_error_finding_cannot_be_approved(seeded):
    # A "no error" with no evidence that passes the checks must not approve the value in one click.
    inv_id = make_investigation(seeded, verdict="no_error", proposal_verified=0)
    with pytest.raises(actions.ActionError) as exc:
        actions.approve_investigation(inv_id, None)
    assert exc.value.code == 409


def test_insufficient_evidence_approval_only_closes_the_review(seeded):
    inv_id = make_investigation(seeded, verdict="insufficient_evidence", proposal_verified=0)
    assert actions.approve_investigation(inv_id, None) == {"decision": None, "case": None}
    assert store.get("SELECT review FROM investigations")["review"] == "approved"


def test_a_proposal_from_an_unrelated_document_is_refused(seeded_wrong):
    finding = {
        "verdict": "confirmed_error",
        "document_id": 77,
        "option_name": "Base",
        "field": "each_occurrence",
        "checked_on": [77, "p1L7"],
        "proposed_value_text": "$1,000,000",
    }
    with pytest.raises(ActionError) as refused:  # only a newer revision may replace the value
        actions.approve_investigation(make_investigation(seeded_wrong, finding=finding), None)
    assert refused.value.code == 409
    assert count("decisions") == 0


@pytest.mark.parametrize("fields", [{"status": "running"}, {"review": "rejected"}])
def test_only_a_finished_unreviewed_investigation_can_be_approved(seeded, fields):
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(make_investigation(seeded, **fields), None)
    assert refused.value.code == 409


def test_approving_an_unknown_investigation_is_a_404():
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(5, None)
    assert refused.value.code == 404


def test_approving_a_real_agent_finding_creates_the_case(seeded_wrong, script):
    submit = {
        "verdict": "confirmed_error",
        "explanation": "x",
        "document_id": seeded_wrong.doc_id,
        "option_name": "Base",
        "field": "each_occurrence",
        "proposed_value_text": "$1,000,000",
        "evidence": [{"document_id": seeded_wrong.doc_id, "line_id": "p1L7", "quote": "Each Occurrence"}],
    }
    script([reply([tool_use("submit_finding", submit)])])
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    inv_id = agent.start(seeded_wrong.account_id, MODEL, value_id, None, simulated=False)
    agent.Investigation(inv_id).run()
    assert store.get("SELECT proposal_verified FROM investigations")["proposal_verified"] == 1
    assert actions.approve_investigation(inv_id, None)["case"] is not None


def test_no_error_approval_needs_the_same_value_the_agent_checked(seeded):
    # Final review: a "no error" that verified $2,000,000 must not approve a table value of $1,000,000.
    finding = {
        "document_id": seeded.doc_id,
        "option_name": "Base",
        "field": "each_occurrence",
        "proposed_value_text": "$2,000,000",
        "checked_on": [seeded.doc_id, "p1L8"],
    }
    inv_id = make_investigation(seeded, verdict="no_error", finding=finding)
    with pytest.raises(actions.ActionError) as exc:
        actions.approve_investigation(inv_id, None)
    assert exc.value.code == 409


def test_a_warning_only_finding_without_a_checked_line_is_refused(seeded_wrong):
    finding = {
        "document_id": seeded_wrong.doc_id,
        "option_name": "Base",
        "field": "each_occurrence",
        "proposed_value_text": "$1,000,000",
        "checked_on": None,
    }
    inv_id = make_investigation(seeded_wrong, proposal_verified=0, proposal_checks=WARNING_ONLY, finding=finding)
    with pytest.raises(ActionError) as refused:
        actions.approve_investigation(inv_id, "Endorsement applies.")
    assert refused.value.code == 409 and count("decisions") == 0
