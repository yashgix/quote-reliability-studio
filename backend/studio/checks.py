"""Deterministic checks on one extracted value. Each check is a small function returning a Check.

passed=True: the check holds. passed=False: it fails (severity says how bad). passed=None: it does not apply.
"""

import re
from dataclasses import asdict, dataclass

from .money import amounts, format_cents, parse_cents
from .pdf import Line, ParsedPdf, Word, page_of

FIELDS = ("premium", "taxes_fees", "total", "each_occurrence", "general_aggregate", "deductible")
FIELD_NAMES = {
    "premium": "premium",
    "taxes_fees": "taxes and fees",
    "total": "total",
    "each_occurrence": "each occurrence limit",
    "general_aggregate": "general aggregate limit",
    "deductible": "deductible",
}
NOT_COMPETING = ("minimum", "earned", "deposit")  # e.g. a minimum earned premium is a different number by design
AMENDMENT_WORDS = (
    "endorsement",
    "endt",
    "amend",
    "revised",
    "revision",
    "changed to",
    "replaces",
    "replaced",
    "supersede",
)
ENDORSEMENT = re.compile(r"\b(endorsement|endt|amend\w*)\b")
# A line about another version of the quote (the one this revision replaces, or the expiring term of a renewal) is
# about that version: it neither amends nor competes with the current value, and a value cited from it is not current.
# "Supersedes" or "replaces" names another version only with a version, quote, revision or number after it: "supersedes
# the General Aggregate" or "Replaces the following: Prem." changes a term, which is an amendment.
OTHER_VERSION = re.compile(
    r"\b(prior|previous|earlier|superseded|expiring)\b"
    r"|\b(supersedes|replaces)\s+(the\s+|our\s+)?"
    r"(version|quote|revision|rev|proposal|indication|binder|v\d+|[a-z]{1,4}-\d+|#?\d{3,})\b(?!['’]s)"  # not "quoted"
)
ABBREVIATIONS = (  # carrier shorthand, expanded before a label is read
    (r"\bprem\b", "premium"),  # not where the label is about premises: see expand()
    (r"\bocc\b", "occurrence"),
    (r"\baggr?\b", "aggregate"),
    (r"\btot\b", "total"),
    (r"\bgen\b", "general"),
    (r"\bea\b", "each"),
    (r"\bamt\b", "amount"),
    (r"\bprod\b", "products"),
    (r"\bpers\b", "personal"),
    (r"\badv\b", "advertising"),
    (r"\bmed\b", "medical"),
    (r"\bops\b", "operations"),
    (r"\bded\b", "deductible"),
)
FIELD_WORDS = {
    "premium": ("premium",),
    "taxes_fees": ("fee", "tax"),
    "total": ("total",),
    "each_occurrence": ("occurrence",),
    "general_aggregate": ("aggregate",),
    "deductible": ("deductible", "retention"),
}


@dataclass
class Check:
    name: str
    passed: bool | None
    severity: str  # "discrepancy" or "review"
    detail: str

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Reading:
    """What the second reader found printed for one amount, kept only where code could ground it: label words that
    name a field, and the option name, each printed where the reader said."""

    model: str
    label: str | None
    option: str | None
    detail: str


Readings = dict[str, Reading]  # by spot_key


def spot_key(line: Line, word: Word) -> str:
    return f"{line.id}@{word.x0:.0f}"


@dataclass
class Identity:
    """How a document relates to others in the account whose quote numbers look alike."""

    kind: str  # "revision" (one replaces the other), "separate" (both current) or "ambiguous"
    note: str
    related_document_ids: list[int]

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class DocView:
    """What the checks may know about a document. Metadata is used only if its cited line was found on the page."""

    id: int
    title: str
    parsed: ParsedPdf
    option_names: list[str]
    newer_version: str | None = None  # e.g. "Q-20417 dated 2026-11-18 (document 4)"
    versions_unsettled: bool = False  # another document in the account could not be read or extracted
    version_unclear: str | None = None  # why another document may or may not be a version of this quote
    identity: Identity | None = None


def normalize(text: str) -> str:
    text = re.sub(r"\.{2,}|_{2,}|·{2,}", " ", text.lower())
    return " ".join(text.split())


PREMISES = re.compile(r"\b(damage|dmg|rented|rent|fire|legal liability|premises|prem\.?\s*limit)\b")


def expand(text: str) -> str:
    """Carrier shorthand in full words. "Prem." stays as printed next to premises words ("Damage to Prem.")."""
    for short, word in ABBREVIATIONS:
        if word == "premium" and PREMISES.search(text):
            continue
        text = re.sub(short, word, text)
    return text


def label_fields(label: str) -> set[str]:
    """Which fields a printed label can mean. Empty when the label names none of them."""
    text = expand(normalize(label))
    if (
        "premium" in text
        and "total" not in text
        and re.search(r"\b(before|excluding|excl|exclusive of|not including|without)\b\W*(all\s+)?(tax|fee)", text)
    ):
        return {"premium"}  # "Annual Premium (before taxes and fees)" names the premium, not a fee
    fee = any(word in text for word in ("fee", "tax", "surcharge", "stamping", "assessment"))
    if "total" in text and (
        fee
        and "premium" in text
        or any(word in text for word in ("payable", "due", "cost", "grand", "including", "incl", "amount"))
    ):
        return {"total"}
    if fee:
        return {"taxes_fees"}
    if "premium" in text:
        return {"premium"}
    if "deductible" in text or re.search(r"\bded\b", text) or "retention" in text:
        return {"deductible"}
    if "occurrence" in text and "aggregate" not in text and limit_label(text):
        return {"each_occurrence"}
    if "aggregate" in text and ("products" not in text or "other than products" in text) and limit_label(text):
        return {"general_aggregate"}
    if "total" in text:
        return {"total"}
    return set()


OTHER_COVERAGES = (
    "premises",
    "rented",
    "damage",
    "medical",
    "personal",
    "advertising",
    "products",
    "liquor",
    "employee",
    "benefit",
    "privacy",
    "cyber",
    "pool",
    "fire",
    "hired",
    "non-owned",
    "abuse",
    "professional",
    "terrorism",
    "umbrella",
    "excess",
    "property",
    "auto",
    "stop gap",
    "garage",
)


def limit_label(text: str) -> bool:
    """A general liability limit label names no other coverage. 'Damage to Premises Rented (each occurrence)',
    'Cyber Aggregate' or 'Personal & Advertising Injury' are other limits, not the GL occurrence or aggregate."""
    text = text.replace("other than products", "")  # the usual wording of the general aggregate itself
    return not any(word in text for word in OTHER_COVERAGES)


def amount_words(line: Line) -> list[tuple[Word, int]]:
    """The words on a line that print an amount, with the amount; '$' printed apart ('$ 100') joins the next word."""
    found, skip = [], False
    for i, word in enumerate(line.words):
        if skip:
            skip = False
            continue
        if amounts(word.text):
            found.append((word, amounts(word.text)[0]))
        elif word.text.strip() == "$" and i + 1 < len(line.words) and amounts("$" + line.words[i + 1].text):
            found.append((line.words[i + 1], amounts("$" + line.words[i + 1].text)[0]))
            skip = True
    return found


def value_words(line: Line, cents: int) -> list[Word]:
    """Words on the line that hold the amount; an amount split over two words ('$', '1,000') is joined."""
    found = []
    for i, word in enumerate(line.words):
        if cents in amounts(word.text):
            found.append(word)
        elif word.text.strip() == "$" and i + 1 < len(line.words) and cents in amounts("$" + line.words[i + 1].text):
            found.append(line.words[i + 1])
    return found


def label_text(line: Line, word: Word) -> str:
    """The printed label of a value on its line. Paired limits ('Each Occurrence / General Aggregate  $1,000,000 /
    $2,000,000') match by position. Otherwise the words between the previous amount and this one; when there are
    none (a row of amounts in option columns), the row's leading label."""
    left = [w for w in line.words if w.x1 <= word.x0 + 0.5]
    values = [w for w, _ in amount_words(line)]
    parts = [p.strip() for p in " ".join(w.text for w in left if w not in values).split("/") if p.strip()]
    if len(parts) >= 2 and len(values) == len(parts) and word in values:
        return parts[values.index(word)]
    segments: list[list[str]] = [[]]
    for w in left:
        if w in values:
            segments.append([])
        elif w.text not in ("$", "/"):
            segments[-1].append(w.text)
    nearest = " ".join(segments[-1])
    if len(segments) > 1 and CONJOINED.search(nearest):  # "$1,000,000 each occurrence and $2,000,000 general aggregate"
        return trailing(line, word)
    return nearest or " ".join(segments[0])


CONJOINED = re.compile(r"(,|\b(and|or|plus|with))$")


def trailing(line: Line, word: Word) -> str:
    """In a sentence listing several amounts, the words after an amount, up to the next amount or the end of the
    clause, are its label."""
    after = []
    for w in (w for w in line.words if w.x0 >= word.x1 - 0.5):
        if amounts(w.text) or w.text.strip() == "$":
            break
        after.append(w.text)
        if w.text.endswith((",", ";", ".")) or w.text in ("and", "or", "with", "plus"):
            break
    return " ".join(after).rstrip(",;.").removesuffix(" and").strip()


def row_label(line: Line) -> str:
    """The words before the first amount on a line, without a currency sign printed apart."""
    first = next((w for w, _ in amount_words(line)), None)
    return " ".join(w.text for w in line.words if (first is None or w.x1 <= first.x0 + 0.5) and w.text.strip() != "$")


def option_named(doc: DocView, text: str) -> str | None:
    return next((name for name in doc.option_names if normalize(name) == normalize(text)), None)


HEADER_REACH = 250.0  # points: a column header sits at the top of its table, not pages away
HEADER_GAP = 8.0  # points between words that still belong to one header cell
HEADER_LINE_GAP = 14.0  # points between the two lines of a two-line header


FIELD_FAMILIES = (
    ("premium",),
    ("deductible", "retention"),
    ("occurrence",),
    ("aggregate",),
    ("fee", "tax"),
    ("total",),
)


def names_two_fields(text: str) -> bool:
    """A header that names two different fields ('Deductible Premium', merged from two columns) labels neither.
    'Total Taxes & Fees' is one field: a total of fees."""
    words = normalize(text)
    present = {family for family in FIELD_FAMILIES if any(w in words for w in family)}
    if ("fee", "tax") in present and words.startswith("total"):  # "Total Taxes & Fees", not "Taxes & Fees Total"
        present.discard(("total",))
    return len(present) > 1


def cells_of(line: Line) -> list[list[Word]]:
    """The line's words grouped into cells: words closer than HEADER_GAP belong together."""
    cells: list[list[Word]] = []
    for w in line.words:
        if cells and w.x0 - cells[-1][-1].x1 <= HEADER_GAP:
            cells[-1].append(w)
        else:
            cells.append([w])
    return cells


def overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return min(a1, b1) - max(a0, b0)


def column_header(doc: DocView, line: Line, word: Word) -> str:
    """For a table with options as rows and fields as columns: the header text of the value's column, or '' when the
    table structure is not clear (then the value goes to review). The rule, on purpose strict:
    - the header row is the first line above without amounts (rows of other options are skipped), within reach;
    - it names at least two fields (a title or a sentence names at most one);
    - every amount on the value's row overlaps its own header cell, no two amounts share a cell;
    - the lines stacked right above the header row ('Cyber' over 'Aggregate') add the words inside that cell's span;
    - a header that names two different fields labels nothing."""
    above = sorted(
        (
            ln
            for ln in doc.parsed.pages[line.page - 1].lines
            if ln.bbox[3] <= line.bbox[1] + 1 and line.bbox[1] - ln.bbox[3] <= HEADER_REACH
        ),
        key=lambda ln: -ln.bbox[1],
    )
    plain = [ln for ln in above if not amount_words(ln)]
    if not plain:
        return ""
    header, cells = plain[0], cells_of(plain[0])
    if sum(bool(label_fields(" ".join(w.text for w in c))) for c in cells) < 2:
        return ""
    owners = []
    for amount, _ in amount_words(line):
        touched = [k for k, c in enumerate(cells) if overlap(amount.x0, amount.x1, c[0].x0, c[-1].x1) > 0]
        owners.append(touched[0] if len(touched) == 1 else -1)  # under no cell, or straddling two: unclear
    row = [w for w, _ in amount_words(line)]
    if word not in row or -1 in owners or len(set(owners)) < len(owners):
        return ""  # some amount on the row has no header cell of its own: the columns are not clear
    mine = owners[row.index(word)]
    x0, x1 = cells[mine][0].x0 - 2, cells[mine][-1].x1 + 2
    stacked: list[str] = []
    lower = header
    for upper in plain[1:3]:
        if lower.bbox[1] - upper.bbox[3] > HEADER_LINE_GAP:
            break
        # Whole cells of the upper line that touch this column: a centred qualifier is wider than the cell below.
        stacked.insert(
            0, " ".join(" ".join(w.text for w in c) for c in cells_of(upper) if overlap(c[0].x0, c[-1].x1, x0, x1) > 0)
        )
        lower = upper
    text = " ".join([*stacked, " ".join(w.text for w in cells[mine])]).strip()
    return "" if names_two_fields(text) else text


def value_label(doc: DocView, line: Line, word: Word, readings: Readings | None = None) -> str:
    """The label that names a value: on its row, or, when the row is labelled by an option name (options as rows),
    the column header above it. When neither names a field, the second reader's grounded label words, if any."""
    label = label_text(line, word)
    if not label or option_named(doc, label):
        label = column_header(doc, line, word) or label
    reading = (readings or {}).get(spot_key(line, word))
    if not label_fields(label) and reading and reading.label:
        return reading.label
    return label


def check_on_page(doc: DocView, line_id: str, quote: str | None) -> Check:
    page = page_of(line_id or "")
    if page is None or not 1 <= page <= len(doc.parsed.pages):
        return Check("on_page", False, "discrepancy", f"The cited line '{line_id}' does not exist.")
    text = normalize(" ".join(line.text for line in doc.parsed.pages[page - 1].lines))
    if quote and normalize(quote) in text:
        return Check("on_page", True, "discrepancy", f"The quoted text is on page {page}.")
    return Check("on_page", False, "discrepancy", f"The quoted text is not on page {page}.")


def check_on_line(line: Line | None, cents: int | None, value_text: str | None) -> Check:
    if cents is None:
        return Check("value_on_line", False, "discrepancy", f"'{value_text}' is not a single amount.")
    if line is None:
        return Check("value_on_line", False, "discrepancy", "The cited line does not exist.")
    if value_words(line, cents):
        return Check("value_on_line", True, "discrepancy", f"{format_cents(cents)} is printed on line {line.id}.")
    return Check("value_on_line", False, "discrepancy", f"{format_cents(cents)} is not printed on line {line.id}.")


def check_fees_complete(doc: DocView, line: Line, words: list[Word]) -> Check:
    """A taxes-and-fees value must be printed as a total of them, not as one tax or fee among several."""
    label = normalize(value_label(doc, line, words[0]))
    tokens = set(re.findall(r"[a-z]+", label))
    if {"taxes", "fees"} <= tokens and not tokens & {
        "subtotal",
        "sub",
        "excluding",
        "except",
        "plus",
    }:  # "Taxes & Fees", "Total Taxes and Fees"; not "Tax Filing Fee", "Total Policy Fee"
        return Check("fees_complete", True, "review", "The line prints a total of taxes and fees.")
    return Check("fees_complete", False, "review", f"'{label}' is one tax or fee, not the total of taxes and fees.")


def check_label(doc: DocView, line: Line, words: list[Word], field: str, readings: Readings | None = None) -> Check:
    labels = [value_label(doc, line, word, readings) for word in words]
    meanings = [label_fields(label) for label in labels]
    if any(field in meaning for meaning in meanings):
        return Check(
            "label_matches", True, "discrepancy", f"The line's label '{labels[0]}' fits the {FIELD_NAMES[field]}."
        )
    named = next((m for m in meanings if m), None)
    if named:
        other = FIELD_NAMES[next(iter(named))]
        return Check(
            "label_matches",
            False,
            "discrepancy",
            f"The line's label '{labels[0]}' is for the {other}, not the {FIELD_NAMES[field]}.",
        )
    return Check(
        "label_matches",
        False,
        "review",
        f"The line's label '{labels[0] if labels else ''}' does not say which field this is.",
    )


def heading_spans(doc: DocView, page: int) -> list[tuple[str, float, float]]:
    """(option name, top, x centre) for each place an option name is printed on the page."""
    spans = []
    for line in doc.parsed.pages[page - 1].lines:
        tokens = [normalize(w.text).strip(".,:;()") for w in line.words]  # 'Option B,' names Option B
        for name in doc.option_names:
            parts = normalize(name).split()
            for i in range(len(tokens) - len(parts) + 1):
                if tokens[i : i + len(parts)] == parts:
                    first, last = line.words[i], line.words[i + len(parts) - 1]
                    spans.append((name, first.top, (first.x0 + last.x1) / 2))
    return spans


def option_owner(doc: DocView, line: Line, word: Word, readings: Readings | None = None) -> str | None:
    """The option a value belongs to, from the page layout; when the layout leaves it unclear, the second reader's
    grounded option name, if any."""
    owner = layout_owner(doc, line, word)
    reading = (readings or {}).get(spot_key(line, word))
    return owner if owner or not reading else reading.option


def layout_owner(doc: DocView, line: Line, word: Word) -> str | None:
    """The nearest row of option names above a value decides: a row with two or more names is a column header
    (closest column wins), a single name is a section heading."""
    named = option_named(doc, row_label(line))
    if named:  # options as rows: the row's own label is the option
        return named
    on_line = [s for s in heading_spans(doc, line.page) if abs(s[1] - line.bbox[1]) <= 3]
    before = [s for s in on_line if s[2] < word.x0]
    if before:  # "The annual premium for Option B is $9,850.00": the nearest option named before the value
        return max(before, key=lambda span: span[2])[0]
    if len({name for name, _, _ in on_line}) == 1:  # "... is $9,850.00 for Option B."
        return on_line[0][0]
    if on_line:
        return None  # several options named after the value: unclear
    above = [s for s in heading_spans(doc, line.page) if s[1] < word.top - 1]
    if not above:
        for page in range(line.page - 1, 0, -1):
            spans = heading_spans(doc, page)
            if spans:
                return max(spans, key=lambda span: span[1])[0]
        return None
    nearest_top = max(span[1] for span in above)
    row = [span for span in above if abs(span[1] - nearest_top) <= 3]
    centre = (word.x0 + word.x1) / 2
    return min(row, key=lambda span: abs(span[2] - centre))[0]


def check_option(doc: DocView, line: Line, words: list[Word], option: str, readings: Readings | None = None) -> Check:
    if len(doc.option_names) <= 1:
        return Check("option_matches", None, "discrepancy", "The document has one option.")
    owners = {option_owner(doc, line, word) for word in words}
    if option in owners:
        return Check("option_matches", True, "discrepancy", f"The value sits under '{option}'.")
    known = sorted(owner for owner in owners if owner)
    if known:
        return Check("option_matches", False, "discrepancy", f"The value sits under '{known[0]}', not '{option}'.")
    read = sorted({o for o in (option_owner(doc, line, word, readings) for word in words) if o})
    if option in read:
        return Check("option_matches", True, "review", f"The second reader places the value under '{option}'.")
    if read:  # a model's reading, not the layout: a reason to look, not a found error
        return Check("option_matches", False, "review", f"The second reader places the value under '{read[0]}'.")
    return Check("option_matches", None, "review", "No option heading is near this line.")


def check_adds_up(field: str, option_values: dict[str, int | None]) -> Check:
    premium, fees, total = (option_values.get(name) for name in ("premium", "taxes_fees", "total"))
    if field == "taxes_fees":
        return check_fees_add_up(premium, fees, total)
    if field != "total":
        return Check("adds_up", None, "discrepancy", "Only the total and the taxes and fees are checked against parts.")
    if premium is None or total is None:
        return Check("adds_up", None, "discrepancy", "The premium or total is missing, so the sum cannot be checked.")
    if fees is None:
        if total == premium:
            return Check("adds_up", None, "review", "No taxes or fees were found and the total equals the premium.")
        return Check(
            "adds_up",
            False,
            "review",
            f"The total {format_cents(total)} differs from the premium "
            f"{format_cents(premium)}, but no taxes or fees were found.",
        )
    if premium + fees == total:
        return Check(
            "adds_up",
            True,
            "discrepancy",
            f"{format_cents(premium)} premium + {format_cents(fees)} taxes and fees = {format_cents(total)}.",
        )
    return Check(
        "adds_up",
        False,
        "discrepancy",
        f"{format_cents(premium)} premium + {format_cents(fees)} taxes and "
        f"fees = {format_cents(premium + fees)}, not {format_cents(total)}.",
    )


def check_fees_add_up(premium: int | None, fees: int | None, total: int | None) -> Check:
    """A total of taxes and fees must close the gap between the premium and the total: one fee among several, or a
    subtotal, leaves part of it open. Which number is wrong is for a person to see, so a gap is a review."""
    if premium is None or fees is None or total is None:
        return Check("adds_up", None, "discrepancy", "The premium or total is missing, so the fees cannot be checked.")
    if premium + fees == total:
        return Check(
            "adds_up",
            True,
            "discrepancy",
            f"{format_cents(premium)} premium + {format_cents(fees)} taxes and fees = {format_cents(total)}.",
        )
    return Check(
        "adds_up",
        False,
        "review",
        f"{format_cents(premium)} premium + {format_cents(fees)} = {format_cents(premium + fees)}, not the total "
        f"{format_cents(total)}: these may not be all the taxes and fees.",
    )


def check_latest(doc: DocView) -> Check:
    if doc.newer_version:
        return Check(
            "latest_version", False, "review", f"A newer version of this quote is in the account: {doc.newer_version}."
        )
    if doc.version_unclear:
        return Check(
            "latest_version",
            None,
            "review",
            f"This document and another may be versions of one quote, and which is current is unclear: "
            f"{doc.version_unclear}. Values of both documents need review.",
        )
    if doc.versions_unsettled:
        return Check(
            "latest_version",
            None,
            "review",
            "Another document in this account could not be read, so a newer version cannot be ruled out.",
        )
    return Check("latest_version", True, "review", "No newer version of this quote is in the account.")


REPLACING = re.compile(r"\b(supersedes?|superseding|replaces?|replacing)\b")
FIELD_TERMS = re.compile(r"\b(premium|fee|tax|total|occurrence|aggregate|deductible|retention|limit)")


def replaces_a_version(text: str, start: int) -> bool:
    """The replacement at `start` names only another version, quote, revision or number: nothing after it on the line
    has a possessive or a field ("replaces quote GL-R2's general aggregate", "replaces quote GL-R2 per Sec. 2 General
    Aggregate"). On purpose broad: a revision line that also lists the prior terms is read as an amendment too."""
    found = OTHER_VERSION.match(text, start)
    if not (found and found.group(2)):
        return False
    rest = text[found.end(2) :]
    return not re.search(r"['’]s\b", rest) and not FIELD_TERMS.search(expand(rest))


def replaces_a_term(text: str) -> bool:
    """'Replaces' or 'supersedes' whose object is not plainly a version, quote, revision or number ("the following:
    Prem.", "the quote's currently stated general aggregate", "version 2's aggregate"): the text may change a term of
    this quote, so it is read as an amendment, never as a line about another version."""
    return any(not replaces_a_version(text, m.start()) for m in REPLACING.finditer(text))


def other_version(line: Line, word: Word) -> bool:
    """The amount's sentence, up to the amount, is about another version: 'Prior premium $10,000 total $11,000' puts
    both amounts in the prior version. A word that names the current terms after it ('Revised', 'Current', 'New')
    starts the current version again."""
    before = " ".join(w.text for w in line.words if w.x1 <= word.x0 + 0.5)
    sentence = normalize(re.split(r"[.;]\s+(?=[A-Z])|;", before)[-1])
    found = OTHER_VERSION.finditer(sentence)
    marks = [(m.start(), True) for m in found if not m.group(2) or replaces_a_version(sentence, m.start())]
    marks += [(m.start(), False) for m in re.finditer(r"\b(revised|current|new|renewal)\b", sentence)]
    return bool(marks) and max(marks)[1]


def about_other_version(line: Line) -> bool:
    """The whole line is about another version: it says so, and every amount on it sits in such a clause.
    "Revised premium $12,000 replaces prior premium $10,000" is not: its $12,000 is current. A line that names an
    endorsement or amendment, or replaces a field, changes a term, so it is never only about another version."""
    text = normalize(line.text)
    if not OTHER_VERSION.search(text) or ENDORSEMENT.search(text) or replaces_a_term(text):
        return False
    return all(other_version(line, word) for word, _ in amount_words(line))


def check_amendment(doc: DocView, field: str) -> Check:
    """Any line, the cited one included, that says an endorsement or revision touches this field, in full words or
    carrier shorthand ("Endt. 3 amends Gen. Agg."). A line about another version of the quote describes that version,
    not a change to this one."""
    for page in doc.parsed.pages:
        for line in page.lines:
            text = expand(normalize(line.text))
            if about_other_version(line):
                continue
            if any(w in text for w in AMENDMENT_WORDS) and any(w in text for w in FIELD_WORDS[field]):
                return Check(
                    "amendment_mention", False, "review", f'Line {line.id} may change this value: "{line.text[:120]}".'
                )
    return Check("amendment_mention", True, "review", "No endorsement or amendment mentions this field.")


def check_competing(doc: DocView, option: str, field: str, cents: int, cited: str | None) -> Check:
    """Another line labelled as the same field, in the same option, printing a different amount. Fee lines are parts
    of a sum, not competitors, so taxes and fees are not checked this way."""
    if field == "taxes_fees":
        return Check("competing_value", None, "discrepancy", "Fee lines are parts of a sum; not checked.")
    for page in doc.parsed.pages:
        for line in page.lines:
            # On the cited line itself only the other amounts can compete with the value.
            for word, other in amount_words(line):
                if line.id == cited and other == cents:
                    continue  # the value itself; other amounts on the cited line can still compete
                label = value_label(doc, line, word)
                if field not in label_fields(label) or any(x in normalize(label) for x in NOT_COMPETING):
                    continue
                if other_version(line, word):
                    continue  # another version's amount (checked by current_version when it is the cited one)
                if len(doc.option_names) > 1 and option_owner(doc, line, word) != option:
                    continue
                if other != cents:
                    return Check(
                        "competing_value",
                        False,
                        "review",
                        f"Line {line.id} ('{label}') prints a different amount for this field: {format_cents(other)}.",
                    )
    return Check("competing_value", True, "review", "No other line prints a different amount for this field.")


def check_same_print(
    doc: DocView, line: Line, words: list[Word], field: str, option: str, readings: Readings | None
) -> Check:
    """The amount is printed more than once on its line: its label and its option must fit one and the same print."""
    for word in words:
        fits_field = field in label_fields(value_label(doc, line, word, readings))
        fits_option = len(doc.option_names) <= 1 or option_owner(doc, line, word, readings) == option
        if fits_field and fits_option and not other_version(line, word):
            return Check("same_print", True, "review", "Label and option fit the same printed amount.")
    return Check(
        "same_print", False, "review", "No single printed copy of the amount has this label, option and version."
    )


def check_current(line: Line, words: list[Word]) -> Check:
    if all(other_version(line, word) for word in words):
        return Check(
            "current_version", False, "review", f"Line {line.id} describes a prior, replaced or expiring version."
        )
    return Check("current_version", True, "review", "The cited line is not about another version.")


OTHER_PARTS = re.compile(  # coverage parts of a package or program other than general liability
    r"\b(cyber|liquor|umbrella|excess|employee benefits|employers liability|auto|automobile|garage|professional"
    r"|errors and omissions|property|builders risk|inland marine|crime|pollution|environmental|employment practices"
    r"|epl|epli|directors and officers|fiduciary|workers compensation|earthquake|flood)\b"
)
GL_PART = re.compile(r"\b(general liability|cgl)\b")
HEADING_WORDS = set(re.findall(r"[a-z]+", OTHER_PARTS.pattern.replace(r"\b", " "))) | {
    "liability",
    "coverage",
    "coverages",
    "insurance",
    "part",
    "section",
    "continued",
    "commercial",
    "business",
    "security",
    "standalone",
}


def heading_part(line: Line) -> str | None:
    """What a short heading line ('CYBER', 'Excess Liability Continued', 'General Liability') says about the section
    under it: 'other', 'gl', 'unknown' (a liability heading not in the lists, e.g. 'Public Entity Liability'),
    'neutral' ('Coverages', 'Premium Summary', a table header), or None when the line is not a heading."""
    text = normalize(line.text).replace("&", " and ").rstrip(" :-–—")  # "CYBER LIABILITY:" is a heading
    words = re.findall(r"[a-z]+", text)
    if amount_words(line) or not 0 < len(words) <= 6 or ":" in text or text.endswith("."):
        return None
    if re.search(r"\.{3,}|…", line.text):  # a table of contents entry, not a heading
        return None
    other, gl = OTHER_PARTS.search(" ".join(words)), GL_PART.search(" ".join(words))
    if other and (gl or set(words) <= HEADING_WORDS):  # "Excess General Liability" is excess, not GL
        return "other"
    if gl:
        return "gl"
    return "unknown" if {"liability", "insurance"} & set(words) else "neutral"


def coverage_part(doc: DocView, line: Line) -> Line | None:
    """The heading of another coverage part (Cyber, Excess, Property ...) that the line sits under: the nearest heading
    above it, on this page or an earlier one, that names a coverage part. None when that part is general liability or
    one not in the lists, or when no heading names one."""
    lines = [ln for page in doc.parsed.pages[: line.page] for ln in page.lines]
    for above in reversed(lines[: lines.index(line)]):
        part = heading_part(above)
        if part in ("gl", "unknown"):
            return None
        if part == "other":
            return above
    return None


def check_coverage_part(doc: DocView, line: Line) -> Check:
    heading = coverage_part(doc, line)
    if heading:
        return Check(
            "coverage_part",
            False,
            "review",
            f"Line {line.id} sits under '{heading.text}' (line {heading.id}), a coverage part other than general "
            "liability.",
        )
    return Check("coverage_part", True, "review", "The cited line is not under another coverage part's heading.")


def needs_reading(checks: list[Check]) -> bool:
    """The layout could not tell which label or option a value belongs to, and nothing found an error."""
    if any(c.passed is False and c.severity == "discrepancy" for c in checks):
        return False
    return any(
        (c.name == "label_matches" and c.passed is False and c.severity == "review")
        or (c.name == "option_matches" and c.passed is None and c.severity == "review")
        for c in checks
    )


def run_checks(
    doc: DocView,
    option: str,
    field: str,
    value_text: str | None,
    line_id: str | None,
    quote: str | None,
    option_values: dict[str, int | None],
    readings: Readings | None = None,
) -> list[Check]:
    """Every check for one value. option_values holds this option's premium, taxes_fees and total in cents. readings
    are the second reader's grounded answers for the value's spots, used only where the layout leaves it unclear."""
    cents = parse_cents(value_text)
    line = doc.parsed.line(line_id) if line_id else None
    checks = [
        check_on_page(doc, line_id or "", quote if quote is not None else (line.text if line else None)),
        check_on_line(line, cents, value_text),
    ]
    words = value_words(line, cents) if line and cents is not None else []
    if line and words:
        checks += [
            check_label(doc, line, words, field, readings),
            check_option(doc, line, words, option, readings),
            check_current(line, words),
            check_coverage_part(doc, line),
        ]
        if field == "taxes_fees":
            checks.append(check_fees_complete(doc, line, words))  # layout only: a fee total is not left to a model
        if len(words) > 1:  # label and option must come from one print, whether code or the reader read them
            checks.append(check_same_print(doc, line, words, field, option, readings))
    checks += [check_adds_up(field, option_values), check_latest(doc), check_amendment(doc, field)]
    if cents is not None:
        checks.append(check_competing(doc, option, field, cents, line_id))
    if value_text and value_text.strip().startswith("+"):
        checks.append(
            Check(
                "complete_amount",
                False,
                "review",
                f"Printed as an addition ({value_text.strip()}), not as a complete amount for this field.",
            )
        )
    return checks


def status(checks: list[Check], has_value: bool) -> str:
    if not has_value:
        return "needs_review" if checks else "missing"
    if any(c.passed is False and c.severity == "discrepancy" for c in checks):
        return "discrepancy"
    if any(c.passed is False or (c.passed is None and c.severity == "review") for c in checks):
        return "needs_review"
    return "verified"


def baseline_accepts(baseline: str, checks: list[Check]) -> bool:
    """B0 accepts everything; B1 accepts when the quoted text is on the cited page; B2 when status is verified."""
    if baseline == "B0":
        return True
    if baseline == "B1":
        return any(c.name == "on_page" and c.passed for c in checks)
    return status(checks, True) == "verified"
