"""Second reader: when the layout does not show which label or option a printed amount belongs to, a second model reads
the document blind (no claimed field, option or value is sent) and names the printed words. Code grounds them before
they count: the words must be printed on the line named, on the amount's page or the page before, and the label words
must mean the field the reader names."""

import hashlib
import re
import threading
from dataclasses import dataclass
from pathlib import Path

from . import llm, store
from .checks import (
    HEADER_LINE_GAP,
    HEADER_REACH,
    DocView,
    Reading,
    Readings,
    amount_words,
    cells_of,
    label_fields,
    limit_label,
    names_two_fields,
    normalize,
    option_named,
    spot_key,
)
from .money import amounts, format_cents
from .pdf import Line, Word, numbered_text

PROMPT_VERSION = "read_v1"
PROMPT = (Path(__file__).resolve().parents[1] / "prompts" / f"{PROMPT_VERSION}.md").read_text()
PROMPT_HASH = hashlib.sha256(PROMPT.encode()).hexdigest()[:12]
_settings: dict[str, str | None] = {"model": None}


def configure(model: str | None) -> None:
    """Turn the second reader on (a model) or off (None)."""
    _settings.update(model=model)


def enabled() -> bool:
    return bool(_settings["model"])


@dataclass
class Spot:
    line: Line
    word: Word
    cents: int

    @property
    def key(self) -> str:
        return spot_key(self.line, self.word)

    def describe(self, number: int) -> str:
        same = [w for w, c in amount_words(self.line) if c == self.cents]
        which = ""
        if len(same) > 1:
            which = f" (number {same.index(self.word) + 1} of {len(same)} printed like that on the line)"
        return f"{number}. line {self.line.id}: the amount {format_cents(self.cents)}{which}"


def spots(doc: DocView, line_id: str | None, cents: int | None) -> list[Spot]:
    """Every amount on the value's line, in reading order: the reader reads the whole row, so the list does not point
    at the amount being checked."""
    line = doc.parsed.line(line_id) if line_id else None
    if line is None or cents is None:
        return []
    return [Spot(line, word, c) for word, c in amount_words(line)]


@dataclass
class Result:
    readings: Readings
    cost_usd: float
    error: str | None


FIELD_CHOICES = {
    "premium",
    "taxes_fees",
    "total",
    "each_occurrence",
    "general_aggregate",
    "deductible",
    "other",
    "unclear",
}
_inflight: dict[str, threading.Lock] = {}
_inflight_guard = threading.Lock()
spent = {"calls": 0, "usd": 0.0}  # every charged call in this process, usable or not (evaluation scripts report it)


def count(cost_usd: float) -> None:
    with _inflight_guard:
        spent["calls"] += 1
        spent["usd"] += cost_usd


def cached(doc: DocView, spot: Spot, model: str) -> dict | None:
    row = store.one(
        "SELECT reading_json FROM readings WHERE sha256 = ? AND spot = ? AND model = ? AND prompt = ?",
        doc.parsed.sha256,
        spot.key,
        model,
        PROMPT_HASH,
    )
    return row["reading"] if row else None


def read(doc: DocView, wanted: list[Spot]) -> Result:
    """Readings for the spots, from the cache or one model call for the rest. One read per document at a time, so
    two checks of the same row never pay twice."""
    model = _settings["model"]
    assert model, "the second reader is off"
    with _inflight_guard:
        lock = _inflight.setdefault(doc.parsed.sha256, threading.Lock())
    with lock:
        readings: Readings = {}
        missing = []
        for spot in {s.key: s for s in wanted}.values():
            raw = cached(doc, spot, model)
            if raw is None:
                missing.append(spot)
            else:
                readings[spot.key] = ground(doc, spot, raw, model)
        if not missing:
            return Result(readings, 0.0, None)
        return ask(doc, missing, readings, model)


def ask(doc: DocView, missing: list[Spot], readings: Readings, model: str) -> Result:
    missing.sort(key=lambda s: (s.line.page, int(s.line.id.partition("L")[2]), s.word.x0))
    listing = "\n".join(spot.describe(n) for n, spot in enumerate(missing, start=1))
    text = f"{numbered_text(doc.parsed, doc.title)}\n\nSpots:\n{listing}"
    try:
        messages = [{"role": "user", "content": [{"type": "text", "text": text}]}]
        reply = llm.call(model, PROMPT, messages, llm.tools("record_readings"))
    except llm.ModelError as exc:
        if exc.cost_usd:  # charged, but ended badly (e.g. truncated); a refused call costs nothing
            count(exc.cost_usd)
        return Result(readings, exc.cost_usd, str(exc))
    count(reply.cost_usd)
    answers, problem = valid_answers(reply.content, len(missing))
    if problem:  # nothing is cached, nothing changes: the values stay with what the code found
        return Result(readings, reply.cost_usd, f"the second reader's answer was not usable: {problem}")
    for spot, raw in zip(missing, answers, strict=True):
        store.insert(
            "readings",
            sha256=doc.parsed.sha256,
            spot=spot.key,
            model=model,
            prompt=PROMPT_HASH,
            reading_json=raw,
            cost_usd=reply.cost_usd / len(missing),
            created_at=store.now(),
        )
        readings[spot.key] = ground(doc, spot, raw, model)
    return Result(readings, reply.cost_usd, None)


def valid_answers(content: list[dict], count: int) -> tuple[list[dict], str | None]:
    """Exactly one record_readings call, with one well-formed reading for each spot 1..count, in spot order."""
    calls = [b.get("input") for b in content if b.get("type") == "tool_use" and b.get("name") == "record_readings"]
    if len(calls) != 1 or not isinstance(calls[0], dict) or not isinstance(calls[0].get("readings"), list):
        return [], "expected one record_readings call with a list of readings"
    answers = calls[0]["readings"]
    texts = ("label_words", "label_line", "option_words", "option_line")
    for a in answers:
        if not isinstance(a, dict) or not isinstance(a.get("field"), str) or a["field"] not in FIELD_CHOICES:
            return [], "a reading is malformed"
        if not isinstance(a.get("reason"), str) or type(a.get("spot")) is not int:
            return [], "a reading is malformed"
        if any(k not in a or (a[k] is not None and not isinstance(a[k], str)) for k in texts):
            return [], "a reading lacks a label or option entry, or gives one that is not text"
    if sorted(a["spot"] for a in answers) != list(range(1, count + 1)):
        return [], f"expected one reading for each of the {count} spots"
    return sorted(answers, key=lambda a: a["spot"]), None


COLUMN_SLACK = 30.0  # points: a header cell may be a little wider than the amounts under it
STACK = 3  # lines: a header printed over at most three lines


def tokens(text: str) -> list[str]:
    return [t.strip(".,:;()") for t in normalize(text).split()]


def contains(text: str, words: str) -> bool:
    return f" {' '.join(tokens(words))} " in f" {' '.join(tokens(text))} "


def left_run(line: Line, word: Word, words: str) -> list[Word] | None:
    """The words printed after `words` and before the amount on the same line, if `words` is printed there."""
    left = [w for w in line.words if w.x1 <= word.x0 + 0.5]
    have, want = [" ".join(tokens(w.text)) for w in left], tokens(words)
    starts = [i for i in range(len(have) - len(want) + 1) if want and have[i : i + len(want)] == want]
    return left[starts[-1] + len(want) :] if starts else None


def same_clause(between: list[Word]) -> bool:
    """Nothing between a label and its amount starts a new clause: no other amount, no ';', no new sentence, no other
    coverage named ("the general aggregate is unavailable; the cyber limit is $2,000,000")."""
    raw = " ".join(w.text for w in between)
    if any(amounts(w.text) for w in between) or ";" in raw or re.search(r"\.\s+[A-Z]", raw):
        return False
    return limit_label(normalize(raw))


def whole_clause(line: Line, word: Word) -> str:
    """Everything printed before the amount since the previous amount or ';'. A period does not end it, so a
    qualifier before an abbreviation stays: 'Cyber Liab. General Aggregate' keeps 'Cyber'."""
    before: list[str] = []
    for w in (w for w in line.words if w.x1 <= word.x0 + 0.5):
        before = [] if amounts(w.text) else [*before, w.text]
    return " ".join(before).split(";")[-1]


def fits_whole_clause(clause: str, field: str) -> bool:
    """The reader's words are part of a clause: the whole of it, qualifiers before them included, must not mean
    something else ("Cyber general aggregate limit is" is not the general aggregate)."""
    meaning = label_fields(clause)
    return meaning == {field} if meaning else limit_label(normalize(clause))


def header_block(doc: DocView, spot: Spot) -> list[Line]:
    """The header rows over the amount's table: the nearest line above without amounts (other rows of the table are
    skipped), within reach, and the lines stacked right above it."""
    lines = doc.parsed.pages[spot.line.page - 1].lines
    above = [ln for ln in lines[: lines.index(spot.line)] if spot.line.bbox[1] - ln.bbox[3] <= HEADER_REACH]
    plain = [ln for ln in reversed(above) if not amount_words(ln)]
    if not plain:
        return []
    block = [plain[0]]
    for upper in plain[1:STACK]:
        if block[-1].bbox[1] - upper.bbox[3] > HEADER_LINE_GAP:
            break
        block.append(upper)
    return block[::-1]


def column_cells(block: list[Line], spot: Spot) -> str:
    """The header text over the amount's column: the cell over the amount on the lowest header line, then on each line
    above the whole cells that touch that cell (a centred qualifier such as 'Cyber' is often wider or offset)."""
    x0, x1 = spot.word.x0 - COLUMN_SLACK, spot.word.x1 + COLUMN_SLACK
    lowest = [c for c in cells_of(block[-1]) if c[-1].x1 > x0 and c[0].x0 < x1] if block else []
    if len(lowest) != 1:
        return ""  # no cell, or two, over the amount: the column is not clear
    span, parts = (lowest[0][0].x0, lowest[0][-1].x1), [" ".join(w.text for w in lowest[0])]
    for row in reversed(block[:-1]):
        touching = [c for c in cells_of(row) if c[-1].x1 > span[0] - COLUMN_SLACK and c[0].x0 < span[1] + COLUMN_SLACK]
        if not touching:
            break
        parts.insert(0, " ".join(" ".join(w.text for w in c) for c in touching))
        span = (min(span[0], touching[0][0].x0), max(span[1], touching[-1][-1].x1))
    return " ".join(parts)


def label_bound(doc: DocView, spot: Spot, words: str | None, line_id: str | None, field: str | None) -> bool:
    """The label words name `field` and belong to this amount: in its own clause on its line, whose whole text names the
    same field or none, or within the full header of its column, whose whole text names the same field. Qualifiers
    count in both: 'Cyber' before 'general aggregate', or 'Cyber' over 'Aggregate'."""
    line = doc.parsed.line(line_id) if words and line_id else None
    if line is None or not words or field not in label_fields(words):
        return False
    if line is spot.line:
        between = left_run(line, spot.word, words)
        clause = whole_clause(line, spot.word)
        return between is not None and same_clause(between) and fits_whole_clause(clause, field)
    block = header_block(doc, spot)
    if line not in block:
        return False
    header = column_cells(block, spot)
    if not header or names_two_fields(header) or label_fields(header) != {field}:
        return False
    return all(t in tokens(header) for t in tokens(words))


def names_option(doc: DocView, line: Line) -> bool:
    return any(contains(line.text, name) for name in doc.option_names)


def option_bound(doc: DocView, spot: Spot, words: str | None, line_id: str | None) -> str | None:
    """The option the words name, if it owns this amount: named before it in its own clause, as the header of its
    column, or as the nearest option heading above it (no other option named in between). The option's name must be
    printed on the line cited."""
    name = option_named(doc, words or "")
    line = doc.parsed.line(line_id) if name and line_id else None
    if line is None or name is None or not contains(line.text, name):
        return None
    if line is spot.line:
        between = left_run(line, spot.word, name)
        later = " ".join(w.text for w in between or [])
        others = [o for o in doc.option_names if o != name and contains(later, o)]
        return name if between is not None and same_clause(between) and not others else None
    lines = doc.parsed.pages[spot.line.page - 1].lines
    if line.page == spot.line.page and lines.index(line) < lines.index(spot.line):
        x0, x1 = spot.word.x0 - COLUMN_SLACK, spot.word.x1 + COLUMN_SLACK
        cells = [" ".join(w.text for w in c) for c in cells_of(line) if c[-1].x1 > x0 and c[0].x0 < x1]
        if len([o for o in doc.option_names if contains(line.text, o)]) > 1:  # a row of option names: a column header
            return name if any(option_named(doc, c) == name for c in cells) else None
        gap = lines[lines.index(line) + 1 : lines.index(spot.line)]
    elif line.page == spot.line.page - 1:
        before = doc.parsed.pages[line.page - 1].lines
        gap = before[before.index(line) + 1 :] + lines[: lines.index(spot.line)]
    else:
        return None
    return name if not any(names_option(doc, g) for g in gap) else None


def ground(doc: DocView, spot: Spot, raw: dict, model: str) -> Reading:
    field, label_words, option_words = raw.get("field"), raw.get("label_words"), raw.get("option_words")
    label = label_words if label_bound(doc, spot, label_words, raw.get("label_line"), field) else None
    option = option_bound(doc, spot, option_words, raw.get("option_line"))
    said = f"label '{label_words}' ({raw.get('label_line')}), field {field}"
    if option_words:
        said += f", option '{option_words}' ({raw.get('option_line')})"
    kept = [part for part, ok in (("label", label), ("option", option)) if ok]
    who = llm.LABELS.get(model, model)
    detail = f"Second reader ({who}) read {said}. Bound to the amount: {', '.join(kept) or 'nothing'}."
    return Reading(model, label, option, detail)
