"""Revisions of one quote, endorsements that replace a limit, and labels written inside a sentence."""

from pathlib import Path

from helpers import make_pdf

from studio.checks import DocView, run_checks, status
from studio.pdf import parse
from studio.review import quote_key


def view(tmp_path: Path, items: list[tuple[float, float, str]], options=("Quote",)) -> DocView:
    return DocView(1, "s.pdf", parse(make_pdf(tmp_path / "s.pdf", [items])), list(options))


def test_revisions_of_one_quote_share_a_key():
    assert quote_key("RCM-60417 Rev 1") == quote_key("RCM-60417 Rev 2") == quote_key("RCM-60417")
    assert quote_key("Q-30962 (Revision 3)") == "q-30962"
    assert quote_key("TC-5531-B") != quote_key("TC-5531-A")  # an option letter is not a revision


def test_an_endorsement_that_replaces_a_limit_is_an_amendment(tmp_path):
    doc = view(
        tmp_path,
        [
            (20, 60, "General Aggregate $2,000,000"),
            (20, 100, "Endorsement SP-2207 applies. It replaces the General Aggregate shown above with $4,000,000."),
        ],
    )
    found = run_checks(doc, "Quote", "general_aggregate", "$2,000,000", "p1L1", None, {})
    assert next(c for c in found if c.name == "amendment_mention").passed is False


def test_in_a_sentence_the_label_after_an_amount_is_its_own(tmp_path):
    doc = view(
        tmp_path, [(20, 60, "This option provides $1,000,000 each occurrence and $2,000,000 general aggregate.")]
    )
    assert status(run_checks(doc, "Quote", "each_occurrence", "$2,000,000", "p1L1", None, {}), True) != "verified"
    found = run_checks(doc, "Quote", "general_aggregate", "$2,000,000", "p1L1", None, {})
    assert next(c for c in found if c.name == "label_matches").passed is True
