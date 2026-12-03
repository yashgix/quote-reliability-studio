"""PDF to numbered lines with boxes (pdfplumber) and page images (pypdfium2)."""

import hashlib
import io
import threading
from dataclasses import dataclass, field
from pathlib import Path

import pdfplumber
import pypdfium2

LINE_TOLERANCE = 3.0  # points; words whose tops differ by less are on one line
MAX_PAGES = 40
MAX_PAGE_POINTS = 2000  # wider than A1 paper, and still safe to render as an image
MAX_CHARS = 500_000  # far more text than a quote holds
PDFIUM = threading.Lock()  # pdfium is not thread-safe: two renders at once can crash the process


@dataclass
class Word:
    text: str
    x0: float
    top: float
    x1: float
    bottom: float


@dataclass
class Line:
    id: str
    page: int
    text: str
    bbox: tuple[float, float, float, float]
    words: list[Word] = field(repr=False)


@dataclass
class Page:
    number: int
    width: float
    height: float
    lines: list[Line]

    @property
    def has_text(self) -> bool:
        return bool(self.lines)


@dataclass
class ParsedPdf:
    sha256: str
    pages: list[Page]

    def line(self, line_id: str) -> Line | None:
        page = page_of(line_id)
        if page is None or not 1 <= page <= len(self.pages):
            return None
        return next((line for line in self.pages[page - 1].lines if line.id == line_id), None)


def page_of(line_id: str) -> int | None:
    """'p2L14' -> 2."""
    head, _, _ = line_id.partition("L")
    return int(head[1:]) if head.startswith("p") and head[1:].isdigit() else None


def parse(path: Path) -> ParsedPdf:
    data = path.read_bytes()
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        pages = [parse_page(page, n) for n, page in enumerate(pdf.pages, start=1)]
    return ParsedPdf(hashlib.sha256(data).hexdigest(), pages)


def parse_page(page, number: int) -> Page:
    words = [
        Word(w["text"], w["x0"], w["top"], w["x1"], w["bottom"])
        for w in page.extract_words(x_tolerance=1.5, y_tolerance=LINE_TOLERANCE)
    ]
    return Page(number, float(page.width), float(page.height), group_lines(words, number))


def group_lines(words: list[Word], page: int) -> list[Line]:
    rows: list[list[Word]] = []
    for word in sorted(words, key=lambda w: (w.top, w.x0)):
        if rows and abs(word.top - rows[-1][0].top) <= LINE_TOLERANCE:
            rows[-1].append(word)
        else:
            rows.append([word])
    return [make_line(sorted(row, key=lambda w: w.x0), page, n) for n, row in enumerate(rows, start=1)]


def make_line(words: list[Word], page: int, n: int) -> Line:
    bbox = (min(w.x0 for w in words), min(w.top for w in words), max(w.x1 for w in words), max(w.bottom for w in words))
    return Line(f"p{page}L{n}", page, " ".join(w.text for w in words), bbox, words)


def numbered_text(parsed: ParsedPdf, title: str) -> str:
    """The text a model reads: every line with its id, page by page."""
    parts = [f"Document: {title}"]
    for page in parsed.pages:
        parts.append(f"--- page {page.number} ---")
        if not page.has_text:
            parts.append("(this page has no text layer and cannot be read)")
        parts.extend(f"{line.id}: {line.text}" for line in page.lines)
    return "\n".join(parts)


def check_pages(path: Path) -> None:
    """Refuses a file with too many pages or a page too large to render, before any of its text is read."""
    with PDFIUM:
        pdf = pypdfium2.PdfDocument(str(path))
        try:
            if len(pdf) > MAX_PAGES:
                raise ValueError(f"{len(pdf)} pages; the limit is {MAX_PAGES}")
            if any(max(pdf.get_page_size(index)) > MAX_PAGE_POINTS for index in range(len(pdf))):
                raise ValueError("a page is larger than this app can show")
        finally:
            pdf.close()


def check_text(parsed: "ParsedPdf") -> None:
    if sum(len(line.text) for page in parsed.pages for line in page.lines) > MAX_CHARS:
        raise ValueError("more text than this app reads")


def render_png(path: Path, page: int, scale: float = 2.0) -> bytes:
    with PDFIUM:
        pdf = pypdfium2.PdfDocument(str(path))
        try:
            image = pdf[page - 1].render(scale=scale).to_pil()
        finally:
            pdf.close()
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()
