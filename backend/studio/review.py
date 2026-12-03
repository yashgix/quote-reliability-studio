"""The review pipeline: documents in, extraction run, values with checks out. Shared by the API, the agent and evals."""

import hashlib
import re
from dataclasses import dataclass
from datetime import date, datetime
from itertools import combinations
from pathlib import Path

from . import budget, reader, store
from .checks import (
    FIELDS,
    Check,
    DocView,
    Identity,
    needs_reading,
    normalize,
    row_label,
    run_checks,
    status,
    value_words,
)
from .extract import PROMPT_VERSION, QuoteOut, extract, prompt_hash
from .money import format_cents, parse_cents
from .pdf import ParsedPdf, check_pages, check_text, parse

_parsed: dict[str, ParsedPdf] = {}  # by sha256; documents never change once stored
DATE_FORMATS = ("%Y-%m-%d", "%B %d, %Y", "%b %d, %Y", "%m/%d/%Y", "%d %B %Y")


def parsed(document: dict) -> ParsedPdf:
    if document["sha256"] not in _parsed:
        _parsed[document["sha256"]] = parse(Path(document["path"]))
    return _parsed[document["sha256"]]


def add_document(account_id: int, source: Path, filename: str, origin: str) -> int:
    """Copy a PDF into the store and record its pages. A page without text marks the document, it is not an error."""
    data = source.read_bytes()
    uploads = store.folder() / "uploads"  # next to the database, so evaluation files stay apart
    uploads.mkdir(parents=True, exist_ok=True)
    target = uploads / f"{hashlib.sha256(data).hexdigest()}.pdf"
    target.write_bytes(data)
    try:
        check_pages(target)
        pdf = parse(target)
        check_text(pdf)
    except Exception as exc:  # pdfplumber raises many types for damaged files
        return store.insert(
            "documents",
            account_id=account_id,
            filename=filename,
            path=str(target),
            sha256=hashlib.sha256(data).hexdigest(),
            page_count=0,
            origin=origin,
            pages=[],
            text_ok=0,
            problem=f"Not a readable PDF ({exc if isinstance(exc, ValueError) else type(exc).__name__}).",
            created_at=store.now(),
        )
    _parsed[pdf.sha256] = pdf
    blank = [p.number for p in pdf.pages if not p.has_text]
    problem = None
    if len(blank) == len(pdf.pages):
        problem = "No page has a text layer (scanned?). This app reads digital PDFs only."
    elif blank:
        problem = f"Page {', '.join(map(str, blank))} has no text layer and cannot be read."
    return store.insert(
        "documents",
        account_id=account_id,
        filename=filename,
        path=str(target),
        sha256=pdf.sha256,
        page_count=len(pdf.pages),
        origin=origin,
        pages=[{"width": p.width, "height": p.height} for p in pdf.pages],
        text_ok=int(len(blank) < len(pdf.pages)),
        problem=problem,
        created_at=store.now(),
    )


def documents(account_id: int) -> list[dict]:
    return store.rows("SELECT * FROM documents WHERE account_id = ? ORDER BY id", account_id)


@budget.run()
def run_extraction(run_id: int) -> None:
    """Extract every readable document of the run's account, then build its values. Updates the run row."""
    run = store.one("SELECT * FROM runs WHERE id = ?", run_id)
    assert run is not None
    total_cost, total_ms, errors, attempted = 0.0, 0, [], 0
    for document in documents(run["account_id"]):
        if not document["text_ok"]:
            continue
        attempted += 1
        result = extract(parsed(document), document["filename"], run["model"])
        store.insert(
            "extractions",
            run_id=run_id,
            document_id=document["id"],
            output_json=result.output.model_dump() if result.output else None,
            error=result.error,
            cost_usd=result.cost_usd,
            latency_ms=result.ms,
            attempts=result.attempts,
        )
        total_cost, total_ms = total_cost + result.cost_usd, total_ms + result.ms
        if result.error:
            errors.append(f"{document['filename']}: {result.error}")
        store.update("runs", run_id, cost_usd=total_cost)
    build_values(run_id)
    store.update(
        "runs",
        run_id,
        status="failed" if not attempted or len(errors) == attempted else "done",  # partial failures keep `error`
        error="; ".join(errors) or None,
        latency_ms=total_ms,
        finished_at=store.now(),
    )


def start_run(account_id: int, model: str) -> int:
    return store.insert(
        "runs",
        account_id=account_id,
        model=model,
        prompt_version=f"{PROMPT_VERSION}@{prompt_hash()}",
        status="running",
        started_at=store.now(),
    )


def outputs(run_id: int) -> dict[int, QuoteOut]:
    rows = store.rows(
        "SELECT document_id, output_json FROM extractions WHERE run_id = ? AND output_json IS NOT NULL", run_id
    )
    return {row["document_id"]: QuoteOut.model_validate(row["output"]) for row in rows}


def cited_ok(parsed_pdf: ParsedPdf, line_id: str | None, value_text: str | None) -> bool:
    """Metadata counts only if its value is printed on the line it cites."""
    line = parsed_pdf.line(line_id) if line_id else None
    return bool(line and value_text and normalize(value_text) in normalize(line.text))


DATE = re.compile(r"\d{4}-\d{2}-\d{2}|[A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2}/\d{1,2}/\d{4}|\d{1,2} [A-Z][a-z]+ \d{4}")


def parse_date(text: str | None) -> date | None:
    match = DATE.search(text or "")
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(match.group(0), fmt).date() if match else None
        except ValueError:
            continue
    return None


def dates_in(text: str) -> set[date]:
    return {d for m in DATE.finditer(text) if (d := parse_date(m.group(0)))}


REVISION = re.compile(r"[\s\-_/]*\(?\b(rev(ision)?|version|ver|v|r)\.?\s*[-#]?\s*\d+\)?$")
REVISION_WORDS = re.compile(r"\b(supersed|replac|revis)\w*")
NEGATION = re.compile(r"\b(no|not|cannot|never|without|neither|nor)\b|n't\b")  # "cannot replace GL-R2": no evidence
NUMBER_LABEL = re.compile(r"\bno\.\s*:?\s*(?=\S*\d)")  # "Quote No. GL-R2" labels a number, it denies nothing
MARKER_WORD = re.compile(r"\b(rev|revision|version|ver)\b")  # "R2" or "v3" alone may be part of a quote number
NAME_NOISE = {"llc", "inc", "co", "corp", "company", "ltd", "the", "and", "of"}
CARRIER_NOISE = NAME_NOISE | {"insurance", "mutual", "casualty", "indemnity", "group", "corporation", "fictional"}
PRIMARY_INSURED = re.compile(  # not "Additional Insured:" or "Additional Named Insured:"
    r"\b(?<!additional )(?:(?:first )?named insured|(?<!named )insured|applicant)\s*:\s*(.+)", re.IGNORECASE
)
PRINTED_VERSION = re.compile(r"\b(?:version|revision|rev)\b\.?\s*:?\s*(\d+)\b")


def quote_key(number: str) -> str:
    """The quote number without a revision suffix: 'RCM-60417 Rev 1', 'RCM-60417 Rev 2' and 'RCM-60417' share one key.
    A shared key makes two documents candidates for one quote; relation() decides from the documents."""
    return REVISION.sub("", normalize(number)).strip()


@dataclass
class Version:
    """A document's identity evidence: its quote number and date (both printed where cited), carrier and insured."""

    doc_id: int
    filename: str
    number: str
    dated: str
    issued: date
    carrier: str | None
    insured: set[str]
    pdf: ParsedPdf
    text: str  # every printed line, for checking whether a name is printed anywhere in it

    def label(self) -> str:
        return f"{self.number} dated {self.dated} ({self.filename})"


def insured_words(pdf: ParsedPdf) -> set[str]:
    """The words of the insured's name on the first 'Insured:', 'Named Insured:' or 'Applicant:' line (never an
    additional insured), up to an address, a note or the next label. Empty when none is printed."""
    for line in (ln for page in pdf.pages for ln in page.lines):
        found = PRIMARY_INSURED.search(line.text)
        if found:
            name = re.split(r",|\(|\s\S+(?: \S+)?:\s", found.group(1))[0]
            return set(re.findall(r"[a-z0-9]+", name.lower())) - NAME_NOISE
    return set()


def version_of(doc_id: int, filename: str, pdf: ParsedPdf, out: QuoteOut) -> Version | None:
    number, dated, carrier = out.quote_number, out.version_date, out.carrier
    issued = parse_date(dated.value_text)
    if not (
        issued and cited_ok(pdf, number.line_id, number.value_text) and cited_ok(pdf, dated.line_id, dated.value_text)
    ):
        return None
    known_carrier = normalize(carrier.value_text or "") if cited_ok(pdf, carrier.line_id, carrier.value_text) else None
    return Version(
        doc_id,
        filename,
        number.value_text or "",
        dated.value_text or "",
        issued,
        known_carrier,
        insured_words(pdf),
        pdf,
        " ".join(ln.text for page in pdf.pages for ln in page.lines),
    )


def negated(text: str) -> bool:
    return bool(NEGATION.search(NUMBER_LABEL.sub(" ", normalize(text).replace("’", "'"))))


DENIAL_REACH = 3  # lines before and after: a denial can wrap ("This quote does not" / "under any circumstances" / ...)


def revision_windows(version: Version) -> list[tuple[str, bool]]:
    """Each line that speaks of a revision or a version ('supersedes', 'replaces', 'revised', 'Version 3', 'Rev 3',
    'current version', a quote number with a revision marker), and whether it is denied: a negation anywhere within
    DENIAL_REACH lines of it, even one about something else. More review, never a false link."""
    lines = [ln.text for page in version.pdf.pages for ln in page.lines]
    return [
        (text, negated(" ".join(lines[max(i - DENIAL_REACH, 0) : i + DENIAL_REACH + 1])))
        for i, text in enumerate(lines)
        if REVISION_WORDS.search(normalize(text)) or MARKER_WORD.search(normalize(text))
    ]


def revision_lines(version: Version) -> list[str]:
    """The lines that say the document replaces or revises something and that no negation denies."""
    return [text for text, denied in revision_windows(version) if not denied and REVISION_WORDS.search(normalize(text))]


def names_number(new: Version, old: Version, denied_too: bool = False) -> bool:
    """A revision line of `new` names the other quote number ('This quote supersedes quote 4471'). With `denied_too`,
    a denied one counts as well: it makes the pair a candidate, so the denial leaves both documents in review."""
    texts = [text for text, _ in revision_windows(new)] if denied_too else revision_lines(new)
    other = normalize(old.number) != normalize(new.number)
    return other and any(reader.contains(text, old.number) for text in texts)


def says_it_replaces(new: Version, old: Version) -> bool:
    """A revision line of `new` names `old`: its quote number, its revision marker ('Rev 1') or its date."""
    marker = normalize(old.number).removeprefix(quote_key(old.number)).strip(" -_/()")
    return names_number(new, old) or any(
        (marker and reader.contains(text, marker)) or old.issued in dates_in(text) for text in revision_lines(new)
    )


def carrier_conflict(old: Version, new: Version) -> str | None:
    """None when the carrier names agree: one contains the other, or each is printed in the other document ('Acme
    Mutual' and 'Mutual Insurance Company' cut from one name). 'strong' when they share no distinctive word and
    neither is printed in the other document. Anything between ('Acme Mutual Insurance Co.', 'Acme-Mutual') is
    'uncertain'."""
    if not (old.carrier and new.carrier) or old.carrier in new.carrier or new.carrier in old.carrier:
        return None
    found = [reader.contains(new.text, old.carrier), reader.contains(old.text, new.carrier)]
    if all(found):
        return None
    shared = distinctive(old.carrier) & distinctive(new.carrier)
    return "uncertain" if shared or any(found) else "strong"


def distinctive(name: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", name.lower())) - CARRIER_NOISE


def insured_conflict(old: Version, new: Version) -> str | None:
    """None when the insured names are the same words or one is unknown. 'strong' when they share no word and no word
    of either is printed in the other document. Any other difference ('Kestrel Pottery', 'Kestrel Plumbing') is
    'uncertain'."""
    if not (old.insured and new.insured) or old.insured == new.insured:
        return None
    printed = old.insured & set(reader.tokens(new.text)) or new.insured & set(reader.tokens(old.text))
    return "uncertain" if printed or old.insured & new.insured else "strong"


def printed_version(version: Version) -> int | None:
    """The version number the document prints for itself ('Version: 2 (Revised)'), if any."""
    found = PRINTED_VERSION.search(normalize(version.text))
    return int(found.group(1)) if found else None


def relation(old: Version, new: Version) -> tuple[str, str]:
    """Whether `new` (not dated before `old`) replaces it, from what the documents print. 'separate' (both current)
    needs strong evidence against one quote: carriers that differ outright, or (for different numbers) insureds that
    do, with nothing printed saying they are one quote. 'revision' needs a coherent carrier and insured plus a printed
    sign of revision: a revision line naming the older quote, its marker or its date, a revision word in the number, or
    a higher printed version number. A later date alone, or any uncertain difference, is 'ambiguous'."""
    pair = f"{old.label()} and {new.label()}"
    same_number = normalize(old.number) == normalize(new.number)
    stated = says_it_replaces(new, old)
    carrier, insured = carrier_conflict(old, new), insured_conflict(old, new)
    why = " and ".join(
        f"{'different' if level == 'strong' else 'possibly different'} {what}"
        for what, level in (("carriers", carrier), ("insureds", insured))
        if level
    )
    if (carrier == "strong" or (insured == "strong" and not same_number)) and not stated:
        return "separate", f"{pair} print {why}"
    if why:
        return "ambiguous", f"{pair} print {why}"
    if old.issued == new.issued:
        return "ambiguous", f"{pair} carry the same date"
    if any(denied for _, denied in revision_windows(new)):  # no evidence of any kind outweighs a printed denial
        return "ambiguous", f"{new.label()} prints a denial near its revision wording"
    if stated:
        return "revision", f"{new.label()} says it replaces {old.label()}"
    if MARKER_WORD.search(normalize(new.number)):
        return "revision", f"{new.label()} is marked as a revision of {old.number}"
    before, after = printed_version(old), printed_version(new)
    if before is not None and after is not None and after > before:
        return "revision", f"{new.label()} prints version {after}, {old.label()} version {before}"
    return "ambiguous", f"{pair} look alike, but neither says it replaces the other"


def candidates(versions: list[Version]) -> list[tuple[Version, Version]]:
    """Pairs (older, newer) that may be one quote: the same number apart from a revision suffix, or a revision line
    of the newer naming the older's number, even a denied one."""
    pairs = []
    for old, new in combinations(sorted(versions, key=lambda v: v.issued), 2):
        if quote_key(old.number) == quote_key(new.number) or names_number(new, old, denied_too=True):
            pairs.append((old, new))
    return pairs


def link_versions(views: dict[int, DocView], versions: list[Version]) -> None:
    """Older revisions point at the newest one; when the relation is ambiguous, a document that may be replaced says
    so; every candidate document gets its identity for the UI."""
    found: dict[int, list[tuple[str, str, int]]] = {}
    newest: dict[int, Version] = {}
    for old, new in candidates(versions):
        kind, note = relation(old, new)
        found.setdefault(old.doc_id, []).append((kind, note, new.doc_id))
        found.setdefault(new.doc_id, []).append((kind, note, old.doc_id))
        if kind == "revision" and (old.doc_id not in newest or new.issued > newest[old.doc_id].issued):
            newest[old.doc_id] = new
        if kind == "ambiguous":  # either could be current: both documents' values go to review
            views[old.doc_id].version_unclear = views[new.doc_id].version_unclear = note
    for doc_id, latest in newest.items():
        views[doc_id].newer_version = latest.label()
    for doc_id, relations in found.items():
        kinds = {kind for kind, _, _ in relations}
        kind = next(k for k in ("ambiguous", "revision", "separate") if k in kinds)
        notes = "; ".join(dict.fromkeys(note for _, note, _ in relations))
        views[doc_id].identity = Identity(kind, notes, sorted({other for _, _, other in relations}))


def doc_views(account_id: int, outs: dict[int, QuoteOut]) -> dict[int, DocView]:
    """DocViews with version links worked out from validated quote numbers, dates, carriers, insureds and revision
    wording."""
    docs = {d["id"]: d for d in documents(account_id)}
    views: dict[int, DocView] = {}
    versions = []
    for doc_id, out in outs.items():
        pdf = parsed(docs[doc_id])
        views[doc_id] = DocView(doc_id, docs[doc_id]["filename"], pdf, [o.option_name for o in out.options])
        version = version_of(doc_id, docs[doc_id]["filename"], pdf, out)
        if version:
            versions.append(version)
    link_versions(views, versions)
    if len(outs) < len(docs):  # a document that could not be read or extracted might be a newer version
        for view in views.values():
            view.versions_unsettled = True
    return views


def fee_lines_problem(option, pdf: ParsedPdf | None = None) -> str | None:
    """Why the fee lines cannot simply be added up: a line listed twice, or a (sub)total listed with its parts. The
    printed line is read when the document is at hand; the model's label and quote are only a fallback."""
    cited = [(line.line_id, parse_cents(line.value_text)) for line in option.fee_lines]
    for line_id, cents in sorted({c for c in cited if c[0] and cited.count(c) > 1}, key=str):
        if cited.count((line_id, cents)) > fee_prints(option, pdf, line_id, cents):
            return f"Line {line_id} is listed more than once among the fee lines, so no sum is taken."
    for line in option.fee_lines:  # judged by the printed label, not by arithmetic: $100, $50, $50 can be three fees
        printed = pdf.line(line.line_id) if pdf and line.line_id else None
        text = printed.text if printed else f"{line.label or ''} {line.quote or ''}"
        if "total" in normalize(text):
            return f"Line {line.line_id} is a total of fees, listed among its parts, so no sum is taken."
    return None


def fee_prints(option, pdf: ParsedPdf | None, line_id: str, cents: int | None) -> int:
    """How many times one amount may be cited as a fee on one line: as often as it is printed, but only on the
    option's own row (labelled with its name) and only if no other field of the option has that amount. Else once."""
    printed = pdf.line(line_id) if pdf else None
    if printed is None or cents is None or normalize(row_label(printed)) != normalize(option.option_name):
        return 1
    if any(parse_cents(getattr(option, field).value_text) == cents for field in FIELDS if field != "taxes_fees"):
        return 1  # the same amount is also another of its fields: which print is a fee is not clear
    return len(value_words(printed, cents))


def option_cents(option, pdf: ParsedPdf | None = None) -> dict[str, int | None]:
    fees = parse_cents(option.taxes_fees.value_text)
    if fees is None and option.fee_lines and not fee_lines_problem(option, pdf):
        parts = [parse_cents(line.value_text) for line in option.fee_lines]
        fees = sum(parts) if all(p is not None for p in parts) else None  # type: ignore[arg-type]
    return {
        "premium": parse_cents(option.premium.value_text),
        "taxes_fees": fees,
        "total": parse_cents(option.total.value_text),
    }


def checked(
    view: DocView,
    option_name: str,
    field: str,
    value_text: str | None,
    line_id: str | None,
    quote: str | None,
    values: dict[str, int | None],
    document_reading: reader.Result | None = None,
) -> list[Check]:
    """Every check for one value. Where the layout leaves its label or option unclear and nothing found an error, the
    second reader (if on) is asked, and the checks run again with what it grounded. `document_reading` is the reader's
    result for the whole document, made once when values are built: it is used as it is, a failed reading included,
    so nothing is asked again per value."""
    checks = run_checks(view, option_name, field, value_text, line_id, quote, values)
    if not reader.enabled() or not needs_reading(checks):
        return checks
    spots = reader.spots(view, line_id, parse_cents(value_text))
    result = reader.read(view, spots) if document_reading is None else document_reading
    if result.error:
        return [*checks, Check("second_reader", None, "review", f"The second reader could not run: {result.error}")]
    readings = {s.key: result.readings[s.key] for s in spots if s.key in result.readings}
    rechecked = run_checks(view, option_name, field, value_text, line_id, quote, values, readings)
    found = any(r.label or r.option for r in readings.values())
    detail = " ".join(r.detail for r in readings.values()) or "The second reader had nothing to read."
    return [*rechecked, Check("second_reader", True if found else None, "review", detail)]


def wanted_spots(view: DocView, out: QuoteOut) -> list[reader.Spot]:
    """The spots the second reader will be asked about, so one call per document can answer them all."""
    wanted = []
    for option in out.options:
        values = option_cents(option, view.parsed)
        cited = [(field, getattr(option, field)) for field in FIELDS] + [("taxes_fees", c) for c in option.fee_lines]
        for field, value in cited:
            if value.value_text and needs_reading(
                run_checks(view, option.option_name, field, value.value_text, value.line_id, value.quote, values)
            ):
                wanted += reader.spots(view, value.line_id, parse_cents(value.value_text))
    return wanted


def fee_parts_checks(
    view: DocView, option, values: dict[str, int | None], document_reading: reader.Result | None
) -> list[Check]:
    """Taxes and fees computed from separate lines: every line is checked, and the result says it was computed."""
    checks = []
    for line in option.fee_lines:
        cited = (line.value_text, line.line_id, line.quote)
        for check in checked(view, option.option_name, "taxes_fees", *cited, values, document_reading):
            if check.name in ("on_page", "value_on_line", "label_matches", "option_matches"):
                check.detail = f"{line.label or line.line_id}: {check.detail}"
            checks.append(check)
    seen, unique = set(), []
    for check in checks:  # document-level checks repeat for every line; keep one of each
        key = (check.name, check.detail)
        if key not in seen:
            seen.add(key)
            unique.append(check)
    problem = fee_lines_problem(option, view.parsed)
    if problem:
        unique.append(Check("fee_lines_distinct", False, "discrepancy", problem))
    return unique + [
        Check(
            "computed",
            None,
            "discrepancy",
            f"No printed total of taxes and fees; the sum of {len(option.fee_lines)} lines was computed by code.",
        )
    ]


def build_values(run_id: int) -> None:
    run = store.one("SELECT * FROM runs WHERE id = ?", run_id)
    assert run is not None
    outs = outputs(run_id)
    views = doc_views(run["account_id"], outs)
    for doc_id, out in outs.items():
        document_reading = read_document(run_id, views[doc_id], out) if reader.enabled() else None
        for option in out.options:
            store_option(run_id, views[doc_id], option, document_reading)


def read_document(run_id: int, view: DocView, out: QuoteOut) -> reader.Result:
    """One second-reader call for every spot of the document that needs one; what it cost, failed or not, is added
    to the run."""
    wanted = wanted_spots(view, out)
    if not wanted:
        return reader.Result({}, 0.0, None)
    result = reader.read(view, wanted)
    spent = store.get("SELECT cost_usd FROM runs WHERE id = ?", run_id)["cost_usd"]
    store.update("runs", run_id, cost_usd=spent + result.cost_usd)
    return result


def store_option(run_id: int, view: DocView, option, document_reading: reader.Result | None = None) -> None:
    values = option_cents(option, view.parsed)
    for field in FIELDS:
        cited = getattr(option, field)
        computed = field == "taxes_fees" and cited.value_text is None and bool(option.fee_lines)
        if computed:
            checks = fee_parts_checks(view, option, values, document_reading)
            first = option.fee_lines[0]
            cents = values["taxes_fees"]
            value_text = format_cents(cents) if cents is not None else None
            line_id, quote, label = first.line_id, first.quote, "computed from fee lines"
        else:
            value_text, line_id, quote, label = cited.value_text, cited.line_id, cited.quote, cited.label
            cents = parse_cents(value_text)
            checks = []
            if value_text:
                checks = checked(view, option.option_name, field, value_text, line_id, quote, values, document_reading)
        has_value = cents is not None or bool(value_text)
        if not has_value and cited.note:
            checks = [Check("left_empty", False, "review", f"The extraction left this empty: {cited.note}")]
        store.insert(
            "field_values",
            run_id=run_id,
            document_id=view.id,
            option_name=option.option_name,
            field=field,
            value_text=value_text,
            value_cents=cents,
            line_id=line_id,
            quote=quote,
            label=label,
            note=cited.note,
            parts_json=[p.model_dump() for p in option.fee_lines] if computed else None,
            status=status(checks, has_value),
            checks=[c.to_dict() for c in checks],
        )
