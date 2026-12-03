"""The investigation agent's tools. All read-only and scoped to one account; submit_finding is handled by the loop."""

import json
from collections.abc import Callable

from . import store
from .checks import FIELDS, DocView, normalize, run_checks, status
from .money import amounts, parse_cents
from .review import checked, doc_views, documents, option_cents, outputs, parsed

MAX_HITS = 20


class ToolError(Exception):
    """A bad tool call. The message goes back to the model as an error result."""


class AccountTools:
    def __init__(self, account_id: int):
        self.account_id = account_id
        self.docs = {d["id"]: d for d in documents(account_id)}
        run = store.one(
            "SELECT id FROM runs WHERE account_id = ? AND status = 'done' ORDER BY id DESC LIMIT 1", account_id
        )
        self.run_id = run["id"] if run else None
        self.outs = outputs(self.run_id) if self.run_id else {}
        self.views: dict[int, DocView] = doc_views(account_id, self.outs)

    def run(self, name: str, args: dict) -> str:
        handlers: dict[str, Callable[..., object]] = {
            "list_documents": self.list_documents,
            "search_documents": self.search_documents,
            "read_page": self.read_page,
            "get_extraction": self.get_extraction,
            "check_value": self.check_value,
        }
        handler = handlers.get(name)
        if handler is None:
            raise ToolError(f"unknown tool {name}")
        try:
            return json.dumps(handler(**args))
        except (TypeError, AttributeError, ValueError) as exc:  # arguments that do not fit the tool
            raise ToolError(f"bad arguments for {name}: {exc}") from None

    def document(self, document_id: int) -> dict:
        if document_id not in self.docs:
            raise ToolError(f"document {document_id} is not in this account")
        return self.docs[document_id]

    def list_documents(self) -> list[dict]:
        listed = []
        for doc_id, doc in self.docs.items():
            out, view = self.outs.get(doc_id), self.views.get(doc_id)
            listed.append(
                {
                    "document_id": doc_id,
                    "filename": doc["filename"],
                    "pages": doc["page_count"],
                    "problem": doc["problem"],
                    "carrier": out.carrier.value_text if out else None,
                    "quote_number": out.quote_number.value_text if out else None,
                    "version_date": out.version_date.value_text if out else None,
                    "newer_version": view.newer_version if view else None,
                    "options": [o.option_name for o in out.options] if out else [],
                }
            )
        return listed

    def search_documents(self, query: str, document_id: int | None) -> list[dict]:
        wanted, cents = normalize(query), parse_cents(query)
        ids = [self.document(document_id)["id"]] if document_id is not None else list(self.docs)
        hits = []
        for doc_id in ids:
            if not self.docs[doc_id]["text_ok"]:
                continue
            for page in parsed(self.docs[doc_id]).pages:
                for line in page.lines:
                    if wanted in normalize(line.text) or (cents is not None and cents in amounts(line.text)):
                        hits.append({"document_id": doc_id, "line_id": line.id, "text": line.text})
        return hits[:MAX_HITS] + (
            [{"note": f"{len(hits) - MAX_HITS} more lines not shown"}] if len(hits) > MAX_HITS else []
        )

    def read_page(self, document_id: int, page: int) -> dict:
        document = self.document(document_id)
        if not document["text_ok"]:
            raise ToolError(f"document {document_id} cannot be read: {document['problem']}")
        pdf = parsed(document)
        if not 1 <= page <= len(pdf.pages):
            raise ToolError(f"document {document_id} has pages 1 to {len(pdf.pages)}")
        lines = pdf.pages[page - 1].lines
        if not lines:
            return {"page": page, "note": "this page has no text layer and cannot be read"}
        return {"page": page, "lines": [f"{line.id}: {line.text}" for line in lines]}

    def get_extraction(self, document_id: int, option_name: str | None) -> list[dict]:
        self.document(document_id)
        if self.run_id is None:
            return [{"note": "no extraction run yet"}]
        found = store.rows(
            "SELECT option_name, field, value_text, line_id, quote, status, checks_json "
            "FROM field_values WHERE run_id = ? AND document_id = ? ORDER BY id",
            self.run_id,
            document_id,
        )
        return [
            {
                **row,
                "checks": [
                    f"{c['name']}: {'pass' if c['passed'] else 'n/a' if c['passed'] is None else 'FAIL'}"
                    f" - {c['detail']}"
                    for c in row["checks"]
                ],
            }
            for row in found
            if option_name is None or row["option_name"] == option_name
        ]

    def check_value(self, document_id: int, option_name: str, field: str, value_text: str, line_id: str) -> dict:
        checks = self.checks_for(document_id, option_name, field, value_text, line_id)
        return {
            "status": status(checks, True),
            "checks": [
                f"{c.name}: {'pass' if c.passed else 'n/a' if c.passed is None else 'FAIL'} - {c.detail}"
                for c in checks
            ],
        }

    def checks_for(
        self,
        document_id: int,
        option_name: str,
        field: str,
        value_text: str,
        line_id: str,
        quote: str | None = None,
        read: bool = False,
    ) -> list:
        """Every check on a candidate value. A supplied quote is checked as given; without one, the cited line's own
        text stands in (the agent cites lines by id). The second reader is asked only when `read` is set: the agent's
        tools and the approval paths stay deterministic, free and inside the agent's own limits."""
        self.document(document_id)
        if field not in FIELDS:
            raise ToolError(f"field must be one of {', '.join(FIELDS)}")
        view = self.views.get(document_id)
        if view is None:
            raise ToolError(f"document {document_id} has no extraction, so options are unknown")
        if option_name not in view.option_names:
            raise ToolError(f"options in document {document_id}: {', '.join(view.option_names)}")
        option = next(o for o in self.outs[document_id].options if o.option_name == option_name)
        values = {**option_cents(option, view.parsed), field: parse_cents(value_text)}
        line = view.parsed.line(line_id)
        given = (line.text if line else None) if quote is None else quote
        if read:
            return checked(view, option_name, field, value_text, line_id, given, values)
        return run_checks(view, option_name, field, value_text, line_id, given, values)
