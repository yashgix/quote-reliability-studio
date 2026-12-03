import pytest

from studio.money import amounts, format_cents, parse_cents


@pytest.mark.parametrize(
    ("text", "cents"),
    [
        ("$1,000,000", 100_000_000),
        ("1,000,000", 100_000_000),
        ("$12,450.00", 1_245_000),
        ("$12,450", 1_245_000),
        ("$1M", 100_000_000),
        ("$2.5M", 250_000_000),
        ("500K", 50_000_000),
        ("$1 MM", 100_000_000),
        ("Annual Premium $21,500.00", 2_150_000),
    ],
)
def test_parse_cents_reads_one_amount(text, cents):
    assert parse_cents(text) == cents


@pytest.mark.parametrize("text", ["2026", "Page 12", "Policy Period 2027 to 2028", "Version: 2", "12/31/2026"])
def test_years_and_page_numbers_are_not_money(text):
    assert amounts(text) == []
    assert parse_cents(text) is None


def test_two_amounts_have_no_single_value():
    assert amounts("$1,000,000 / $2,000,000") == [100_000_000, 200_000_000]
    assert parse_cents("$1,000,000 / $2,000,000") is None


@pytest.mark.parametrize("text", [None, "", "no number here"])
def test_parse_cents_of_nothing_is_none(text):
    assert parse_cents(text) is None


def test_small_amount_needs_a_dollar_sign():
    assert parse_cents("$500") == 50_000
    assert parse_cents("500") is None


@pytest.mark.parametrize(("cents", "text"), [(2_150_000, "$21,500"), (112_440, "$1,124.40"), (5, "$0.05")])
def test_format_cents(cents, text):
    assert format_cents(cents) == text


def test_a_word_after_a_number_is_not_a_suffix():
    assert amounts("Option 2 Medical Expense") == []
