"""The investigation agent: a bounded tool-calling loop.

The model chooses which tools to call and when to stop. The harness enforces the limits (turns, tool calls, time,
a worst-case cost check before every model call), runs only the pinned read-only tools, records a trace, and checks any
proposed value with the same deterministic checks before a human can approve it.
"""

import json
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

from pydantic import BaseModel, ValidationError

from . import budget, llm, store, views
from .actions import CLAUSE_BREAK, allowed_documents, options_named, subject_conflict, subject_mismatch
from .agent_tools import AccountTools, ToolError
from .checks import FIELD_NAMES, FIELD_WORDS, expand, normalize, status
from .money import amounts, format_cents, parse_cents
from .pdf import page_of

PROMPT = Path(__file__).resolve().parents[1] / "prompts/investigate_v3.md"
TOOL_NAMES = ("list_documents", "search_documents", "read_page", "get_extraction", "check_value", "submit_finding")
COST_CAPS = {"claude-haiku-5-5": 0.10, "claude-sonnet-5-5": 0.60, "claude-opus-5-5": 1.20}


@dataclass(frozen=True)
class Limits:
    max_turns: int = 8
    max_tool_calls: int = 12
    deadline_s: float = 180.0


class EvidenceIn(BaseModel):
    document_id: int
    line_id: str
    quote: str


class FindingIn(BaseModel):
    verdict: str
    explanation: str
    document_id: int | None
    option_name: str | None
    field: str | None
    proposed_value_text: str | None
    evidence: list[EvidenceIn]
    questioned_value_text: str | None = None


class Stop(Exception):
    """The harness ended the run before a finding. The message is shown as the stop reason."""


@dataclass
class Binding:
    """Which recorded value an investigation is about, fixed before the agent starts."""

    kind: str  # flagged, bound, mismatched, chosen, ambiguous or none; a finding can turn (mis)matched into restated
    candidates: list[dict] = field(default_factory=list)  # the API's BindingCandidate shape
    note: str | None = None  # for mismatched: what the complaint names instead

    @property
    def value_id(self) -> int | None:
        return self.candidates[0]["value_id"] if self.kind in ("flagged", "bound", "mismatched", "chosen") else None


def binding_for(account_id: int, value_id: int | None, complaint: str | None) -> Binding:
    if value_id:
        value = store.get("SELECT * FROM field_values WHERE id = ?", value_id)
        old = views.superseded_documents(account_id, value["run_id"])
        return Binding("chosen" if complaint else "flagged", [candidate(value, old)])
    return bind(account_id, complaint or "")


def bind(account_id: int, complaint: str) -> Binding:
    """The recorded values of the current extraction that the complaint's amounts can mean. A field word in the
    amount's clause (else anywhere in the complaint) must name the value's field, and an option the complaint names
    must be the value's option. Values whose own clause names their field beat the rest, and values on a current quote
    version beat those on a superseded one."""
    run = views.latest_run(account_id, done_only=True)
    if run is None:
        return Binding("none")
    values = store.rows(
        "SELECT * FROM field_values WHERE run_id = ? AND value_cents IS NOT NULL ORDER BY id", run["id"]
    )
    matched = amount_matches(complaint, values)
    options = options_named(complaint, {v["option_name"] for v in values})
    old = views.superseded_documents(account_id, run["id"])
    kept = current([v for v in matched if not options or v["option_name"] in options], old)
    if not kept and len(only := current(matched, old)) == 1:  # the one amount match is in an option not named
        note = f"the complaint names option {', '.join(sorted(options))}, not this value's"
        return Binding("mismatched", [candidate(only[0], old)], note)
    found = [candidate(v, old) for v in kept]
    if len(found) != 1:
        return Binding("none" if not found else "ambiguous", found)
    conflict = subject_conflict(complaint, kept[0], values)
    return Binding("mismatched" if conflict else "bound", found, conflict)


def current(values: list[dict], superseded: set[int]) -> list[dict]:
    """The values on current documents, or all of them when every one is on a superseded version."""
    return [v for v in values if v["document_id"] not in superseded] or values


def amount_matches(complaint: str, values: list[dict]) -> list[dict]:
    """Values whose amount the complaint names, with a field word allowing it; if a clause names the field of some of
    them next to their amount, only those."""
    anywhere = fields_named(complaint)
    own_clause: dict[int, bool] = {}  # value id: whether a clause with its amount names its field
    for clause in CLAUSE_BREAK.split(complaint):
        here, named = fields_named(clause), set(amounts(clause))
        for value in values:
            if value["value_cents"] in named and value["field"] in (here or anywhere or {value["field"]}):
                own_clause[value["id"]] = own_clause.get(value["id"], False) or bool(here)
    top = any(own_clause.values())
    return [v for v in values if own_clause.get(v["id"]) is top]


def fields_named(text: str) -> set[str]:
    words = expand(normalize(text))
    return {f for f, names in FIELD_WORDS.items() if any(re.search(rf"\b{n}", words) for n in names)}


def candidate(value: dict, superseded: set[int]) -> dict:
    doc = store.get("SELECT filename FROM documents WHERE id = ?", value["document_id"])
    return {
        "value_id": value["id"],
        "document_id": value["document_id"],
        "filename": doc["filename"],
        "option_name": value["option_name"],
        "field": value["field"],
        "value_text": value["value_text"],
        "value_cents": value["value_cents"],
        "page": page_of(value["line_id"]) if value["line_id"] else None,
        "superseded": value["document_id"] in superseded,
    }


def describe(value: dict) -> str:
    """One recorded value in words, for the agent's question."""
    return (
        f"the {FIELD_NAMES[value['field']]} recorded for option '{value['option_name']}' in "
        f"document {value['document_id']} ({value['filename']}): {value['value_text'] or 'no value'}"
        f"{', cited from line ' + value['line_id'] if value.get('line_id') else ''}"
    )


def question(inv: dict) -> str:
    complaint = f'A broker wrote about this account\'s quotes: "{inv["complaint"]}"\n' if inv["complaint"] else ""
    if not inv["value_id"]:
        return complaint + "Find out what is going on."
    value = store.get(
        "SELECT v.*, d.filename FROM field_values v JOIN documents d ON d.id = v.document_id WHERE v.id = ?",
        inv["value_id"],
    )
    failed = [c["detail"] for c in value["checks"] if c["passed"] is False]
    status_line = f"Status: {value['status']}. Failed checks: {'; '.join(failed) or 'none'}."
    if not complaint:
        return f"A reviewer flagged {describe(value)}. {status_line}\nIs this value right?"
    if inv["binding"] == "chosen":
        return (
            f"{complaint}The reviewer says it is about {describe(value)}. {status_line}\nInvestigate whether this "
            f"value is right. It is the questioned value: questioned_value_text is {value['value_text'] or 'no value'}."
        )
    text = value["value_text"] or "no value"
    likely = (
        f"But {inv['binding_note']}, so the complaint may be about another value. Judge this one "
        f"(questioned_value_text {text}) only if the documents show the complaint means it."
        if inv["binding"] == "mismatched"
        else f"This is probably the questioned value (questioned_value_text {text})."
    )
    return (
        f"{complaint}Of the recorded values, its amounts match only {describe(value)}. {status_line}\n{likely} If the "
        "complaint is about another recorded value of this account instead (for example another option or field), "
        "judge that one: give its recorded amount as questioned_value_text and its document, option and field in the "
        "finding, and say in the explanation why the complaint is about it. A reviewer must confirm that change. An "
        "amount that is not recorded cannot be the questioned value."
    )


class Investigation:
    def __init__(self, inv_id: int, limits: Limits = Limits()):
        row = store.get("SELECT * FROM investigations WHERE id = ?", inv_id)
        assert row is not None
        self.inv, self.limits = row, limits
        self.tools = AccountTools(row["account_id"])
        self.system = PROMPT.read_text()
        self.trace: list[dict] = []
        self.cost = 0.0
        self.turns = self.tool_calls = 0
        self.started = time.monotonic()
        self.checked_on: tuple[int, str] | None = None
        self.repaired = False

    @budget.run()
    def run(self) -> None:
        if self.inv["binding"] == "ambiguous":
            return self.unresolved()
        messages = [{"role": "user", "content": [{"type": "text", "text": question(self.inv)}]}]
        try:
            for _ in range(self.limits.max_turns):
                reply = self.model_turn(messages)
                results, finding = self.run_tools(reply.content)
                if finding is not None:
                    problem = finding_problem(finding["input"]) or self.verdict_problem(finding["input"])
                    if problem is None:
                        return self.finish(finding["input"])
                    results += self.repair_results(reply.content, finding, results, problem)
                messages += [
                    {"role": "assistant", "content": reply.content},
                    {
                        "role": "user",
                        "content": results
                        or [
                            {"type": "text", "text": "Use the tools to check the documents, then call submit_finding."}
                        ],
                    },
                ]
            raise Stop(f"reached the limit of {self.limits.max_turns} model turns without a finding")
        except Stop as exc:
            self.save(status="stopped", stop_reason=str(exc))
        except llm.ModelError as exc:
            self.cost += exc.cost_usd  # a charged call that ended badly (e.g. truncated) still counts
            self.save(status="failed", error=str(exc))

    def unresolved(self) -> None:
        """A complaint that matches several recorded values is not investigated: no value is picked for it."""
        listed = "; ".join(describe(c) for c in self.inv["binding_candidates"])
        explanation = (
            f"The complaint names several recorded values ({listed}). Which one it questions cannot be established, "
            "so none was investigated. A reviewer must choose the value."
        )
        self.save(
            status="done",
            verdict="insufficient_evidence",
            explanation=explanation,
            finding={"verdict": "insufficient_evidence", "explanation": explanation, "evidence": []},
            proposal_checks=[],
        )

    def guard(self, messages: list[dict]) -> None:
        if store.get("SELECT status FROM investigations WHERE id = ?", self.inv["id"])["status"] == "cancelling":
            raise Stop("cancelled by the reviewer")
        if self.remaining() <= 0:
            raise Stop(f"reached the {self.limits.deadline_s:.0f} s time limit")
        worst = llm.bound_usd(self.inv["model"], self.system, messages, llm.tools(*TOOL_NAMES))
        cap = COST_CAPS[self.inv["model"]]
        if self.cost + worst > cap:
            raise Stop(
                f"the next model call could pass the ${cap:.2f} cost limit (spent ${self.cost:.4f}, next call "
                f"up to ${worst:.4f})"
            )

    def model_turn(self, messages: list[dict]) -> llm.Reply:
        self.guard(messages)
        reply = llm.call(self.inv["model"], self.system, messages, llm.tools(*TOOL_NAMES), timeout=self.remaining())
        self.turns += 1
        self.cost += reply.cost_usd
        text = " ".join(b["text"] for b in reply.content if b["type"] == "text").strip()
        self.step(
            kind="model",
            model=self.inv["model"],
            text=text[:600],
            tokens_in=reply.input_tokens,
            tokens_out=reply.output_tokens,
            cost_usd=round(reply.cost_usd, 6),
            ms=reply.ms,
        )
        if self.remaining() <= 0:
            raise Stop(f"reached the {self.limits.deadline_s:.0f} s time limit")
        return reply

    def remaining(self) -> float:
        return self.limits.deadline_s - (time.monotonic() - self.started)

    def questioned_cents(self, raw: dict) -> tuple[int | None, str | None]:
        """The value under question and, if it cannot be fixed, why. A flagged or chosen value cannot be restated. A
        bound value can be restated only as another recorded value (see restated_value). Without a value, the agent's
        restatement must be an amount the complaint itself names (if it names any)."""
        stated = parse_cents(raw.get("questioned_value_text"))
        if self.inv["value_id"]:
            bound = store.get("SELECT value_cents FROM field_values WHERE id = ?", self.inv["value_id"])["value_cents"]
            if None in (bound, stated) or stated == bound:
                return bound, None
            if self.inv["binding"] not in ("bound", "mismatched"):
                return None, f"questioned_value_text must be the value under question, {format_cents(bound)}."
            if self.restated_value(raw) is None:
                return None, (
                    f"questioned_value_text must be a recorded value of this account: the likely one, "
                    f"{format_cents(bound)}, or another recorded value at the finding's document, option and field "
                    "(see get_extraction)."
                )
            return stated, None
        named = set(amounts(self.inv["complaint"] or ""))
        if named and stated not in named:
            listed = ", ".join(format_cents(c) for c in sorted(named))
            return None, f"questioned_value_text must be the amount the question is about, as written in it ({listed})."
        return stated, None

    def restated_value(self, raw: dict) -> dict | None:
        """For a bound complaint, the other recorded value the finding says it is about: the one value of the same
        extraction with the questioned amount whose complete subject (option, field, document) the finding names."""
        bound = store.get("SELECT run_id, value_cents FROM field_values WHERE id = ?", self.inv["value_id"])
        stated = parse_cents(raw.get("questioned_value_text"))
        if self.inv["binding"] not in ("bound", "mismatched") or stated is None or stated == bound["value_cents"]:
            return None
        rows = store.rows(
            "SELECT * FROM field_values WHERE run_id = ? AND value_cents = ? AND option_name = ? AND field = ? "
            "ORDER BY id",
            bound["run_id"],
            stated,
            raw.get("option_name"),
            raw.get("field"),
        )
        found = [r for r in rows if subject_mismatch(r, raw) is None]
        return found[0] if len(found) == 1 else None

    def subject(self, raw: dict) -> dict | None:
        """The recorded value a finding is about: the restated one, else the flagged, chosen or bound one."""
        if not self.inv["value_id"]:
            return None
        return self.restated_value(raw) or store.get("SELECT * FROM field_values WHERE id = ?", self.inv["value_id"])

    def verdict_problem(self, raw: dict) -> str | None:
        """A verdict must agree with its value: 'no error' keeps the questioned value, 'confirmed error' changes it."""
        if raw["verdict"] == "insufficient_evidence":
            return None
        questioned, problem = self.questioned_cents(raw)
        proposed = parse_cents(raw.get("proposed_value_text"))
        if problem:
            return problem
        subject = self.subject(raw)
        if subject is not None and (mismatch := subject_mismatch(subject, raw)):
            return mismatch
        if questioned is None or proposed is None:
            return None
        if raw["verdict"] == "no_error" and proposed != questioned:
            return (
                f"no_error means the questioned value ({format_cents(questioned)}) is right, but the proposed value "
                f"is {format_cents(proposed)}. If the questioned value is wrong, use confirmed_error."
            )
        if raw["verdict"] == "confirmed_error" and proposed == questioned:
            return f"confirmed_error must propose a value other than the questioned {format_cents(questioned)}."
        return None

    def repair_results(self, content: list[dict], finding: dict, done: list[dict], problem: str) -> list[dict]:
        """One repair turn for a finding that does not match its schema or contradicts itself; a second bad finding
        stops the run. Every tool call in the turn gets a result, as the API requires."""
        if self.repaired:
            raise Stop(f"the finding was not accepted twice ({problem[:200]})")
        self.repaired = True
        self.step(
            kind="tool",
            tool="submit_finding",
            input=finding["input"],
            is_error=True,
            output_summary=f"rejected: {problem[:160]}",
            ms=0,
        )
        answered = {r["tool_use_id"] for r in done}
        return [
            {
                "type": "tool_result",
                "tool_use_id": b["id"],
                "is_error": True,
                "content": f"The finding was not accepted: {problem[:800]} Call submit_finding again."
                if b is finding
                else "Not run: a finding was submitted in the same turn.",
            }
            for b in content
            if b["type"] == "tool_use" and b["id"] not in answered
        ]

    def run_tools(self, content: list[dict]) -> tuple[list[dict], dict | None]:
        results: list[dict] = []
        for block in (b for b in content if b["type"] == "tool_use"):
            if block["name"] == "submit_finding":
                if self.remaining() <= 0:
                    raise Stop(f"reached the {self.limits.deadline_s:.0f} s time limit before the finding was taken")
                return results, block
            if self.remaining() <= 0:
                raise Stop(f"reached the {self.limits.deadline_s:.0f} s time limit before every tool ran")
            if self.tool_calls >= self.limits.max_tool_calls:
                raise Stop(f"reached the limit of {self.limits.max_tool_calls} tool calls without a finding")
            self.tool_calls += 1
            results.append(self.run_tool(block))
        return results, None

    def run_tool(self, block: dict) -> dict:
        started = time.monotonic()
        try:
            output, is_error = self.tools.run(block["name"], block["input"]), False
        except ToolError as exc:
            output, is_error = str(exc), True
        self.step(
            kind="tool",
            tool=block["name"],
            input=block["input"],
            output_summary=summarize(output),
            is_error=is_error,
            ms=int((time.monotonic() - started) * 1000),
        )
        return {"type": "tool_result", "tool_use_id": block["id"], "content": output, "is_error": is_error}

    def finish(self, raw: dict) -> None:
        try:
            finding = FindingIn.model_validate(raw)
        except ValidationError as exc:
            return self.save(
                status="failed", error=f"the finding did not match its schema ({exc.error_count()} problems)"
            )
        self.step(kind="tool", tool="submit_finding", input=raw, output_summary=f"verdict: {finding.verdict}", ms=0)
        subject = self.subject(raw)
        checks = self.proposal_checks(finding, allowed_documents(subject, finding.verdict) if subject else None)
        restated = self.restated_value(raw) if self.inv["value_id"] else None
        self.save(
            **({"binding": "restated", "value_id": restated["id"]} if restated else {}),
            status="done",
            verdict=finding.verdict,
            explanation=finding.explanation,
            finding={**finding.model_dump(), "checked_on": self.checked_on},
            proposal_checks=[c.to_dict() for c in checks],
            proposal_verified=int(bool(checks) and status(checks, True) == "verified"),
        )

    def proposal_checks(self, finding: FindingIn, allowed: set[int] | None = None) -> list:
        """The proposed value, checked on each evidence line in turn; the first line where every check passes wins.
        The finding's document is tried first, then any other document the evidence points to (only the `allowed`
        ones for a finding about a recorded value)."""
        if finding.verdict == "insufficient_evidence" or None in (
            finding.option_name,
            finding.field,
            finding.proposed_value_text,
        ):
            return []
        assert finding.option_name and finding.field and finding.proposed_value_text
        usable = [e for e in finding.evidence if allowed is None or e.document_id in allowed]
        ordered = sorted(usable, key=lambda e: e.document_id != finding.document_id)
        best: list = []
        best_on: tuple[int, str] | None = None
        for evidence in ordered:
            try:
                checks = self.tools.checks_for(
                    evidence.document_id,
                    finding.option_name,
                    finding.field,
                    finding.proposed_value_text,
                    evidence.line_id,
                    evidence.quote,  # the quote as the agent gave it
                )
            except ToolError:
                continue
            if status(checks, True) == "verified":
                self.checked_on = evidence.document_id, evidence.line_id
                return checks
            if not best_on or (status(best, True) == "discrepancy" and status(checks, True) != "discrepancy"):
                best, best_on = checks, (evidence.document_id, evidence.line_id)  # the first line without a failure
        self.checked_on = best_on
        return best

    def step(self, **fields) -> None:
        self.trace.append({"n": len(self.trace) + 1, **fields})
        self.save()

    def save(self, **fields) -> None:
        store.update(
            "investigations",
            self.inv["id"],
            trace=self.trace,
            cost_usd=round(self.cost, 6),
            turns=self.turns,
            tool_calls=self.tool_calls,
            latency_ms=int((time.monotonic() - self.started) * 1000),
            **fields,
        )


def finding_problem(raw: dict) -> str | None:
    try:
        FindingIn.model_validate(raw)
    except ValidationError as exc:
        return f"{exc.error_count()} problems: {exc}"
    return None


def summarize(output: str) -> str:
    """One line for the trace: how many items came back, or the start of the text."""
    try:
        value = json.loads(output)
    except json.JSONDecodeError:
        return output[:160]
    if isinstance(value, list):
        return f"{len(value)} item{'s' if len(value) != 1 else ''}"
    if isinstance(value, dict) and "lines" in value:
        return f"page {value['page']}: {len(value['lines'])} lines"
    if isinstance(value, dict) and "status" in value:
        return f"status {value['status']}"
    return output[:160]


def start(
    account_id: int,
    model: str,
    value_id: int | None,
    complaint: str | None,
    simulated: bool,
    binding: Binding | None = None,
) -> int:
    """Stores a running investigation. Its binding is worked out here unless the caller already did."""
    binding = binding or binding_for(account_id, value_id, complaint)
    hashes = {
        d["id"]: d["sha256"] for d in store.rows("SELECT id, sha256 FROM documents WHERE account_id = ?", account_id)
    }
    return store.insert(
        "investigations",
        account_id=account_id,
        value_id=binding.value_id,
        complaint=complaint,
        simulated=int(simulated),
        model=model,
        status="running",
        binding=binding.kind,
        binding_candidates=binding.candidates,
        binding_note=binding.note,
        document_hashes={str(k): v for k, v in hashes.items()},
        created_at=store.now(),
    )
