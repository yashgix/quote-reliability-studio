"""API workflows: complaint binding at the door, replay history, current counts and actions tied to one run."""

import pytest
from helpers import MODEL, record_quote, sample, summit_payload
from test_agent import finding
from test_complaint_binding import PROBE, investigate, read_base_premium_as, submit, westbrook

from studio import actions, agent, pdf, review, store, views
from studio import app as studio_app


@pytest.fixture
def idle(api_key, monkeypatch):
    """Model access counts as ready, and background jobs never start."""
    monkeypatch.setattr(studio_app, "background", lambda *_: None)


def rerun(seeded, script, edit=None):
    """A second done extraction of the same account; the first run's values are replaced."""
    payload = summit_payload(pdf.parse(sample("dev-05")))
    if edit:
        edit(payload)
    script([record_quote(payload)])
    run_id = review.start_run(seeded.account_id, MODEL)
    review.run_extraction(run_id)
    return run_id


# complaint binding


def test_an_ambiguous_complaint_is_a_409_with_the_candidates(client, seed, idle):
    seeded = seed(read_base_premium_as("$27,900.00", "p1L6"))
    body = {"account_id": seeded.account_id, "complaint": "The premium shows $27,900.00. Is that right?"}
    for simulated in (False, True):
        response = client.post("/api/investigations", json=body | {"simulated": simulated})
        assert response.status_code == 409
        candidates = response.json()["candidates"]
        assert {(c["option_name"], c["field"], c["value_cents"], c["page"]) for c in candidates} == {
            ("Base", "premium", 2_790_000, 1),
            ("Enhanced", "premium", 2_790_000, 1),
        }
    assert store.rows("SELECT id FROM investigations") == []


def test_the_reviewer_chooses_the_value_and_the_complaint_is_bound_to_it(client, seed, idle):
    seeded = seed(read_base_premium_as("$27,900.00", "p1L6"))
    base = seeded.value("Base", "premium")
    body = {"account_id": seeded.account_id, "complaint": "The premium shows $27,900.00.", "value_id": base["id"]}
    out = client.post("/api/investigations", json=body).json()
    assert (out["binding"], out["value_id"], out["complaint"]) == ("chosen", base["id"], body["complaint"])
    assert [c["value_id"] for c in out["binding_candidates"]] == [base["id"]]
    assert out["subject"]["id"] == base["id"]


def test_a_flagged_value_shows_its_binding(client, seeded, idle):
    value_id = seeded.value("Base", "premium")["id"]
    out = client.post("/api/investigations", json={"account_id": seeded.account_id, "value_id": value_id}).json()
    assert (out["binding"], out["value_id"]) == ("flagged", value_id)


def test_an_investigation_of_a_replaced_value_is_a_409(client, seeded, script, idle):
    old = seeded.value("Base", "premium")["id"]
    rerun(seeded, script)
    response = client.post("/api/investigations", json={"account_id": seeded.account_id, "value_id": old})
    assert response.status_code == 409
    assert "replaced" in response.json()["detail"]


# replay history and duplicate scenarios


def test_every_replay_is_kept_newest_first_and_a_failure_stays_visible(client, seeded_wrong, script):
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    first = actions.decide(value_id, "corrected", "$1,000,000", "p1L7", None)["case"]
    second = actions.decide(value_id, "corrected", "$1,000,000", "p1L7", None)["case"]
    wrong_again = summit_payload(pdf.parse(sample("dev-05")))
    wrong_again["options"][0]["each_occurrence"]["value_text"] = "$2,000,000"
    script([record_quote(wrong_again)])
    actions.replay(first["id"], "extract", MODEL)
    actions.replay(first["id"], "checks", MODEL)
    cases = {c["id"]: c for c in client.get("/api/regressions").json()}
    replays = cases[first["id"]]["replays"]
    assert [(r["mode"], r["passed"]) for r in replays] == [("checks", True), ("extract", False)]
    assert replays[1]["cost_usd"] > 0 and replays[0]["cost_usd"] == 0
    assert cases[first["id"]]["last_result"] == replays[0]
    assert cases[first["id"]]["scenario_key"] == cases[second["id"]]["scenario_key"]
    assert (
        cases[first["id"]]["scenario_case_ids"]
        == cases[second["id"]]["scenario_case_ids"]
        == [
            first["id"],
            second["id"],
        ]
    )
    assert cases[second["id"]]["replays"] == []
    assert len(store.rows("SELECT id FROM decisions")) == 2


# current and superseded counts


def test_counts_split_the_current_version_from_the_superseded_one(client, new_account, script):
    account_id = westbrook(new_account, script)
    account = client.get(f"/api/accounts/{account_id}").json()
    current, superseded = account["counts"]["current"], account["counts"]["superseded"]
    assert (current["values"], superseded["values"], current["missing"]) == (6, 6, 4)  # four fields left empty
    assert superseded["open"] >= 1  # the old version's values fail the latest-version check
    assert account["open_flags_current"] == current["open"]
    assert account["open_flags"] == current["open"] + superseded["open"]
    listed = next(a for a in client.get("/api/accounts").json() if a["id"] == account_id)
    assert listed["counts"] == account["counts"]


def test_a_decision_moves_a_value_from_open_to_decided(client, seeded_wrong):
    before = client.get(f"/api/accounts/{seeded_wrong.account_id}").json()["counts"]["current"]
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    client.post(f"/api/values/{value_id}/decision", json={"action": "rejected"})
    after = client.get(f"/api/accounts/{seeded_wrong.account_id}").json()["counts"]["current"]
    assert (after["open"], after["decided"]) == (before["open"] - 1, before["decided"] + 1)


def test_an_account_without_a_done_extraction_has_no_counts(client, new_account):
    account = client.get(f"/api/accounts/{new_account()}").json()
    assert (account["counts"], account["open_flags_current"], account["latest_done_run"]) == (None, 0, None)


# extraction states and run-scoped actions


def test_a_running_extraction_keeps_the_previous_values_current(client, seeded):
    store.insert(
        "runs",
        account_id=seeded.account_id,
        model=MODEL,
        prompt_version="v",
        status="running",
        started_at=store.now(),
    )
    account = client.get(f"/api/accounts/{seeded.account_id}").json()
    assert (account["latest_run"]["status"], account["latest_done_run"]["id"]) == ("running", seeded.run_id)
    values = client.get(f"/api/accounts/{seeded.account_id}/values").json()
    assert {v["run_id"] for v in values} == {seeded.run_id} and all(v["current"] for v in values)
    response = client.post(f"/api/values/{values[0]['id']}/decision", json={"action": "approved"})
    assert response.status_code == 200
    runs = client.get(f"/api/accounts/{seeded.account_id}/runs").json()
    assert [r["status"] for r in runs] == ["running", "done"]


def test_a_failed_extraction_leaves_the_last_done_run_in_place(client, seeded):
    store.insert(
        "runs",
        account_id=seeded.account_id,
        model=MODEL,
        prompt_version="v",
        status="failed",
        error="boom",
        started_at=store.now(),
    )
    account = client.get(f"/api/accounts/{seeded.account_id}").json()
    assert (account["latest_run"]["status"], account["latest_run"]["error"]) == ("failed", "boom")
    assert account["latest_done_run"]["id"] == seeded.run_id


def test_deciding_on_a_replaced_value_is_a_409(client, seeded, script):
    old = seeded.value("Base", "premium")
    rerun(seeded, script)
    assert client.get(f"/api/accounts/{seeded.account_id}/values").json()[0]["run_id"] != old["run_id"]
    response = client.post(f"/api/values/{old['id']}/decision", json={"action": "approved"})
    assert response.status_code == 409
    assert "replaced" in response.json()["detail"]
    assert store.rows("SELECT id FROM decisions") == []


def test_approving_an_investigation_of_a_replaced_value_is_refused(client, seeded_wrong, script):
    script([finding(seeded_wrong)])
    value_id = seeded_wrong.value("Base", "each_occurrence")["id"]
    inv_id = agent.start(seeded_wrong.account_id, MODEL, value_id, None, simulated=False)
    agent.Investigation(inv_id).run()
    rerun(seeded_wrong, script)
    subject = client.get(f"/api/investigations/{inv_id}").json()["subject"]
    assert subject["current"] is False
    response = client.post(f"/api/investigations/{inv_id}/approve", json={})
    assert response.status_code == 409
    assert store.get("SELECT review FROM investigations WHERE id = ?", inv_id)["review"] == "pending"


def test_a_restated_finding_is_approved_through_the_api_only_with_reason_and_confirmation(client, seeded, script):
    script([submit(seeded, "no_error", "Enhanced", "premium", "$27,900.00", "p1L6", questioned="$27,900.00")])
    inv = investigate(seeded.account_id, PROBE)
    out = client.get(f"/api/investigations/{inv['id']}").json()
    enhanced = seeded.value("Enhanced", "premium")["id"]
    assert (out["binding"], out["subject"]["id"], out["binding_candidates"][0]["option_name"]) == (
        "restated",
        enhanced,
        "Base",
    )
    url = f"/api/investigations/{inv['id']}/approve"
    assert client.post(url, json={"note": "The broker means Enhanced."}).status_code == 422
    body = {"note": "The broker means Enhanced.", "confirm_question_value_id": enhanced}
    assert client.post(url, json=body).json()["decision"]["value_id"] == enhanced


def test_a_running_investigation_cannot_be_rejected(client, seeded):
    inv_id = agent.start(seeded.account_id, MODEL, seeded.value("Base", "premium")["id"], None, False)
    response = client.post(f"/api/investigations/{inv_id}/reject", json={"note": "no"})
    assert response.status_code == 409
    assert store.get("SELECT review FROM investigations WHERE id = ?", inv_id)["review"] == "pending"
    store.update("investigations", inv_id, status="stopped")
    assert client.post(f"/api/investigations/{inv_id}/reject", json={}).json()["review"] == "rejected"


def test_a_carrier_printed_in_another_case_is_named_once(new_account):
    account_id = new_account()
    run_id = store.insert("runs", account_id=account_id, model=MODEL, prompt_version="v", status="done", started_at="t")
    for carrier in ("FENWICK & DRAY UNDERWRITING", "Fenwick &  Dray Underwriting", "Other Mutual"):
        store.insert(
            "extractions", run_id=run_id, document_id=1, output={"carrier": {"value_text": carrier}}, attempts=1
        )
    account = store.get("SELECT * FROM accounts WHERE id = ?", account_id)
    run = store.get("SELECT * FROM runs WHERE id = ?", run_id)
    assert views.names(account, run)["display_name"] == "FENWICK & DRAY UNDERWRITING & Other Mutual"
