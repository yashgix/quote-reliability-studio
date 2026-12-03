"""One model call per document: read the numbered lines, return cited values through the record_quote tool."""

import hashlib
from dataclasses import dataclass
from pathlib import Path

from pydantic import BaseModel, ValidationError

from . import llm
from .pdf import ParsedPdf, numbered_text

PROMPTS = Path(__file__).resolve().parents[1] / "prompts"
PROMPT_VERSION = "extract_v1"


class Cited(BaseModel):
    value_text: str | None
    line_id: str | None
    quote: str | None
    label: str | None
    note: str | None


class OptionOut(BaseModel):
    option_name: str
    premium: Cited
    taxes_fees: Cited
    fee_lines: list[Cited]
    total: Cited
    each_occurrence: Cited
    general_aggregate: Cited
    deductible: Cited


class QuoteOut(BaseModel):
    carrier: Cited
    quote_number: Cited
    version_date: Cited
    options: list[OptionOut]
    notes: list[str]


@dataclass
class Extraction:
    output: QuoteOut | None
    error: str | None
    cost_usd: float
    ms: int
    attempts: int
    replies: list[dict]  # raw model content per attempt, kept for the record


def prompt(version: str = PROMPT_VERSION) -> str:
    return (PROMPTS / f"{version}.md").read_text()


def prompt_hash(version: str = PROMPT_VERSION) -> str:
    return hashlib.sha256(prompt(version).encode()).hexdigest()[:12]


def tool_input(content: list[dict]) -> tuple[str | None, dict | None]:
    """(tool_use id, input) of the record_quote call in a reply, if any."""
    for block in content:
        if block["type"] == "tool_use" and block["name"] == "record_quote":
            return block["id"], block["input"]
    return None, None


def extract(parsed: ParsedPdf, title: str, model: str, version: str = PROMPT_VERSION) -> Extraction:
    """At most two calls: the first answer, and one repair turn if it was missing or did not match the schema."""
    messages = [{"role": "user", "content": [{"type": "text", "text": numbered_text(parsed, title)}]}]
    cost, ms, replies = 0.0, 0, list[dict]()
    error = "the model did not answer"
    for attempt in (1, 2):
        try:
            reply = llm.call(model, prompt(version), messages, llm.tools("record_quote"))
        except llm.ModelError as exc:
            return Extraction(None, str(exc), cost + exc.cost_usd, ms, attempt, replies)
        cost, ms = cost + reply.cost_usd, ms + reply.ms
        replies.append({"stop": reply.stop, "content": reply.content})
        call_id, raw = tool_input(reply.content)
        if raw is None:
            error = "the model answered without calling record_quote"
            messages += [
                {"role": "assistant", "content": reply.content},
                {"role": "user", "content": [{"type": "text", "text": "Call record_quote now."}]},
            ]
            continue
        try:
            return Extraction(QuoteOut.model_validate(raw), None, cost, ms, attempt, replies)
        except ValidationError as exc:
            error = f"the answer did not match the schema: {exc.error_count()} problems"
            messages += [
                {"role": "assistant", "content": reply.content},
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": call_id,
                            "is_error": True,
                            "content": f"Schema errors: {exc}. Call record_quote again.",
                        }
                    ],
                },
            ]
    return Extraction(None, error, cost, ms, 2, replies)
