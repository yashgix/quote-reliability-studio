import pytest
from helpers import doc_view

from studio import checks
from studio.checks import Check
from studio.money import parse_cents


@pytest.fixture(scope="module")
def grid():
    """dev-05: Base and Enhanced columns, fees on page 2."""
    return doc_view("dev-05", ["Base", "Enhanced"])


@pytest.fixture(scope="module")
def memo():
    """dev-04: one option, an endorsement on page 3."""
    return doc_view("dev-04", ["Quote"])


def label_check(doc, line_id, value, field):
    line = doc.parsed.line(line_id)
    return checks.check_label(doc, line, checks.value_words(line, parse_cents(value)), field)


def option_check(doc, line_id, value, option):
    line = doc.parsed.line(line_id)
    return checks.check_option(doc, line, checks.value_words(line, parse_cents(value)), option)


# on_page


def test_on_page_passes_when_the_quote_is_on_the_cited_page(grid):
    assert checks.check_on_page(grid, "p1L6", "Annual Premium $21,500.00").passed is True


def test_on_page_ignores_dot_leaders_and_case(grid):
    assert checks.check_on_page(grid, "p1L6", "annual premium ....... $21,500.00").passed is True


def test_on_page_fails_for_text_that_is_not_there(grid):
    check = checks.check_on_page(grid, "p1L6", "Annual Premium $99,999.00")
    assert (check.passed, check.severity) == (False, "discrepancy")


def test_on_page_fails_when_the_text_is_on_another_page(grid):
    assert checks.check_on_page(grid, "p1L6", "Total Payable $22,624.00").passed is False


@pytest.mark.parametrize("line_id", ["p9L1", "", "garbage"])
def test_on_page_fails_for_a_line_that_does_not_exist(grid, line_id):
    assert checks.check_on_page(grid, line_id, "Annual Premium").passed is False


def test_on_page_fails_without_a_quote(grid):
    assert checks.check_on_page(grid, "p1L6", None).passed is False


# value_on_line


def test_value_on_line_passes_when_printed_there(grid):
    line = grid.parsed.line("p1L6")
    assert checks.check_on_line(line, 2_150_000, "$21,500.00").passed is True


def test_value_on_line_fails_for_another_amount(grid):
    line = grid.parsed.line("p1L6")
    assert checks.check_on_line(line, 2_150_100, "$21,501.00").passed is False


def test_value_on_line_fails_when_value_is_not_one_amount(grid):
    line = grid.parsed.line("p1L6")
    check = checks.check_on_line(line, None, "$1 / $2")
    assert check.passed is False
    assert "not a single amount" in check.detail


def test_value_on_line_fails_without_a_line():
    assert checks.check_on_line(None, 100, "$1").passed is False


def test_value_words_joins_a_split_dollar_sign():
    from studio.pdf import Line, Word

    words = [Word("Premium", 0, 0, 40, 10), Word("$", 50, 0, 55, 10), Word("500", 56, 0, 80, 10)]
    line = Line("p1L1", 1, "Premium $ 500", (0, 0, 80, 10), words)
    assert checks.value_words(line, 50_000) == [words[2]]


# label_matches


@pytest.mark.parametrize(
    ("field", "line_id", "value"),
    [
        ("premium", "p1L6", "$21,500.00"),
        ("taxes_fees", "p2L8", "$1,124.00"),
        ("total", "p2L9", "$22,624.00"),
        ("each_occurrence", "p1L7", "$1,000,000"),
        ("general_aggregate", "p1L8", "$2,000,000"),
        ("deductible", "p1L12", "$5,000"),
    ],
)
def test_label_matches_each_field(grid, field, line_id, value):
    assert label_check(grid, line_id, value, field).passed is True


def test_label_mismatch_aggregate_cited_for_each_occurrence(grid):
    check = label_check(grid, "p1L8", "$2,000,000", "each_occurrence")
    assert (check.passed, check.severity) == (False, "discrepancy")
    assert "general aggregate" in check.detail


def test_label_mismatch_total_cited_for_premium(grid):
    assert label_check(grid, "p2L9", "$22,624.00", "premium").passed is False


def test_label_that_names_no_field_needs_review(grid):
    check = label_check(grid, "p1L10", "$100,000", "deductible")
    assert (check.passed, check.severity) == (False, "review")


@pytest.mark.parametrize(
    ("label", "expected"),
    [
        ("Total Taxes & Fees", {"taxes_fees"}),
        ("Total Amount Due", {"total"}),
        ("Total premium including taxes", {"total"}),
        ("Each Occurrence", {"each_occurrence"}),
        ("Products-Completed Operations Aggregate", set()),
        ("Deductible (Each Claim)", {"deductible"}),
        ("Self-insured retention", {"deductible"}),
        ("Medical Expense", set()),
    ],
)
def test_label_fields(label, expected):
    assert checks.label_fields(label) == expected


# option_matches


def test_option_matches_in_the_base_column(grid):
    assert option_check(grid, "p1L6", "$21,500.00", "Base").passed is True


def test_option_matches_in_the_enhanced_column(grid):
    assert option_check(grid, "p1L6", "$27,900.00", "Enhanced").passed is True


def test_option_mismatch_when_the_value_is_in_the_other_column(grid):
    check = option_check(grid, "p1L6", "$27,900.00", "Base")
    assert (check.passed, check.severity) == (False, "discrepancy")
    assert "'Enhanced', not 'Base'" in check.detail


def test_option_mismatch_on_the_fee_page_grid(grid):
    assert option_check(grid, "p2L9", "$29,254.40", "Base").passed is False


def test_option_check_does_not_apply_to_a_single_option(memo):
    assert option_check(memo, "p1L15", "$9,320.00", "Quote").passed is None


# adds_up


def test_adds_up_passes():
    check = checks.check_adds_up("total", {"premium": 2_150_000, "taxes_fees": 112_400, "total": 2_262_400})
    assert check.passed is True


def test_adds_up_fails_on_the_total():
    check = checks.check_adds_up("total", {"premium": 2_150_000, "taxes_fees": 112_400, "total": 2_150_000})
    assert (check.passed, check.severity) == (False, "discrepancy")
    assert "$22,624" in check.detail


def test_adds_up_with_missing_fees_and_total_equal_to_premium_is_not_applicable_review():
    check = checks.check_adds_up("total", {"premium": 100_000, "taxes_fees": None, "total": 100_000})
    assert (check.passed, check.severity) == (None, "review")


def test_adds_up_with_missing_fees_and_a_different_total_needs_review():
    check = checks.check_adds_up("total", {"premium": 100_000, "taxes_fees": None, "total": 110_000})
    assert (check.passed, check.severity) == (False, "review")


def test_adds_up_is_only_for_the_total():
    assert checks.check_adds_up("premium", {"premium": 1, "taxes_fees": 1, "total": 5}).passed is None


def test_adds_up_without_a_premium_cannot_run():
    assert checks.check_adds_up("total", {"premium": None, "taxes_fees": 1, "total": 5}).passed is None


# latest_version and amendment_mention


def test_latest_version_fails_when_a_newer_quote_exists():
    doc = doc_view("dev-03", ["Quote"], "westbrook-Q-30962.pdf", newer="Q-30962 dated 2026-11-12 (r2.pdf)")
    check = checks.check_latest(doc)
    assert (check.passed, check.severity) == (False, "review")
    assert "r2.pdf" in check.detail


def test_latest_version_passes_when_nothing_is_newer(grid):
    assert checks.check_latest(grid).passed is True


def test_amendment_mention_flags_the_field_the_endorsement_changes(memo):
    check = checks.check_amendment(memo, "general_aggregate")
    assert (check.passed, check.severity) == (False, "review")
    assert "p3L5" in check.detail


def test_amendment_mention_ignores_other_fields(memo):
    assert checks.check_amendment(memo, "deductible").passed is True


def test_amendment_mention_includes_the_cited_line(memo):
    # Citing the endorsement line itself must not hide the endorsement.
    assert checks.check_amendment(memo, "general_aggregate").passed is False


# status and baselines


def c(passed, severity="discrepancy"):
    return Check("x", passed, severity, "")


@pytest.mark.parametrize(
    ("found", "has_value", "expected"),
    [
        ([], False, "missing"),
        ([c(False, "review")], False, "needs_review"),
        ([c(True), c(True, "review")], True, "verified"),
        ([c(None)], True, "verified"),
        ([c(False), c(False, "review")], True, "discrepancy"),
        ([c(True), c(False, "review")], True, "needs_review"),
        ([c(None, "review")], True, "needs_review"),
        ([], True, "verified"),
    ],
)
def test_status_precedence(found, has_value, expected):
    assert checks.status(found, has_value) == expected


def test_b0_accepts_everything():
    assert checks.baseline_accepts("B0", [c(False)]) is True


def test_b1_looks_only_at_on_page():
    on_page = Check("on_page", True, "discrepancy", "")
    assert checks.baseline_accepts("B1", [on_page, c(False)]) is True
    assert checks.baseline_accepts("B1", [Check("on_page", False, "discrepancy", ""), c(True)]) is False
    assert checks.baseline_accepts("B1", [c(True)]) is False


def test_b2_needs_every_check_to_hold():
    assert checks.baseline_accepts("B2", [c(True), c(None)]) is True
    assert checks.baseline_accepts("B2", [c(True), c(False, "review")]) is False
    assert checks.baseline_accepts("B2", [c(False)]) is False


# run_checks on real lines


def run(doc, option, field, value, line_id, values=None):
    line = doc.parsed.line(line_id)
    return checks.run_checks(doc, option, field, value, line_id, line.text, values or {})


def test_run_checks_accepts_a_correct_value(grid):
    found = run(grid, "Base", "each_occurrence", "$1,000,000", "p1L7")
    assert checks.status(found, True) == "verified"


def test_run_checks_rejects_a_wrong_option(grid):
    found = run(grid, "Base", "each_occurrence", "$2,000,000", "p1L7")
    assert checks.status(found, True) == "discrepancy"


def test_run_checks_rejects_a_wrong_label(grid):
    found = run(grid, "Base", "each_occurrence", "$2,000,000", "p1L8")
    assert checks.status(found, True) == "discrepancy"
    assert [x.name for x in found if x.passed is False] == ["label_matches", "competing_value"]


def test_run_checks_stops_at_the_line_when_the_value_is_not_on_it(grid):
    found = run(grid, "Base", "premium", "$1", "p1L6")
    assert {x.name for x in found} == {
        "on_page",
        "value_on_line",
        "adds_up",
        "latest_version",
        "amendment_mention",
        "competing_value",
    }
    assert checks.status(found, True) == "discrepancy"


def test_run_checks_accepts_each_occurrence_on_a_combined_limits_row():
    doc = doc_view("dev-03", ["Quote"], "westbrook-Q-30962.pdf")
    found = run(doc, "Quote", "each_occurrence", "$1,000,000", "p1L9")
    assert checks.status(found, True) == "verified"
