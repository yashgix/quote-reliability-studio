"""Tables with options as rows and fields as column headers (added after the held-out run showed this layout)."""

from helpers import make_pdf

from studio import checks, pdf
from studio.checks import DocView

OPTIONS = ("Option 1", "Option 2")


def table(tmp_path, rows):
    return DocView(1, "t.pdf", pdf.parse(make_pdf(tmp_path / "t.pdf", [rows])), list(OPTIONS))


def label_for(doc, line_id, cents):
    line = doc.parsed.line(line_id)
    return checks.value_label(doc, line, checks.value_words(line, cents)[0])


def test_each_value_takes_its_column_header(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Deductible"),
            (20, 130, "Option 1"),
            (150, 130, "$5,000"),
            (300, 130, "$1,000"),
        ],
    )
    assert label_for(doc, "p1L2", 500_000) == "Premium"
    assert label_for(doc, "p1L2", 100_000) == "Deductible"


def test_a_deductible_claimed_as_premium_fails(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Deductible"),
            (20, 130, "Option 1"),
            (150, 130, "$5,000"),
            (300, 130, "$1,000"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$1,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_a_two_line_header_keeps_its_qualifier(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 88, "Cyber"),
            (300, 100, "Aggregate"),
            (20, 130, "Option 1"),
            (150, 130, "$5,000"),
            (300, 130, "$50,000"),
        ],
    )
    assert label_for(doc, "p1L3", 5_000_000) == "Cyber Aggregate"
    found = checks.run_checks(doc, "Option 1", "general_aggregate", "$50,000", "p1L3", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_the_search_stops_at_the_first_header_line(tmp_path):
    # A page title above the header row must not name a column.
    rows = [
        (150, 40, "Premium Summary"),
        (20, 100, "Option"),
        (150, 100, "Commission"),
        (300, 100, "Deductible"),
        (450, 100, "Premium"),
        (20, 130, "Option 1"),
        (150, 130, "$700"),
        (300, 130, "$1,000"),
        (450, 130, "$9,000"),
    ]
    assert label_for(table(tmp_path, rows), "p1L3", 70_000) == "Commission"


def test_rows_of_other_options_are_skipped(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Deductible"),
            (20, 130, "Option 1"),
            (150, 130, "$5,000"),
            (300, 130, "$1,000"),
            (20, 160, "Option 2"),
            (150, 160, "$6,000"),
            (300, 160, "$500"),
        ],
    )
    assert label_for(doc, "p1L3", 600_000) == "Premium"


def test_a_currency_sign_printed_apart_keeps_the_row_option(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Policy Fee"),
            (20, 130, "Option 1"),
            (150, 130, "$ 500"),
            (20, 160, "Option 2"),
            (150, 160, "$ 600"),
        ],
    )
    line = doc.parsed.line("p1L3")
    assert checks.row_label(line) == "Option 2"
    assert checks.option_owner(doc, line, checks.value_words(line, 60_000)[0]) == "Option 2"


def test_a_right_aligned_amount_under_a_narrow_header(tmp_path):
    # "Total" (narrow) sits over the right part of a wide amount: overlap, not the centre, picks the header.
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (300, 100, "Taxes & Fees"),
            (545, 100, "Total"),
            (20, 130, "Option 1"),
            (310, 130, "$699.00"),
            (520, 130, "$12,099.00"),
        ],
    )
    assert label_for(doc, "p1L2", 1_209_900) == "Total"


def test_a_header_merged_from_two_columns_labels_neither(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Deductible Premium"),
            (300, 100, "Total"),
            (20, 130, "Option 1"),
            (150, 130, "$1,000"),
        ],
    )
    assert checks.label_fields(label_for(doc, "p1L2", 100_000)) == set()


def test_a_title_above_is_not_a_header_row(tmp_path):
    doc = table(tmp_path, [(150, 100, "Premium Summary"), (20, 130, "Option 1"), (150, 130, "$5,000")])
    found = checks.run_checks(doc, "Option 1", "premium", "$5,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_a_left_aligned_qualifier_over_a_wider_amount_is_kept(tmp_path):
    doc = table(
        tmp_path,
        [
            (300, 88, "Cyber"),
            (20, 100, "Option"),
            (300, 100, "Aggregate"),
            (450, 100, "Premium"),
            (20, 130, "Option 1"),
            (300, 130, "$1,000,000.00"),
            (450, 130, "$9,000"),
        ],
    )
    assert label_for(doc, "p1L3", 100_000_000) == "Cyber Aggregate"


def test_a_header_with_one_field_is_not_trusted(tmp_path):
    # "Quote Q-123 | Premium Summary" looks like two cells but names one field: a title, not a table header.
    doc = table(
        tmp_path, [(20, 100, "Quote Q-123"), (150, 100, "Premium Summary"), (20, 130, "Option 1"), (150, 130, "$5,000")]
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$5,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_two_amounts_under_one_merged_header_cell_label_nothing(tmp_path):
    # "Total" and "Premium" printed close together merge into one cell; two amounts below it share that cell.
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Total"),
            (180, 100, "Premium"),
            (300, 100, "Deductible"),
            (20, 130, "Option 1"),
            (140, 130, "$1,000"),
            (185, 130, "$900"),
            (300, 130, "$500"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$1,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_a_three_line_header_keeps_every_qualifier(tmp_path):
    doc = table(
        tmp_path,
        [
            (300, 76, "Cyber"),
            (300, 88, "General"),
            (20, 100, "Option"),
            (300, 100, "Aggregate"),
            (450, 100, "Premium"),
            (20, 130, "Option 1"),
            (300, 130, "$50,000"),
            (450, 130, "$9,000"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "general_aggregate", "$50,000", "p1L4", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_an_amount_without_its_own_header_cell_makes_the_row_unclear(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Deductible"),
            (20, 130, "Option 1"),
            (150, 130, "$5,000"),
            (400, 130, "$1,000"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$5,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_two_other_amounts_sharing_a_cell_make_the_row_unclear(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Deductible Amount"),
            (20, 130, "Option 1"),
            (150, 130, "$5,000"),
            (300, 130, "$100"),
            (345, 130, "$200"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$5,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_a_merged_total_premium_cell_labels_nothing(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Total"),
            (178, 100, "Premium"),
            (300, 100, "Deductible"),
            (20, 130, "Option 1"),
            (170, 130, "$1,000"),
            (300, 130, "$500"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$1,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_a_centred_products_qualifier_is_kept(tmp_path):
    doc = table(
        tmp_path,
        [
            (270, 88, "Products Completed Operations"),
            (20, 100, "Option"),
            (320, 100, "Aggregate"),
            (450, 100, "Premium"),
            (20, 130, "Option 1"),
            (320, 130, "$2,000,000"),
            (450, 130, "$9,000"),
        ],
    )
    assert label_for(doc, "p1L3", 200_000_000) == "Products Completed Operations Aggregate"
    found = checks.run_checks(doc, "Option 1", "general_aggregate", "$2,000,000", "p1L3", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_total_taxes_and_fees_is_one_field(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Total Taxes & Fees"),
            (20, 130, "Option 1"),
            (150, 130, "$9,000"),
            (320, 130, "$450"),
        ],
    )
    assert label_for(doc, "p1L2", 45_000) == "Total Taxes & Fees"
    assert checks.label_fields("Total Taxes & Fees") == {"taxes_fees"}


def test_fees_merged_with_a_following_total_label_nothing(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Premium"),
            (300, 100, "Taxes & Fees"),
            (378, 100, "Total"),
            (20, 130, "Option 1"),
            (150, 130, "$9,000"),
            (380, 130, "$1,000"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "taxes_fees", "$1,000", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False


def test_an_amount_straddling_two_header_cells_is_unclear(tmp_path):
    doc = table(
        tmp_path,
        [
            (20, 100, "Option"),
            (150, 100, "Deductible"),
            (220, 100, "Premium"),
            (20, 130, "Option 1"),
            (190, 130, "$1,000.00"),
        ],
    )
    found = checks.run_checks(doc, "Option 1", "premium", "$1,000.00", "p1L2", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is False
