import pytest
from helpers import MODEL, NULL, cited, option, record_quote, sample

from studio import pdf, review, store


def test_add_document_stores_pages_and_hash(new_account):
    doc_id = review.add_document(new_account(), sample("dev-05"), "summit.pdf", "upload")
    doc = store.get("SELECT * FROM documents WHERE id = ?", doc_id)
    assert (doc["page_count"], doc["text_ok"], doc["problem"]) == (2, 1, None)
    assert len(doc["sha256"]) == 64
    assert doc["pages"][0]["width"] > 0


def test_a_page_without_text_is_noted_but_not_rejected(new_account):
    doc_id = review.add_document(new_account(), sample("dev-07"), "tidewater.pdf", "upload")
    doc = store.get("SELECT * FROM documents WHERE id = ?", doc_id)
    assert doc["text_ok"] == 1
    assert "Page 2 has no text layer" in doc["problem"]


def test_a_file_that_is_not_a_pdf_is_recorded_with_a_problem(new_account, tmp_path):
    junk = tmp_path / "junk.pdf"
    junk.write_text("this is not a pdf")
    doc = store.get(
        "SELECT * FROM documents WHERE id = ?", review.add_document(new_account(), junk, "junk.pdf", "upload")
    )
    assert (doc["text_ok"], doc["page_count"]) == (0, 0)
    assert "Not a readable PDF" in doc["problem"]


def test_a_correct_extraction_passes_every_check(seeded):
    rows = store.rows("SELECT option_name, field, status FROM field_values WHERE run_id = ?", seeded.run_id)
    assert len(rows) == 12
    assert {r["status"] for r in rows} == {"verified"}


def test_the_run_is_done_with_the_summed_cost(seeded):
    run = store.get("SELECT * FROM runs WHERE id = ?", seeded.run_id)
    assert (run["status"], run["error"], run["cost_usd"]) == ("done", None, 0.001)


def test_a_wrong_value_is_flagged_with_the_failing_check(seeded_wrong):
    value = seeded_wrong.value("Base", "each_occurrence")
    assert value["status"] == "discrepancy"
    assert [c["name"] for c in value["checks"] if c["passed"] is False] == ["label_matches", "competing_value"]


def test_a_missing_field_is_missing_and_fees_are_not_zero(seed):
    def drop_fees(payload):
        payload["options"][0]["taxes_fees"] = NULL

    seeded = seed(drop_fees)
    assert seeded.value("Base", "taxes_fees")["status"] == "missing"
    assert seeded.value("Base", "taxes_fees")["value_cents"] is None
    assert seeded.value("Base", "total")["status"] == "needs_review"


def test_fee_lines_are_summed_by_code(seed):
    parsed = pdf.parse(sample("dev-05"))

    def itemize(payload):
        base = payload["options"][0]
        base["taxes_fees"] = NULL
        base["fee_lines"] = [cited(parsed, "p2L6", "$350.00"), cited(parsed, "p2L7", "$774.00")]

    fees = seed(itemize).value("Base", "taxes_fees")
    assert fees["value_cents"] == 112_400
    assert any(c["name"] == "computed" for c in fees["checks"])


def test_a_field_left_empty_with_a_note_needs_review(seed):
    def explain(payload):
        payload["options"][0]["deductible"] = {**NULL, "note": "two deductibles are printed"}

    value = seed(explain).value("Base", "deductible")
    assert value["status"] == "needs_review"
    assert value["checks"][0]["name"] == "left_empty"


def test_failed_extraction_marks_the_run_failed(new_account, script):
    account_id = new_account()
    review.add_document(account_id, sample("dev-05"), "summit.pdf", "upload")
    script([record_quote({})] * 2)
    run_id = review.start_run(account_id, MODEL)
    review.run_extraction(run_id)
    run = store.get("SELECT * FROM runs WHERE id = ?", run_id)
    assert run["status"] == "failed"
    assert "summit.pdf" in run["error"]


def test_an_older_document_points_at_the_newer_version(new_account, script):
    account_id = new_account()
    ids = {}
    for name in ("westbrook-Q-30962.pdf", "westbrook-Q-30962-r2.pdf"):
        ids[name] = review.add_document(account_id, sample("dev-03", name), name, "upload")
    replies = []
    for name, date in (("westbrook-Q-30962.pdf", "2026-11-04"), ("westbrook-Q-30962-r2.pdf", "2026-11-12")):
        parsed = pdf.parse(sample("dev-03", name))
        replies.append(
            record_quote(
                {
                    "carrier": NULL,
                    "quote_number": cited(parsed, "p1L2", "Q-30962"),
                    "version_date": cited(parsed, "p1L3", date),
                    "options": [option(parsed, "Quote", {})],
                    "notes": [],
                }
            )
        )
    script(replies)
    run_id = review.start_run(account_id, MODEL)
    review.run_extraction(run_id)
    views = review.doc_views(account_id, review.outputs(run_id))
    assert "westbrook-Q-30962-r2.pdf" in views[ids["westbrook-Q-30962.pdf"]].newer_version
    assert views[ids["westbrook-Q-30962-r2.pdf"]].newer_version is None


@pytest.mark.parametrize(
    ("text", "iso"),
    [("2026-11-15", "2026-11-15"), ("November 4, 2026", "2026-11-04"), ("11/04/2026", "2026-11-04")],
)
def test_parse_date(text, iso):
    assert review.parse_date(text).isoformat() == iso


def test_parse_date_of_nonsense_is_none():
    assert review.parse_date("soon") is None
