"""Coverage qualifiers and coverage parts, endorsements against revisions, quote identity from printed evidence, and
the cost of the second reader."""

from pathlib import Path

import pytest
from helpers import NULL, cited, make_pdf, option, record_quote, reply, sample, tool_use

from studio import agent, extract, llm, pdf, reader, review, store, views
from studio.checks import OTHER_VERSION, DocView, heading_part, normalize, replaces_a_term, run_checks, status
from studio.review import insured_words

READER = "claude-sonnet-5-5"


def view(tmp_path: Path, pages: list[list[tuple[float, float, str]]], options=("Quote",)) -> DocView:
    return DocView(1, "s.pdf", pdf.parse(make_pdf(tmp_path / "s.pdf", pages)), list(options))


def checks_of(doc: DocView, field: str, value: str, line: str) -> dict:
    return {c.name: c for c in run_checks(doc, "Quote", field, value, line, None, {})}


def verdict(doc: DocView, field: str, value: str, line: str) -> str:
    return status(run_checks(doc, "Quote", field, value, line, None, {}), True)


@pytest.fixture
def reader_on(monkeypatch):
    monkeypatch.setattr(reader, "_settings", {"model": READER})
    monkeypatch.setattr(reader, "spent", {"calls": 0, "usd": 0.0})


def reading(field: str, words: str, line: str) -> dict:
    return {
        "spot": 1,
        "field": field,
        "label_words": words,
        "label_line": line,
        "option_words": None,
        "option_line": None,
        "reason": "x",
    }


# a reader's partial label must not override the complete label


def test_the_reader_cannot_drop_a_qualifier_before_the_label(tmp_path):
    doc = view(tmp_path, [[(20, 60, "Cyber general aggregate limit is $2,000,000")]])
    spot = reader.spots(doc, "p1L1", 200_000_000)[0]
    assert not reader.label_bound(doc, spot, "general aggregate", "p1L1", "general_aggregate")
    plain = view(tmp_path, [[(20, 60, "The general aggregate limit is $2,000,000")]])
    assert reader.label_bound(
        plain, reader.spots(plain, "p1L1", 1)[0], "general aggregate", "p1L1", "general_aggregate"
    )


def test_through_the_value_checks(tmp_path, script, reader_on):
    doc = view(tmp_path, [[(20, 60, "Cyber general aggregate limit is $2,000,000")]])
    answer = {"readings": [reading("general_aggregate", "general aggregate", "p1L1")]}
    script([reply([tool_use("record_readings", answer)])])
    found = review.checked(doc, "Quote", "general_aggregate", "$2,000,000", "p1L1", None, {})
    assert status(found, True) == "needs_review"
    assert "Bound to the amount: nothing" in next(c for c in found if c.name == "second_reader").detail


# Coverage-section context: a general liability field cited from another coverage part


def test_a_gl_label_under_another_coverage_heading_is_not_verified(tmp_path):
    doc = view(
        tmp_path, [[(20, 60, "CYBER LIABILITY"), (20, 80, "Coverages"), (20, 100, "General Aggregate $1,000,000")]]
    )
    found = checks_of(doc, "general_aggregate", "$1,000,000", "p1L3")
    assert found["coverage_part"].passed is False
    assert "CYBER LIABILITY" in found["coverage_part"].detail
    assert verdict(doc, "general_aggregate", "$1,000,000", "p1L3") == "needs_review"


def test_the_nearest_coverage_heading_decides_across_pages(tmp_path):
    pages = [
        [(20, 60, "Excess Liability"), (20, 80, "Each Occurrence $5,000,000"), (20, 120, "General Liability")],
        [(20, 60, "Limits"), (20, 80, "Each Occurrence $1,000,000"), (20, 120, "Umbrella / Excess Continued")],
        [(20, 60, "Description Limit"), (20, 80, "Each Occurrence $5,000,000")],
    ]
    doc = view(tmp_path, pages)
    assert checks_of(doc, "each_occurrence", "$1,000,000", "p2L2")["coverage_part"].passed is True
    assert checks_of(doc, "each_occurrence", "$5,000,000", "p1L2")["coverage_part"].passed is False
    assert checks_of(doc, "each_occurrence", "$5,000,000", "p3L2")["coverage_part"].passed is False


def test_lines_that_only_mention_a_coverage_are_not_headings(tmp_path):
    items = [
        (20, 60, "Excess Crime"),
        (20, 80, "Insured: Kestrel Auto Detailing LLC"),
        (20, 100, "Hired and Non-Owned Auto Liability Included"),
        (20, 120, "Public Entity Liability"),
        (20, 140, "Each Occurrence $1,000,000"),
    ]
    doc = view(tmp_path, [items])  # the unknown liability heading closes the crime part above it
    assert checks_of(doc, "each_occurrence", "$1,000,000", "p1L5")["coverage_part"].passed is True
    no_unknown = view(tmp_path, [items[1:3] + items[4:]])
    assert checks_of(no_unknown, "each_occurrence", "$1,000,000", "p1L3")["coverage_part"].passed is True


# endorsements that change a term are not document revisions


def test_an_endorsement_that_supersedes_a_limit_keeps_review(tmp_path):
    doc = view(
        tmp_path,
        [
            [
                (20, 60, "General Aggregate $2,000,000"),
                (20, 100, "Endorsement supersedes the General Aggregate with $4,000,000"),
            ]
        ],
    )
    assert checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")["amendment_mention"].passed is False
    assert verdict(doc, "general_aggregate", "$2,000,000", "p1L1") == "needs_review"


def test_replacement_language_that_names_no_version_keeps_review(tmp_path):
    doc = view(tmp_path, [[(20, 60, "Policy changes"), (20, 100, "Replaces the following: Prem. $10,000.00")]])
    assert verdict(doc, "premium", "$10,000.00", "p1L2") == "needs_review"


@pytest.mark.parametrize(
    ("field", "value", "printed", "amendment"),
    [
        ("deductible", "$1,000", "Ded. $1,000", "Endt. 3 amends the Ded. shown above, see schedule"),
        ("each_occurrence", "$1,000,000", "Ea. Occ. $1,000,000", "Endt. 2 amends Ea. Occ. per schedule"),
    ],
)
def test_amendments_in_carrier_shorthand_are_found(tmp_path, field, value, printed, amendment):
    doc = view(tmp_path, [[(20, 60, printed), (20, 100, amendment)]])
    assert checks_of(doc, field, value, "p1L1")["amendment_mention"].passed is False


@pytest.mark.parametrize(
    "revision",
    [
        "This quote supersedes quote 4471 dated 2026-10-01",
        "Version 2 replaces Version 1",
    ],
)
def test_a_document_revision_is_still_not_an_amendment(tmp_path, revision):
    doc = view(tmp_path, [[(20, 60, "Premium $12,000.00"), (20, 100, revision)]])
    assert verdict(doc, "premium", "$12,000.00", "p1L1") == "verified"
    # With the prior terms on the same line, it also reads as an amendment : more review, on purpose.
    listed = view(tmp_path, [[(20, 60, "Premium $12,000.00"), (20, 100, f"{revision}; prior premium $10,000.00")]])
    assert verdict(listed, "premium", "$12,000.00", "p1L1") == "needs_review"
    assert checks_of(listed, "premium", "$10,000.00", "p1L2")["current_version"].passed is False


# quote identity from what the documents print


def quote_pdf(tmp_path: Path, name: str, carrier: str, insured: str, number: str, dated: str, extra: str = "") -> Path:
    items = [
        (20, 60, carrier),
        (20, 80, f"Insured: {insured}"),
        (20, 100, f"Quote No.: {number} Date: {dated}"),
        (20, 140, "Premium $5,000.00"),
    ]
    return make_pdf(tmp_path / name, [items + ([(20, 120, extra)] if extra else [])])


def account_of(tmp_path, new_account, script, docs: list[tuple[str, str, str, str, str, str]]) -> dict[str, int]:
    """Uploads each (file, carrier, insured, number, date, extra line) and stores a correct extraction of it. A carrier
    written "printed|extracted" is printed in full and extracted as the part after the bar."""
    account_id, ids, replies = new_account(), {}, []
    for name, carrier, insured, number, dated, extra in docs:
        printed, _, extracted = carrier.partition("|")
        path = quote_pdf(tmp_path, name, printed, insured, number, dated, extra)
        ids[name] = review.add_document(account_id, path, name, "upload")
        parsed = pdf.parse(path)
        payload = {
            "carrier": cited(parsed, "p1L1", extracted or printed),
            "quote_number": cited(parsed, "p1L3", number),
            "version_date": cited(parsed, "p1L3", dated),
            "options": [option(parsed, "Quote", {"premium": ("p1L5" if extra else "p1L4", "$5,000.00")})],
            "notes": [],
        }
        replies.append(record_quote(payload))
    script(replies)
    run_id = review.start_run(account_id, "claude-haiku-5-5")
    review.run_extraction(run_id)
    ids["account"], ids["run"] = account_id, run_id
    return ids


def views_of(ids: dict[str, int]) -> dict[int, DocView]:
    return review.doc_views(ids["account"], review.outputs(ids["run"]))


def latest(ids: dict[str, int], name: str):
    row = store.one("SELECT checks_json FROM field_values WHERE run_id = ? AND document_id = ?", ids["run"], ids[name])
    return next(c for c in row["checks"] if c["name"] == "latest_version")


def test_similar_numbers_for_different_insureds_stay_separate(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Umber Bakery Inc.", "GL-R3", "2026-11-01", ""),
        ],
    )
    found = views_of(ids)
    assert found[ids["a.pdf"]].newer_version is None and found[ids["a.pdf"]].version_unclear is None
    assert found[ids["a.pdf"]].identity.kind == found[ids["b.pdf"]].identity.kind == "separate"
    assert latest(ids, "a.pdf")["passed"] is True


def test_a_bare_suffix_without_revision_wording_is_ambiguous(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R3", "2026-11-01", ""),
        ],
    )
    found = views_of(ids)
    assert found[ids["a.pdf"]].newer_version is None
    assert found[ids["a.pdf"]].identity.kind == "ambiguous"
    assert found[ids["a.pdf"]].identity.related_document_ids == [ids["b.pdf"]]
    older = latest(ids, "a.pdf")
    assert older["passed"] is None and "which is current is unclear" in older["detail"]
    assert latest(ids, "b.pdf")["passed"] is None  # if they are separate quotes, the later one is not settled either


def test_a_revision_that_names_the_earlier_date_is_linked(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("old.pdf", "Northgate Surplus", "Cedar Row Bakery", "NSL-91207", "August 20, 2026", ""),
            (
                "new.pdf",
                "Northgate Surplus",
                "Cedar Row Bakery",
                "NSL-91207-R1",
                "September 2, 2026",
                "This revised indication supersedes our indication dated August 20, 2026.",
            ),
        ],
    )
    found = views_of(ids)
    assert "NSL-91207-R1" in found[ids["old.pdf"]].newer_version
    assert found[ids["new.pdf"]].identity.kind == "revision"
    assert latest(ids, "old.pdf")["passed"] is False


def test_the_same_number_from_two_carriers_is_not_a_revision(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-1001", "2026-10-01", ""),
            ("b.pdf", "Birch Indemnity", "Kestrel Pottery LLC", "Q-1001", "2026-11-01", ""),
        ],
    )
    assert views_of(ids)[ids["a.pdf"]].newer_version is None
    assert latest(ids, "a.pdf")["passed"] is True


def test_a_revision_naming_another_quote_number_is_linked(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "4471", "2026-10-01", ""),
            (
                "b.pdf",
                "Acme Mutual",
                "Kestrel Pottery LLC",
                "Q-5002",
                "2026-11-01",
                "This quote supersedes quote 4471 dated 2026-10-01.",
            ),
        ],
    )
    assert "Q-5002" in views_of(ids)[ids["a.pdf"]].newer_version


@pytest.mark.parametrize(
    ("old", "new"),
    [
        (("Kestrel Pottery LLC", "4471"), ("Umber Bakery Inc.", "Q-5002")),  # says it replaces, other insured
        (("Kestrel Pottery LLC", "Q-1001"), ("Umber Bakery Inc.", "Q-1001")),  # same number, other insured
    ],
)
def test_conflicting_evidence_is_ambiguous_not_separate(tmp_path, new_account, script, old, new):
    statement = "This quote supersedes quote 4471 dated 2026-10-01." if old[1] == "4471" else ""
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", old[0], old[1], "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", new[0], new[1], "2026-11-01", statement),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.identity.kind == "ambiguous" and older.newer_version is None and older.version_unclear


def test_a_shared_date_alone_does_not_tie_two_quote_numbers(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-7001", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-9000", "2026-11-01", "Revised terms of 2026-10-01."),
        ],
    )
    assert all(v.identity is None and v.newer_version is None for v in views_of(ids).values())


def test_documents_out_shows_the_relationship(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R3", "2026-11-01", ""),
        ],
    )
    listed = {d["filename"]: d for d in views.documents_out(ids["account"])}
    identity = listed["a.pdf"]["identity"]
    assert identity["kind"] == "ambiguous" and identity["related_document_ids"] == [ids["b.pdf"]]
    assert "GL-R3" in identity["note"]
    assert listed["a.pdf"]["superseded_by"] is None


# a failed reading is not retried per value, and every paid call is in the run's cost


def test_a_malformed_reading_is_paid_once_and_counted(tmp_path, new_account, script, reader_on):
    account_id = new_account()
    path = make_pdf(tmp_path / "rate.pdf", [[(20, 60, "Rate $12,000.00"), (20, 80, "Deductible $1,000")]])
    review.add_document(account_id, path, "rate.pdf", "upload")
    parsed = pdf.parse(path)
    payload = {
        "carrier": NULL,
        "quote_number": NULL,
        "version_date": NULL,
        "options": [option(parsed, "Quote", {"premium": ("p1L1", "$12,000.00"), "deductible": ("p1L2", "$1,000")})],
        "notes": [],
    }
    malformed = reply([tool_use("record_readings", {"readings": None})], cost=0.01)
    fake = script([record_quote(payload), malformed, malformed, malformed])
    run_id = review.start_run(account_id, "claude-haiku-5-5")
    review.run_extraction(run_id)
    assert len(fake.calls) == 2  # the extraction and one reader call for the document
    assert store.get("SELECT cost_usd FROM runs WHERE id = ?", run_id)["cost_usd"] == pytest.approx(0.011)
    assert reader.spent == {"calls": 1, "usd": pytest.approx(0.01)}
    premium = store.one("SELECT checks_json FROM field_values WHERE run_id = ? AND field = 'premium'", run_id)
    assert any(c["name"] == "second_reader" and "could not run" in c["detail"] for c in premium["checks"])


# version words, headings, carrier names and charged errors


@pytest.mark.parametrize("word", ["quoted", "revised", "versioned", "proposals"])
def test_a_version_word_must_be_whole(tmp_path, word):
    assert OTHER_VERSION.search(f"replaces the {word} aggregate") is None
    doc = view(
        tmp_path,
        [[(20, 60, "General Aggregate $2,000,000"), (20, 100, f"Replaces the {word} aggregate with $4,000,000")]],
    )
    assert checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")["amendment_mention"].passed is False
    assert verdict(doc, "general_aggregate", "$2,000,000", "p1L1") == "needs_review"


def test_whole_version_words_still_name_a_version():
    assert OTHER_VERSION.search("replaces the quote dated 2026-10-01")
    assert OTHER_VERSION.search("supersedes rev. 1")


@pytest.mark.parametrize(
    "printed",
    ["Cyber Liab. General Aggregate limit is $2,000,000", "Cyber limits incl. General Aggregate of $2,000,000"],
)
def test_an_abbreviation_does_not_cut_off_the_qualifier(tmp_path, printed):
    doc = view(tmp_path, [[(20, 60, printed)]])
    spot = reader.spots(doc, "p1L1", 1)[0]
    assert not reader.label_bound(doc, spot, "General Aggregate", "p1L1", "general_aggregate")


@pytest.mark.parametrize("heading", ["CYBER LIABILITY:", "EXCESS GENERAL LIABILITY", "Umbrella - General Liability"])
def test_qualified_or_punctuated_headings_name_the_other_part(tmp_path, heading):
    doc = view(tmp_path, [[(20, 60, heading), (20, 100, "General Aggregate $1,000,000")]])
    assert heading_part(doc.parsed.line("p1L1")) == "other"
    assert checks_of(doc, "general_aggregate", "$1,000,000", "p1L2")["coverage_part"].passed is False


def test_a_punctuated_gl_heading_is_still_gl(tmp_path):
    doc = view(
        tmp_path, [[(20, 40, "CYBER"), (20, 60, "General Liability:"), (20, 100, "General Aggregate $2,000,000")]]
    )
    assert checks_of(doc, "general_aggregate", "$2,000,000", "p1L3")["coverage_part"].passed is True


def test_parts_of_one_printed_carrier_name_are_one_carrier(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual Insurance Company|Acme Mutual", "Kestrel Pottery LLC", "Q-1001", "2026-10-01", ""),
            (
                "b.pdf",
                "Acme Mutual Insurance Company|Mutual Insurance Company",
                "Kestrel Pottery LLC",
                "Q-1001",
                "2026-11-01",
                "This revised quote supersedes the quote dated 2026-10-01.",
            ),
        ],
    )
    assert "Q-1001" in views_of(ids)[ids["a.pdf"]].newer_version
    assert latest(ids, "a.pdf")["passed"] is False


@pytest.mark.parametrize(
    ("old", "new", "extra"),
    [
        (
            ("Acme Mutual", "Kestrel Pottery LLC"),
            ("Birch Indemnity", "Kestrel Pottery LLC"),
            "Formerly with Acme Mutual",
        ),
        (("Acme Mutual", "Kestrel Pottery LLC"), ("Acme Mutual", "Umber Bakery"), "Kestrel Pottery account"),
    ],
)
def test_an_uncertain_difference_is_ambiguous_not_separate(tmp_path, new_account, script, old, new, extra):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", old[0], old[1], "GL-R2", "2026-10-01", ""),
            ("b.pdf", new[0], new[1], "GL-R3", "2026-11-01", extra),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.identity.kind == "ambiguous" and older.version_unclear


@pytest.mark.parametrize(
    ("old", "new", "statement"),
    [
        ("GL-R2", "GL-R3", "This quote does not supersede GL-R2."),
        ("4471", "Q-5002", "This quote doesn't replace quote 4471."),
    ],
)
def test_a_denied_replacement_is_no_revision_evidence(tmp_path, new_account, script, old, new, statement):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", old, "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", new, "2026-11-01", statement),
        ],
    )
    found = views_of(ids)
    assert found[ids["a.pdf"]].newer_version is None
    for name in ("a.pdf", "b.pdf"):  # the unclear-version safeguard ran on both documents
        assert found[ids[name]].identity.kind == "ambiguous" and found[ids[name]].version_unclear
        assert latest(ids, name)["passed"] is None


def test_a_charged_reader_error_is_in_the_run_cost(tmp_path, new_account, script, reader_on):
    account_id = new_account()
    path = make_pdf(tmp_path / "rate.pdf", [[(20, 60, "Rate $12,000.00")]])
    review.add_document(account_id, path, "rate.pdf", "upload")
    parsed = pdf.parse(path)
    payload = {
        "carrier": NULL,
        "quote_number": NULL,
        "version_date": NULL,
        "options": [option(parsed, "Quote", {"premium": ("p1L1", "$12,000.00")})],
        "notes": [],
    }
    fake = script([record_quote(payload), llm.ModelError("ended as 'truncated'", 0.01)])
    run_id = review.start_run(account_id, "claude-haiku-5-5")
    review.run_extraction(run_id)
    assert len(fake.calls) == 2
    assert store.get("SELECT cost_usd FROM runs WHERE id = ?", run_id)["cost_usd"] == pytest.approx(0.011)
    assert reader.spent == {"calls": 1, "usd": pytest.approx(0.01)}


def test_a_charged_extraction_error_keeps_its_cost(script):
    script([llm.ModelError("ended as 'truncated'", 0.02)])
    parsed = pdf.parse(sample("dev-05"))
    result = extract.extract(parsed, "x.pdf", "claude-haiku-5-5")
    assert result.error and result.cost_usd == pytest.approx(0.02)


def test_a_charged_investigation_error_keeps_its_cost(seeded, script):
    script([llm.ModelError("ended as 'truncated'", 0.03)])
    value_id = seeded.value("Base", "premium")["id"]
    inv_id = agent.start(seeded.account_id, "claude-haiku-5-5", value_id, None, simulated=True)
    agent.Investigation(inv_id).run()
    inv = store.get("SELECT status, cost_usd FROM investigations WHERE id = ?", inv_id)
    assert inv["status"] == "failed" and inv["cost_usd"] == pytest.approx(0.03)


# identity only on affirmative evidence, field replacements are amendments


@pytest.mark.parametrize(
    "replacing",
    ["Replaces the quote's aggregate with $4,000,000", "Supersedes the prior quote's Gen. Agg. with $4,000,000"],
)
def test_replacing_a_field_keeps_amendment_and_competing_checks(tmp_path, replacing):
    doc = view(tmp_path, [[(20, 60, "General Aggregate $2,000,000"), (20, 100, replacing)]])
    found = checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")
    assert found["amendment_mention"].passed is False
    assert verdict(doc, "general_aggregate", "$2,000,000", "p1L1") == "needs_review"


def test_a_possessive_replacement_still_competes(tmp_path):
    doc = view(
        tmp_path,
        [[(20, 60, "General Aggregate $2,000,000"), (20, 100, "Replaces the quote's aggregate with $4,000,000")]],
    )
    assert checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")["competing_value"].passed is False


@pytest.mark.parametrize("alias", ["Acme Mutual Insurance Co.", "Acme-Mutual Insurance Company"])
def test_a_carrier_alias_is_uncertain_not_separate(tmp_path, new_account, script, alias):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual Insurance Company", "Kestrel Pottery LLC", "RCM-1 Rev 1", "2026-10-01", ""),
            ("b.pdf", alias, "Kestrel Pottery LLC", "RCM-1 Rev 2", "2026-11-01", ""),
        ],
    )
    assert views_of(ids)[ids["a.pdf"]].identity.kind == "ambiguous"
    assert latest(ids, "a.pdf")["passed"] is None


@pytest.mark.parametrize("label", ["Additional Insured:", "Additional Named Insured:"])
def test_an_additional_insured_is_not_the_insured(tmp_path, label):
    items = [(20, 60, f"{label} Harbor Landlord LLC"), (20, 80, "Named Insured: Kestrel Pottery LLC")]
    assert insured_words(pdf.parse(make_pdf(tmp_path / "i.pdf", [items]))) == {"kestrel", "pottery"}


@pytest.mark.parametrize(
    ("numbers", "insureds"),
    [
        (("Q-1001", "Q-1001"), ("Kestrel Pottery LLC", "Kestrel Pottery LLC")),  # a later date, nothing else
        (("RCM-1 Rev 1", "RCM-1 Rev 2"), ("Kestrel Pottery LLC", "Kestrel Plumbing LLC")),  # one shared word
    ],
)
def test_revision_needs_printed_evidence_and_one_insured(tmp_path, new_account, script, numbers, insureds):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", insureds[0], numbers[0], "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", insureds[1], numbers[1], "2026-11-01", ""),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"
    assert latest(ids, "a.pdf")["passed"] is None


def test_printed_version_numbers_are_revision_evidence(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-1001", "2026-10-01", "Version: 1"),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-1001", "2026-11-01", "Version: 2 (Revised)"),
        ],
    )
    assert "Q-1001" in views_of(ids)[ids["a.pdf"]].newer_version


def test_issued_without_replacing_is_no_revision_evidence(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            (
                "b.pdf",
                "Acme Mutual",
                "Kestrel Pottery LLC",
                "GL-R3",
                "2026-11-01",
                "Issued without replacing quote GL-R2.",
            ),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"


# denials and replacements that are not about a document version


def test_a_replacement_whose_object_is_not_a_version_keeps_review(tmp_path):
    replacing = "Replaces the quote's currently stated general aggregate with $4,000,000"
    assert OTHER_VERSION.search(normalize(replacing)) is None and replaces_a_term(normalize(replacing))
    doc = view(tmp_path, [[(20, 60, "General Aggregate $2,000,000"), (20, 100, replacing)]])
    found = checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")
    assert found["amendment_mention"].passed is False and found["competing_value"].passed is False


@pytest.mark.parametrize(
    "denial",
    [
        "No replacement of quote GL-R2 is authorized.",
        "This quote cannot replace quote GL-R2.",
        "Neither quote replaces GL-R2.",
    ],
)
def test_any_negation_in_the_clause_removes_revision_evidence(tmp_path, new_account, script, denial):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R3", "2026-11-01", denial),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"


def test_a_negation_in_another_sentence_also_removes_the_evidence(tmp_path, new_account, script):
    statement = "This revision supersedes GL-R2 dated 2026-10-01. No other changes."
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R3", "2026-11-01", statement),
        ],
    )
    # Any negation on the line removes the evidence: "Sec." must not split a denial off its replacement.
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"


def test_an_ambiguous_pair_sends_both_documents_to_review(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-1001", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "Q-1001", "2026-11-01", ""),
        ],
    )
    for name in ("a.pdf", "b.pdf"):
        check = latest(ids, name)
        assert check["passed"] is None and "Values of both documents need review" in check["detail"]
    row = store.one("SELECT status FROM field_values WHERE run_id = ? AND document_id = ?", ids["run"], ids["b.pdf"])
    assert row["status"] == "needs_review"


# a possessive or a field anywhere in the replacement's object makes it an amendment


@pytest.mark.parametrize(
    "replacing",
    [
        "Replaces quote GL-R2's general aggregate with $4,000,000",
        "Supersedes version 2's general aggregate with $4,000,000",
    ],
)
def test_a_version_word_then_a_field_is_still_an_amendment(tmp_path, replacing):
    doc = view(tmp_path, [[(20, 60, "General Aggregate $2,000,000"), (20, 100, replacing)]])
    found = checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")
    assert found["amendment_mention"].passed is False and found["competing_value"].passed is False


def test_a_negation_anywhere_in_the_sentence_removes_revision_evidence(tmp_path, new_account, script):
    statement = "No additional fee applies, and this quote replaces quote GL-R2."
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R3", "2026-11-01", statement),
        ],
    )
    # Not split at ", and": that split let "No authority to revise, and ... to replace quote GL-R2" count as evidence.
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"


# the object runs to the end of the line, and ", and" does not end a denial


def test_a_field_anywhere_after_the_replacement_on_the_line_is_an_amendment(tmp_path):
    replacing = "Replaces quote GL-R2 per Sec. 2 General Aggregate with $4,000,000"
    doc = view(tmp_path, [[(20, 60, "General Aggregate $2,000,000"), (20, 100, replacing)]])
    found = checks_of(doc, "general_aggregate", "$2,000,000", "p1L1")
    assert found["amendment_mention"].passed is False


def test_a_denial_joined_by_and_is_still_a_denial(tmp_path, new_account, script):
    statement = "No authority to revise, and in particular to replace quote GL-R2, is granted."
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            ("b.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R3", "2026-11-01", statement),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"


def test_a_denial_split_by_an_abbreviation_is_still_a_denial(tmp_path, new_account, script):
    ids = account_of(
        tmp_path,
        new_account,
        script,
        [
            ("a.pdf", "Acme Mutual", "Kestrel Pottery LLC", "GL-R2", "2026-10-01", ""),
            (
                "b.pdf",
                "Acme Mutual",
                "Kestrel Pottery LLC",
                "GL-R3",
                "2026-11-01",
                "No authority per Sec. A to replace quote GL-R2 is granted.",
            ),
        ],
    )
    older = views_of(ids)[ids["a.pdf"]]
    assert older.newer_version is None and older.identity.kind == "ambiguous"


# wrapped and typographic denials, denials beside a "Rev" marker, "No." as a number label


def version_of_lines(tmp_path: Path, name: str, number: str, dated: str, lines: list[str]) -> review.Version:
    parsed = pdf.parse(make_pdf(tmp_path / name, [[(20, 60 + 14 * i, text) for i, text in enumerate(lines)]]))
    issued = review.parse_date(dated)
    return review.Version(1, name, number, dated, issued, "acme mutual", {"kestrel"}, parsed, " ".join(lines))


@pytest.mark.parametrize(
    ("numbers", "old_lines", "new_lines"),
    [
        (("GL-R2", "GL-R3"), [], ["This quote does not", "replace quote GL-R2."]),  # wrapped over two lines
        (("GL-R2", "GL-R3"), [], ["This quote does not", "under any", "circumstances", "replace quote GL-R2."]),
        (("GL-R2", "GL-R3"), [], ["This quote doesn’t replace quote GL-R2."]),  # typographic apostrophe
        (("GL-24018 Rev 2", "GL-24018 Rev 3"), [], ["This quote doesn't replace Rev 2."]),  # marker in the number
        (("GL-24018 Rev 2", "GL-24018 Rev 3"), [], ["This is not Version 3."]),
        (("GL-24018 Rev 2", "GL-24018 Rev 3"), [], ["This is not the current version."]),
        (("Q-1001", "Q-1001"), ["Version: 1"], ["Version: 2", "This is not the current version."]),  # printed version
    ],
)
def test_final5_a_denial_near_the_wording_blocks_every_kind_of_revision_evidence(
    tmp_path, numbers, old_lines, new_lines
):
    old = version_of_lines(tmp_path, "a.pdf", numbers[0], "2026-10-01", [*old_lines, "Premium $5,000.00"])
    new = version_of_lines(tmp_path, "b.pdf", numbers[1], "2026-11-01", [*new_lines, "Premium $6,000.00"])
    assert review.relation(old, new)[0] == "ambiguous"


def test_final5_quote_no_is_a_number_label_not_a_denial(tmp_path):
    old = version_of_lines(tmp_path, "a.pdf", "GL-R2", "2026-10-01", ["Premium $5,000.00"])
    new = version_of_lines(tmp_path, "b.pdf", "GL-R3", "2026-11-01", ["This quote replaces Quote No. GL-R2."])
    assert review.relation(old, new)[0] == "revision"
