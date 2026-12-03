"""Plain builders shared by the tests: model replies and a record_quote payload for the dev-05 sample."""

import copy
from pathlib import Path

from studio import llm, pdf
from studio.checks import DocView

DEV = Path(__file__).resolve().parents[2] / "samples/dev"
MODEL = "claude-haiku-5-5"
NULL = {"value_text": None, "line_id": None, "quote": None, "label": None, "note": None}


def sample(packet: str, name: str | None = None) -> Path:
    folder = DEV / packet
    return folder / name if name else next(folder.glob("*.pdf"))


def doc_view(packet: str, options: list[str], name: str | None = None, newer: str | None = None) -> DocView:
    return DocView(1, "doc.pdf", pdf.parse(sample(packet, name)), options, newer)


def reply(content: list[dict], cost: float = 0.001) -> llm.Reply:
    return llm.Reply("tool_use", content, 100, 50, cost, 10)


def text(words: str) -> dict:
    return {"type": "text", "text": words}


def tool_use(name: str, args: dict, call_id: str = "t1") -> dict:
    return {"type": "tool_use", "id": call_id, "name": name, "input": args}


class Script:
    """A stand-in for llm.call: returns the given replies in order (or raises the exceptions) and records requests."""

    def __init__(self, replies: list, repeat: bool = False):
        self.replies, self.repeat, self.calls = list(replies), repeat, []

    def __call__(self, model, system, messages, tool_list, timeout=None):
        self.calls.append({"model": model, "messages": copy.deepcopy(messages), "tools": tool_list})
        item = self.replies[0] if self.repeat and len(self.replies) == 1 else self.replies.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def cited(parsed: pdf.ParsedPdf, line_id: str, value_text: str) -> dict:
    return {**NULL, "value_text": value_text, "line_id": line_id, "quote": parsed.line(line_id).text}


def option(parsed: pdf.ParsedPdf, name: str, rows: dict[str, tuple[str, str]]) -> dict:
    """An option whose fields are (line_id, value_text) pairs; fields not given stay null."""
    fields = {key: NULL for key in ("premium", "taxes_fees", "total", "each_occurrence", "general_aggregate")}
    fields["deductible"] = NULL
    fields |= {key: cited(parsed, line, value) for key, (line, value) in rows.items()}
    return {"option_name": name, "fee_lines": [], **fields}


def summit_payload(parsed: pdf.ParsedPdf) -> dict:
    """The correct reading of dev-05 (two options, fees on page 2)."""
    base = {
        "premium": ("p1L6", "$21,500.00"),
        "taxes_fees": ("p2L8", "$1,124.00"),
        "total": ("p2L9", "$22,624.00"),
        "each_occurrence": ("p1L7", "$1,000,000"),
        "general_aggregate": ("p1L8", "$2,000,000"),
        "deductible": ("p1L12", "$5,000"),
    }
    enhanced = {
        "premium": ("p1L6", "$27,900.00"),
        "taxes_fees": ("p2L8", "$1,354.40"),
        "total": ("p2L9", "$29,254.40"),
        "each_occurrence": ("p1L7", "$2,000,000"),
        "general_aggregate": ("p1L8", "$4,000,000"),
        "deductible": ("p1L12", "$2,500"),
    }
    return {
        "carrier": cited(parsed, "p1L1", "Summit Ridge Underwriters"),
        "quote_number": cited(parsed, "p1L3", "Q-41007"),
        "version_date": cited(parsed, "p1L3", "2026-11-15"),
        "options": [option(parsed, "Base", base), option(parsed, "Enhanced", enhanced)],
        "notes": [],
    }


def record_quote(payload: dict) -> llm.Reply:
    return reply([tool_use("record_quote", payload)])


def make_pdf(path: Path, pages: list[list[tuple[float, float, str]]]) -> Path:
    """A small text PDF. Each page is a list of (x, y from the top, text) items drawn at those points."""
    from reportlab.pdfgen import canvas

    sheet = canvas.Canvas(str(path), pagesize=(612, 792))
    for items in pages:
        for x, y, words in items:
            sheet.drawString(x, 792 - y, words)
        sheet.showPage()
    sheet.save()
    return path
