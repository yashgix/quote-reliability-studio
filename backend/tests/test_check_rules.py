"""Money, labels, competing values, options, fee lines, versions, limits and app guards."""

import threading
import time
from types import SimpleNamespace

import pytest
from conftest import wrong_occurrence
from fastapi.testclient import TestClient
from helpers import (
    MODEL,
    NULL,
    cited,
    doc_view,
    make_pdf,
    record_quote,
    reply,
    sample,
    summit_payload,
    text,
    tool_use,
)

from studio import agent, checks, llm, pdf, review, store
from studio import app as studio_app
from studio.actions import replay
from studio.agent import Limits
from studio.agent_tools import AccountTools
from studio.checks import DocView
from studio.money import amounts, parse_cents


def synthetic(tmp_path, pages, options=("Quote",), **flags):
    return DocView(1, "s.pdf", pdf.parse(make_pdf(tmp_path / "s.pdf", pages)), list(options), **flags)


# 1. money


@pytest.mark.parametrize(
    ("text_", "cents"), [("-$100.00", -10_000), ("($100.00)", -10_000), ("total is $100.", 10_000)]
)
def test_credits_print_as_negative_amounts(text_, cents):
    assert amounts(text_) == [cents]
    assert parse_cents(text_) == cents


@pytest.mark.parametrize("text_", ["$1.234", "$100.00.50", "Q-30962", "Quote No. Q-41007"])
def test_malformed_numbers_and_quote_numbers_are_not_money(text_):
    assert amounts(text_) == []


# 2. labels


@pytest.mark.parametrize(
    ("label", "expected"),
    [
        ("Damage to Premises Rented (each occurrence)", set()),
        ("Privacy Event Mitigation Expense Aggregate Limit", set()),
        ("Aggregate Limit", {"general_aggregate"}),
        ("Per Occurrence", {"each_occurrence"}),
        ("General Aggregate Limit (Other than Products)", {"general_aggregate"}),
    ],
)
def test_limit_labels(label, expected):
    assert checks.label_fields(label) == expected


def test_each_amount_on_a_row_takes_its_own_label(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Premium $10,000"), (200, 100, "Deductible $5,000")]])
    line = doc.parsed.line("p1L1")
    words = checks.value_words(line, 500_000)
    assert checks.check_label(doc, line, words, "deductible").passed is True
    assert checks.check_label(doc, line, words, "premium").passed is False


def test_a_premium_claimed_from_the_deductible_amount_fails_the_label(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Premium $10,000"), (200, 100, "Deductible $5,000")]])
    line = doc.parsed.line("p1L1")
    found = checks.run_checks(doc, "Quote", "premium", "$5,000", "p1L1", line.text, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_paired_limits_match_by_position():
    doc = doc_view("dev-03", ["Quote"], "westbrook-Q-30962.pdf")
    line = doc.parsed.line("p1L9")
    occurrence, aggregate = checks.value_words(line, 100_000_000), checks.value_words(line, 200_000_000)
    assert checks.check_label(doc, line, occurrence, "each_occurrence").passed is True
    assert checks.check_label(doc, line, aggregate, "general_aggregate").passed is True
    assert checks.check_label(doc, line, occurrence, "general_aggregate").passed is False
    assert checks.check_label(doc, line, aggregate, "each_occurrence").passed is False


# 3. competing values


def compete(doc, field="total", cents=110_000, cited_line="p1L1", option_name="Quote"):
    return checks.check_competing(doc, option_name, field, cents, cited_line)


def test_a_different_amount_on_another_line_with_the_same_label_needs_review(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Total Payable $1,100"), (20, 130, "Total Payable $1,200")]])
    check = compete(doc)
    assert (check.passed, check.severity) == (False, "review")
    assert "p1L2" in check.detail


def test_the_same_amount_on_two_lines_does_not_compete(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Total Payable $1,100"), (20, 130, "Total Due $1,100")]])
    assert compete(doc).passed is True


def test_two_totals_on_the_cited_line_compete(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Summary total $1,100"), (250, 100, "Schedule total $1,200")]])
    assert compete(doc).passed is False


def test_a_minimum_earned_premium_is_not_a_competitor(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Annual Premium $1,100"), (20, 130, "Minimum Earned Premium $275")]])
    assert compete(doc, "premium").passed is True


def test_fee_lines_are_not_checked_for_competitors(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Policy Fee $100"), (20, 130, "Surplus Tax $120")]])
    check = compete(doc, "taxes_fees", 10_000)
    assert check.passed is None


def test_one_fee_line_is_not_the_total_of_taxes_and_fees(tmp_path):
    # a single fee among several must not pass as the total of taxes and fees
    doc = synthetic(tmp_path, [[(20, 100, "Policy Fee $100"), (20, 130, "Surplus Tax $120")]])
    found = checks.run_checks(doc, "Quote", "taxes_fees", "$100", "p1L1", "Policy Fee $100", {})
    assert next(c for c in found if c.name == "fees_complete").passed is False
    assert checks.status(found, True) == "needs_review"


def test_a_printed_total_of_taxes_and_fees_passes(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Policy Fee $100"), (20, 130, "Total Taxes and Fees $220")]])
    found = checks.run_checks(doc, "Quote", "taxes_fees", "$220", "p1L2", "Total Taxes and Fees $220", {})
    assert next(c for c in found if c.name == "fees_complete").passed is True


def test_an_option_named_inline_owns_the_value(tmp_path):
    doc = synthetic(
        tmp_path,
        [[(20, 60, "Option A"), (20, 100, "The annual premium for Option B is $9,850.00")]],
        options=("Option A", "Option B"),
    )
    line = doc.parsed.line("p1L2")
    assert checks.option_owner(doc, line, checks.value_words(line, 985_000)[0]) == "Option B"


def test_another_options_column_does_not_compete():
    doc = doc_view("dev-05", ["Base", "Enhanced"])
    assert checks.check_competing(doc, "Base", "premium", 2_150_000, "p1L6").passed is True
    assert checks.check_competing(doc, "Enhanced", "each_occurrence", 200_000_000, "p1L7").passed is True


def test_a_value_flagged_through_run_checks_needs_review(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Total Payable $1,100"), (20, 130, "Total Payable $1,200")]])
    found = checks.run_checks(doc, "Quote", "total", "$1,100", "p1L1", "Total Payable $1,100", {})
    assert checks.status(found, True) == "needs_review"


# 4. option ownership


def test_a_later_single_option_section_decides_ownership_below_a_grid(tmp_path):
    page = [
        (100, 100, "Base"),
        (300, 100, "Enhanced"),
        (20, 130, "Premium $1,000"),
        (20, 200, "Premier"),
        (100, 230, "Premium $9,000"),
    ]
    doc = synthetic(tmp_path, [page], ["Base", "Enhanced", "Premier"])
    line = doc.parsed.line("p1L4")
    word = checks.value_words(line, 900_000)[0]
    assert checks.option_owner(doc, line, word) == "Premier"
    assert checks.check_option(doc, line, [word], "Premier").passed is True
    above = doc.parsed.line("p1L2")
    assert checks.option_owner(doc, above, checks.value_words(above, 100_000)[0]) == "Base"


# 5. fee lines


def fee(line_id, value_text, label="Policy Fee"):
    return SimpleNamespace(line_id=line_id, value_text=value_text, label=label, quote=f"{label} {value_text}")


def fees_option(*lines, name="Option 1"):
    none = SimpleNamespace(value_text=None, line_id=None)
    fields = dict.fromkeys(
        ("premium", "taxes_fees", "total", "each_occurrence", "general_aggregate", "deductible"), none
    )
    return SimpleNamespace(option_name=name, fee_lines=list(lines), **fields)


def test_a_fee_line_listed_twice_gives_no_sum():
    option_ = fees_option(fee("p2L6", "$100"), fee("p2L6", "$100"), fee("p2L7", "$20"))
    assert "more than once" in review.fee_lines_problem(option_)
    assert review.option_cents(option_)["taxes_fees"] is None


def test_a_subtotal_listed_with_its_parts_gives_no_sum():
    option_ = fees_option(fee("p2L6", "$100", "Tax"), fee("p2L7", "$20"), fee("p2L8", "$120", "Subtotal"))
    assert "total of fees" in review.fee_lines_problem(option_)
    assert review.option_cents(option_)["taxes_fees"] is None


def test_independent_fees_that_happen_to_add_up_are_summed():
    # $100 = $50 + $50 by coincidence; only a printed total label marks a subtotal.
    option_ = fees_option(
        fee("p2L6", "$100", "Broker Fee"), fee("p2L7", "$50", "Policy Fee"), fee("p2L8", "$50", "Inspection Fee")
    )
    assert review.fee_lines_problem(option_) is None
    assert review.option_cents(option_)["taxes_fees"] == 20_000


def row(text):
    """A one-line page: the words of `text`, 40 points apart."""
    words = [SimpleNamespace(text=t, x0=50.0 * i, x1=50.0 * i + 30) for i, t in enumerate(text.split())]
    line = SimpleNamespace(id="p1L10", text=text, words=words)
    return SimpleNamespace(line=lambda line_id: line if line_id == "p1L10" else None)


def test_several_fees_on_one_table_row_are_summed():
    pdf_ = row("Option 1 $11,850.00 $250.00 $150.00 $428.75 $12,678.75")
    option_ = fees_option(fee("p1L10", "$250.00"), fee("p1L10", "$150.00"), fee("p1L10", "$428.75", "Tax"))
    assert review.fee_lines_problem(option_, pdf_) is None
    assert review.option_cents(option_, pdf_)["taxes_fees"] == 82_875


def test_one_printed_fee_cited_twice_on_a_row_gives_no_sum():
    pdf_ = row("Option 1 $11,850.00 $250.00 $150.00 $12,250.00")
    option_ = fees_option(fee("p1L10", "$250.00"), fee("p1L10", "$250.00", "Inspection Fee"), fee("p1L10", "$150.00"))
    assert "more than once" in review.fee_lines_problem(option_, pdf_)


def test_the_same_fee_amount_printed_twice_on_a_row_is_summed_twice():
    pdf_ = row("Option 1 $11,850.00 $250.00 $250.00 $12,350.00")
    option_ = fees_option(fee("p1L10", "$250.00"), fee("p1L10", "$250.00", "Inspection Fee"))
    assert review.fee_lines_problem(option_, pdf_) is None


def test_a_premium_print_does_not_license_a_second_fee():
    # The premium's $100 is not a second fee print: "Premium $100 Policy Fee $100 Admin Fee $50", fees $100, $100, $50.
    pdf_ = row("Option 1 $100.00 $100.00 $50.00 $350.00")
    option_ = fees_option(fee("p1L10", "$100.00"), fee("p1L10", "$100.00", "Admin"), fee("p1L10", "$50.00"))
    option_.premium = SimpleNamespace(value_text="$100.00", line_id="p1L10")
    assert "more than once" in review.fee_lines_problem(option_, pdf_)


def test_a_repeated_fee_off_the_options_own_row_counts_once():
    pdf_ = row("Policy Fee $100.00 $100.00")
    option_ = fees_option(fee("p1L10", "$100.00"), fee("p1L10", "$100.00", "Admin"))
    assert "more than once" in review.fee_lines_problem(option_, pdf_)


def test_plain_fee_lines_are_summed():
    option_ = fees_option(fee("p2L6", "$100"), fee("p2L7", "$20"))
    assert review.fee_lines_problem(option_) is None
    assert review.option_cents(option_)["taxes_fees"] == 12_000


def test_a_subtotal_among_the_fee_lines_stores_a_discrepancy_check(seed):
    parsed = pdf.parse(sample("dev-05"))

    def with_subtotal(payload):
        base = payload["options"][0]
        base["taxes_fees"] = NULL
        base["fee_lines"] = [cited(parsed, "p2L6", "$350.00"), cited(parsed, "p2L7", "$774.00")]
        base["fee_lines"].append(cited(parsed, "p2L8", "$1,124.00"))

    fees = seed(with_subtotal).value("Base", "taxes_fees")
    problem = next(c for c in fees["checks"] if c["name"] == "fee_lines_distinct")
    assert (problem["passed"], problem["severity"]) == (False, "discrepancy")
    assert fees["value_cents"] is None


# 6. unsettled versions


def test_unsettled_versions_make_latest_version_a_review(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Premium $1,000")]], versions_unsettled=True)
    check = checks.check_latest(doc)
    assert (check.passed, check.severity) == (None, "review")
    assert checks.status(checks.run_checks(doc, "Quote", "premium", "$1,000", "p1L1", None, {}), True) == "needs_review"


def test_a_document_that_failed_extraction_unsettles_the_others(new_account, script):
    account_id = new_account()
    review.add_document(account_id, sample("dev-05"), "summit.pdf", "upload")
    review.add_document(account_id, sample("dev-01"), "northwind.pdf", "upload")
    good = record_quote(summit_payload(pdf.parse(sample("dev-05"))))
    script([good, reply([text("no")]), reply([text("no")])])
    run_id = review.start_run(account_id, MODEL)
    review.run_extraction(run_id)
    premium = store.get(
        "SELECT * FROM field_values WHERE run_id = ? AND option_name = 'Base' AND field = 'premium'", run_id
    )
    latest = next(c for c in premium["checks"] if c["name"] == "latest_version")
    assert (latest["passed"], premium["status"]) == (None, "needs_review")


def test_a_fully_extracted_account_is_settled(seeded):
    assert seeded.value("Base", "premium")["status"] == "verified"


# 7. a supplied quote is kept


def check_with_quote(seeded, quote):
    tools = AccountTools(seeded.account_id)
    found = tools.checks_for(seeded.doc_id, "Base", "premium", "$21,500.00", "p1L6", quote)
    return next(c for c in found if c.name == "on_page")


def test_a_fabricated_quote_fails_on_page(seeded):
    assert check_with_quote(seeded, "Premium is $21,500.00, guaranteed").passed is False


def test_without_a_quote_the_cited_line_stands_in(seeded):
    assert check_with_quote(seeded, None).passed is True


def test_the_real_quote_passes(seeded):
    assert check_with_quote(seeded, "Annual Premium $21,500.00").passed is True


def test_an_empty_quote_is_not_replaced(seeded):
    assert check_with_quote(seeded, "").passed is False


# 8. deadlines and one call at a time


def run_agent(seeded, replies, limits):
    script_inv = agent.start(seeded.account_id, MODEL, None, "a complaint", simulated=False)
    agent.Investigation(script_inv, limits).run()
    return store.get("SELECT * FROM investigations WHERE id = ?", script_inv)


def submit(seeded):
    args = {
        "verdict": "no_error",
        "explanation": "fine",
        "document_id": None,
        "option_name": None,
        "field": None,
        "proposed_value_text": None,
        "evidence": [],
    }
    return tool_use("submit_finding", args, "f1")


def test_a_finding_that_arrives_after_the_deadline_is_not_taken(seeded, script, monkeypatch):
    original = AccountTools.run

    def slow(self, name, args):
        time.sleep(0.4)
        return original(self, name, args)

    monkeypatch.setattr(AccountTools, "run", slow)
    script([reply([tool_use("list_documents", {}), submit(seeded)])])
    inv = run_agent(seeded, None, Limits(deadline_s=0.3))
    assert (inv["status"], inv["verdict"]) == ("stopped", None)
    assert "before the finding was taken" in inv["stop_reason"]


def test_a_reply_that_arrives_after_the_deadline_is_not_taken(seeded, script, monkeypatch):
    fake = script([reply([submit(seeded)])])

    def late(*args, **kwargs):
        time.sleep(0.3)
        return fake(*args)

    monkeypatch.setattr(llm, "call", late)
    inv = run_agent(seeded, None, Limits(deadline_s=0.2))
    assert (inv["status"], inv["verdict"]) == ("stopped", None)
    assert "time limit" in inv["stop_reason"]


def test_each_model_call_gets_the_time_that_is_left(seeded, script, monkeypatch):
    fake = script([reply([submit(seeded)])])
    seen = []

    def spy(*args, timeout=None):
        seen.append(timeout)
        return fake(*args)

    monkeypatch.setattr(llm, "call", spy)
    run_agent(seeded, None, Limits(deadline_s=100))
    assert 90 < seen[0] <= 100


def test_waiting_for_another_call_counts_against_the_call_timeout(monkeypatch):
    sent = []
    monkeypatch.setattr(llm, "_send", lambda *a: sent.append(a))
    held = threading.Event()

    def hold():
        with llm._one_call:
            held.set()
            time.sleep(0.8)

    holder = threading.Thread(target=hold)
    holder.start()
    held.wait()
    with pytest.raises(llm.ModelError, match="time limit ran out"):
        llm.call(MODEL, "", [], [], timeout=1.5)
    holder.join()
    assert sent == []


def test_a_call_that_need_not_wait_keeps_its_whole_time(monkeypatch):
    monkeypatch.setattr(llm, "_send", lambda *a: a[-1] - time.monotonic())
    assert 3 < llm.call(MODEL, "", [], [], timeout=5) <= 5


# 9. extract replay checks the fresh evidence


def test_extract_replay_fails_when_the_fresh_value_cites_another_fields_line(seeded_wrong, script):
    from test_actions import fix_occurrence

    case = fix_occurrence(seeded_wrong)["case"]
    store.update("regression_cases", case["id"], expected_cents=200_000_000)
    payload = summit_payload(pdf.parse(sample("dev-05")))
    wrong_occurrence(payload)  # reads $2,000,000, which is the expectation, but from the aggregate line
    script([record_quote(payload)])
    result = replay(case["id"], "extract", MODEL)
    assert bool(result["passed"]) is False
    assert "evidence fails" in result["detail"]


# 10. app guards


def test_investigating_another_accounts_value_is_a_400(client, seeded, new_account):
    other = new_account("Other")
    value_id = seeded.value("Base", "premium")["id"]
    response = client.post("/api/investigations", json={"account_id": other, "value_id": value_id})
    assert response.status_code == 400
    assert "does not belong" in response.json()["detail"]


def test_a_body_over_the_limit_is_a_413(client):
    too_big = str(studio_app.MAX_UPLOAD_BYTES * 4 + 1)
    response = client.post("/api/accounts", content=b"{}", headers={"Content-Length": too_big})
    assert response.status_code == 413


def test_a_body_under_the_limit_gets_through(client):
    assert client.post("/api/accounts", json={"name": "ok"}).status_code == 200


def test_startup_fails_jobs_a_restart_cut_off(new_account):
    account_id = new_account()
    row = dict(account_id=account_id, model=MODEL, prompt_version="v", started_at="t")
    running = store.insert("runs", status="running", **row)
    done = store.insert("runs", status="done", **row)
    inv = dict(account_id=account_id, simulated=0, model=MODEL, document_hashes={}, created_at="t")
    live = store.insert("investigations", status="running", **inv)
    cancelling = store.insert("investigations", status="cancelling", **inv)
    finished = store.insert("investigations", status="done", **inv)
    with TestClient(studio_app.app):
        pass
    status = {
        t: {r["id"]: r["status"] for r in store.rows(f"SELECT id, status FROM {t}")} for t in ("runs", "investigations")
    }
    assert status["runs"] == {running: "failed", done: "done"}
    assert status["investigations"] == {live: "failed", cancelling: "failed", finished: "done"}
    assert "restart" in store.get("SELECT error FROM runs WHERE id = ?", running)["error"]


def test_a_printed_subtotal_is_found_even_when_the_model_labels_it_plainly():
    # The model labels the line "Tax", but the printed line says "Tax subtotal": the page decides.
    printed = {"p2L8": SimpleNamespace(text="Tax subtotal $120.00")}
    pdf_ = SimpleNamespace(line=lambda line_id: printed.get(line_id, SimpleNamespace(text="Fee")))
    option_ = fees_option(
        fee("p2L6", "$100", "Tax"), fee("p2L7", "$20"), fee("p2L8", "$120", "Tax"), fee("p2L9", "$30", "Broker Fee")
    )
    assert "total of fees" in review.fee_lines_problem(option_, pdf_)
    assert review.option_cents(option_, pdf_)["taxes_fees"] is None


def test_a_single_tax_or_fee_with_both_words_is_not_total_fees(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Tax Filing Fee $100"), (20, 130, "Service Fee $50")]])
    found = checks.run_checks(doc, "Quote", "taxes_fees", "$100", "p1L1", "Tax Filing Fee $100", {})
    assert next(c for c in found if c.name == "fees_complete").passed is False


def test_an_option_named_inline_with_a_comma_owns_the_value(tmp_path):
    doc = synthetic(
        tmp_path,
        [[(20, 60, "Option A"), (20, 100, "For Option B, the annual premium is $9,850.00")]],
        options=("Option A", "Option B"),
    )
    line = doc.parsed.line("p1L2")
    assert checks.option_owner(doc, line, checks.value_words(line, 985_000)[0]) == "Option B"


def test_a_fees_subtotal_is_not_total_fees(tmp_path):
    doc = synthetic(tmp_path, [[(20, 100, "Taxes & Fees subtotal $100"), (20, 130, "Broker Fee $50")]])
    found = checks.run_checks(doc, "Quote", "taxes_fees", "$100", "p1L1", "Taxes & Fees subtotal $100", {})
    assert next(c for c in found if c.name == "fees_complete").passed is False


def test_an_option_named_after_the_value_owns_it(tmp_path):
    doc = synthetic(
        tmp_path,
        [[(20, 60, "Option A"), (20, 100, "The annual premium is $9,850.00 for Option B.")]],
        options=("Option A", "Option B"),
    )
    line = doc.parsed.line("p1L2")
    assert checks.option_owner(doc, line, checks.value_words(line, 985_000)[0]) == "Option B"


def test_one_fee_given_as_all_taxes_and_fees_is_sent_to_review(tmp_path):
    doc = synthetic(
        tmp_path,
        [
            [
                (20, 60, "Quote"),
                (20, 100, "Premium $1,000.00"),
                (20, 120, "Taxes & Fees $100.00"),
                (20, 140, "Broker Fee $50.00"),
                (20, 160, "Total Payable $1,150.00"),
            ]
        ],
    )
    values = {"premium": 100_000, "taxes_fees": 10_000, "total": 115_000}
    found = checks.run_checks(doc, "Quote", "taxes_fees", "$100.00", "p1L3", None, values)
    assert checks.status(found, True) == "needs_review"
    assert next(c for c in found if c.name == "adds_up").passed is False
