"""Human decisions, regression cases and replays. Nothing here calls a model except an extract replay."""

import re
from pathlib import Path

from . import budget, store
from .agent_tools import AccountTools, ToolError
from .checks import Check, normalize, status
from .extract import extract
from .money import format_cents, parse_cents
from .review import doc_views, outputs, parsed
from .views import latest_run, newer_document


class ActionError(Exception):
    def __init__(self, code: int, detail: str):
        super().__init__(detail)
        self.code, self.detail = code, detail


def value_row(value_id: int) -> dict:
    value = store.one("SELECT * FROM field_values WHERE id = ?", value_id)
    if value is None:
        raise ActionError(404, "No such value.")
    return value


CLAUSE_BREAK = re.compile(r"[;!?()]|\.(?=\s|$)|,\s|\s(?:but|while|whereas)\s", re.IGNORECASE)


def subject_conflict(complaint: str, value: dict, values: list[dict]) -> str | None:
    """Where the complaint's own words point away from the value its amount matched: anywhere in it, another option
    (even beside the value's own), or documents that do not include the value's (by file name, quote number, or a word
    only some documents have). Broad on purpose: a false alarm costs a confirmation, a miss changes the question."""
    others = options_named(complaint, {v["option_name"] for v in values}) - {value["option_name"]}
    if others:
        return f"the complaint names option {', '.join(sorted(others))}"
    docs = document_words(value["run_id"])
    for documents in documents_named(complaint, docs):
        if value["document_id"] not in documents:
            return f"the complaint names {', '.join(sorted(docs[d][0] for d in documents))}"
    return None


ID_WORD = re.compile(r"[a-z0-9]+")
GENERIC_WORDS = {"pdf", "quote", "proposal", "insurance", "policy", "company", "the", "and", "for"}


def document_words(run_id: int) -> dict[int, tuple[str, set[str], set[str]]]:
    """Each document's file name, the words of its file name and recorded quote number, and those two as phrases."""
    numbers = {doc_id: out.quote_number.value_text or "" for doc_id, out in outputs(run_id).items()}
    docs = store.rows(
        "SELECT d.id, d.filename FROM documents d JOIN runs r ON r.account_id = d.account_id WHERE r.id = ?", run_id
    )
    found = {}
    for d in docs:
        phrases = {normalize(Path(d["filename"]).stem), normalize(numbers.get(d["id"], ""))} - {""}
        found[d["id"]] = (d["filename"], set(ID_WORD.findall(" ".join(phrases))), phrases)
    return found


def documents_named(text: str, docs: dict[int, tuple[str, set[str], set[str]]]) -> list[set[int]]:
    """Each set of documents the text names, all of them counting: a file name with its extension names exactly that
    document, a file name stem or quote number names the documents that have it ("GL-24018-R2" is not
    "GL-24018-R2-reissue"), and a word names the documents whose names contain it, unless every document does. A word
    counts if it has a letter, is longer than two characters or has a digit, and is not generic."""
    said = normalize(text)
    named = [{d} for d, (name, _, _) in docs.items() if whole(normalize(name), said)]
    for phrase in set().union(*(p for _, _, p in docs.values())):
        if whole(phrase, said):
            named.append({d for d, (_, _, p) in docs.items() if phrase in p})
    for word in set(ID_WORD.findall(said)) - GENERIC_WORDS:
        having = {d for d, (_, w, _) in docs.items() if word in w}
        if re.search("[a-z]", word) and (len(word) > 2 or re.search(r"\d", word)) and having and having != set(docs):
            named.append(having)
    return named


def whole(phrase: str, text: str) -> bool:
    """The phrase is in the text, not as part of a longer name ("gl-24018-r2" in "gl-24018-r2-reissue")."""
    return re.search(rf"(?<![\w-]){re.escape(phrase)}(?![\w-])", text) is not None


def options_named(text: str, options: set[str]) -> set[str]:
    """The options the text names: by full name, or by a word of the name that no other option has ("$2M/$4M" in
    "Primary $2M/$4M"). Words without a letter or shorter than three characters do not count."""
    words = tokens(text)

    def named(option: str) -> bool:
        if re.search(rf"(?<!\w){re.escape(normalize(option))}(?!\w)", normalize(text)):
            return True
        others = set().union(*(tokens(o) for o in options - {option}))
        return any(len(w) > 2 and re.search("[a-z]", w) and w in words for w in tokens(option) - others)

    return {option for option in options if named(option)}


def tokens(text: str) -> set[str]:
    return {w.strip(".,;:?!()\"'") for w in normalize(text).split()}


def require_current(value: dict) -> None:
    """Only values of the account's latest done extraction can be decided; an older run's values were replaced."""
    run = store.get("SELECT account_id FROM runs WHERE id = ?", value["run_id"])
    latest = latest_run(run["account_id"], done_only=True)
    if latest is None or latest["id"] != value["run_id"]:
        raise ActionError(
            409,
            f"This value is from extraction run {value['run_id']}; run {latest['id'] if latest else '?'} replaced it. "
            "Decide on the current value.",
        )


UNCLEAR_VERSION = (
    "It is unclear whether this document is the current version. Say why you approve it (a note is required)."
)


def require_note_if_unclear(value: dict, account_id: int, note: str | None) -> None:
    if version_unclear(value, account_id) and not (note or "").strip():
        raise ActionError(422, UNCLEAR_VERSION)


def version_unclear(value: dict, account_id: int) -> bool:
    """Whether today's rules find it unclear which of this value's document and another is current. Values stored
    before a rule changed keep their old status, so approval asks again."""
    view = doc_views(account_id, outputs(value["run_id"])).get(value["document_id"])
    return bool(view and view.identity and view.identity.kind == "ambiguous")


def decide(
    value_id: int,
    action: str,
    value_text: str | None,
    line_id: str | None,
    note: str | None,
    investigation_id: int | None = None,
) -> dict:
    """Approve, reject or correct one value. A correction is checked first and refused if any check finds a
    discrepancy; review-level warnings are allowed and kept with the decision."""
    value = value_row(value_id)
    require_current(value)
    run = store.get("SELECT account_id FROM runs WHERE id = ?", value["run_id"])
    doc = store.get("SELECT sha256 FROM documents WHERE id = ?", value["document_id"])
    checks: list = value["checks"]
    if action == "corrected":
        if not value_text or not line_id:
            raise ActionError(422, "A correction needs a value and the line it is printed on.")
        try:
            found = AccountTools(run["account_id"]).checks_for(
                value["document_id"], value["option_name"], value["field"], value_text, line_id
            )
        except ToolError as exc:
            raise ActionError(422, str(exc)) from None
        if status(found, True) == "discrepancy":
            failed = "; ".join(c.detail for c in found if c.passed is False and c.severity == "discrepancy")
            raise ActionError(422, f"The correction does not hold up: {failed}")
        checks = [c.to_dict() for c in found]
    elif action not in ("approved", "rejected"):
        raise ActionError(400, "action is approved, corrected or rejected")
    elif action == "approved" and value["status"] == "discrepancy" and not (note or "").strip():
        raise ActionError(422, "This value failed a check. Say why you approve it anyway (a note is required).")
    require_note_if_unclear(value, run["account_id"], note)
    line = (
        parsed(store.get("SELECT * FROM documents WHERE id = ?", value["document_id"])).line(line_id)
        if action == "corrected" and line_id
        else None
    )
    decision_id = store.insert(
        "decisions",
        value_id=value_id,
        action=action,
        value_text=value_text if action == "corrected" else value["value_text"],
        value_cents=parse_cents(value_text) if action == "corrected" else value["value_cents"],
        line_id=line_id if action == "corrected" else value["line_id"],
        quote=line.text if line else value["quote"],
        note=note,
        investigation_id=investigation_id,
        document_sha256=doc["sha256"],
        checks=checks,
        created_at=store.now(),
    )
    decision = store.get("SELECT * FROM decisions WHERE id = ?", decision_id)
    case = add_case(value, decision) if action == "corrected" else None
    return {"decision": decision, "case": case}


def add_case(value: dict, decision: dict) -> dict | None:
    """A confirmed extraction error becomes a regression case: the original stays as it was, the expectation and
    the decision are stored apart from it."""
    if value["value_cents"] is not None and value["value_cents"] == decision["value_cents"]:
        return None
    run = store.get("SELECT account_id FROM runs WHERE id = ?", value["run_id"])
    expected = decision["value_cents"]
    title = (
        f"{value['option_name']} {value['field'].replace('_', ' ')}: "
        f"{value['value_text'] or 'missing'} should be {format_cents(expected) if expected is not None else '-'}"
    )
    original = {k: value[k] for k in ("value_text", "value_cents", "line_id", "quote", "status", "checks", "run_id")}
    case_id = store.insert(
        "regression_cases",
        account_id=run["account_id"],
        document_id=value["document_id"],
        option_name=value["option_name"],
        field=value["field"],
        original=original,
        expected_cents=expected,
        expected_line_id=decision["line_id"],
        decision_id=decision["id"],
        investigation_id=decision["investigation_id"],
        title=title,
        created_at=store.now(),
    )
    return store.get("SELECT * FROM regression_cases WHERE id = ?", case_id)


def target_value(inv: dict) -> dict | None:
    """The value an investigation's finding is about: the flagged one, else the latest value at the finding's place."""
    if inv["value_id"]:
        return value_row(inv["value_id"])
    finding = inv["finding"] or {}
    doc_id = (finding.get("checked_on") or [finding.get("document_id")])[0]
    run = latest_run(inv["account_id"], done_only=True)
    if not run or doc_id is None:
        return None
    return store.one(
        "SELECT * FROM field_values WHERE run_id = ? AND document_id = ? AND option_name = ? AND field = ?",
        run["id"],
        doc_id,
        finding.get("option_name"),
        finding.get("field"),
    )


def allowed_documents(value: dict, verdict: str | None) -> set[int]:
    """Where a finding about a value may place it: the value's own document, and for a correction also the newest
    revision of that document."""
    newer = newer_document(value) if verdict == "confirmed_error" else None
    return {value["document_id"]} | ({newer} if newer else set())


def subject_mismatch(value: dict, finding: dict) -> str | None:
    """A finding about a recorded value keeps its subject: the same option and field, in an allowed document."""
    allowed = allowed_documents(value, finding.get("verdict"))
    if (
        finding.get("option_name") == value["option_name"]
        and finding.get("field") == value["field"]
        and finding.get("document_id") in allowed
    ):
        return None
    where = " or ".join(f"document {d}" for d in sorted(allowed))
    return (
        f"The finding must stay on the questioned value: option '{value['option_name']}', field {value['field']}, "
        f"{where}. Another option, field or unrelated document is a different question."
    )


def confirmed_same_value(inv: dict, value: dict) -> None:
    """A 'no error' finding approves a value only if what the agent checked is that value: same document, option,
    field and amount. Otherwise the reviewer decides by hand."""
    finding = inv["finding"] or {}
    checked_doc = (finding.get("checked_on") or [None])[0]
    same = (
        checked_doc == value["document_id"]
        and finding.get("option_name") == value["option_name"]
        and finding.get("field") == value["field"]
        and parse_cents(finding.get("proposed_value_text")) == value["value_cents"]
    )
    if not same:
        raise ActionError(409, "The agent confirmed a different value from the one in the table. Review it by hand.")


def approve_investigation(inv_id: int, note: str | None, confirm_question_value_id: int | None = None) -> dict:
    inv = store.one("SELECT * FROM investigations WHERE id = ?", inv_id)
    if inv is None:
        raise ActionError(404, "No such investigation.")
    if inv["status"] != "done" or inv["review"] != "pending":
        raise ActionError(409, "Only a finished investigation that has not been reviewed can be approved.")
    hashes = {
        str(d["id"]): d["sha256"]
        for d in store.rows("SELECT id, sha256 FROM documents WHERE account_id = ?", inv["account_id"])
    }
    if hashes != inv["document_hashes"]:
        raise ActionError(409, "The account's documents changed since this investigation ran. Run it again.")
    if inv["verdict"] in ("confirmed_error", "no_error") and not inv["proposal_verified"]:
        found = inv["proposal_checks"] or []
        if not found or status([Check(**c) for c in found], True) == "discrepancy":
            raise ActionError(409, "The finding's value failed a check on its evidence. Review the value by hand.")
        if not (note or "").strip():  # stricter than a hand approval: the reviewer states why the warnings do not apply
            raise ActionError(422, "The finding's value has open warnings. Say why you approve it anyway.")
    question_rules(inv, note, confirm_question_value_id)
    result: dict = {"decision": None, "case": None}
    value = target_value(inv) if inv["verdict"] != "insufficient_evidence" else None
    if value is not None:  # decide_on fills in a note of its own, so the reviewer's is checked here
        require_note_if_unclear(value, inv["account_id"], note)
        landing = (inv["finding"].get("checked_on") or [value["document_id"]])[0]
        require_note_if_unclear({**value, "document_id": landing}, inv["account_id"], note)
    if value is not None and inv["verdict"] == "confirmed_error":
        if not inv["finding"].get("checked_on"):
            raise ActionError(409, "The finding's value has no checked evidence line. Review the value by hand.")
        checked_doc, line_id = inv["finding"]["checked_on"]
        if inv["value_id"] and subject_mismatch(value, {**inv["finding"], "document_id": checked_doc}):
            raise ActionError(
                409, "The finding's correction is for another value than the questioned one. Review it by hand."
            )
        result = decide_on(value, inv, line_id, note)
    elif value is not None and inv["verdict"] == "no_error":
        confirmed_same_value(inv, value)
        result = decide(value["id"], "approved", None, None, note, inv_id)
    store.update("investigations", inv_id, review="approved", review_note=note, reviewed_at=store.now())
    return result


def question_rules(inv: dict, note: str | None, confirm_question_value_id: int | None) -> None:
    """A finding on a question nobody fixed needs the reviewer's reason: a complaint no recorded value was bound to,
    one the agent restated as another recorded value, or one whose words name another subject than the value its
    amount matched (for the last two the reviewer also confirms the value by its id)."""
    if inv["verdict"] not in ("confirmed_error", "no_error") or not inv["complaint"]:
        return
    if not inv["value_id"] and not (note or "").strip():
        raise ActionError(
            422,
            "The complaint was not tied to one recorded value before the run, so the agent chose what to check. "
            "Say why this finding answers the complaint.",
        )
    binding, binding_note = rechecked_binding(inv)
    target = target_value(inv) if binding in ("restated", "mismatched") else None
    if target is not None and (not (note or "").strip() or confirm_question_value_id != target["id"]):
        why = (
            "the agent judged another value than the one the complaint's amount matched"
            if binding == "restated"
            else f"{binding_note}, not this value's"
        )
        raise ActionError(
            422,
            f"Value {target['id']} may not be what the complaint asks about ({why}). Say why it is, and confirm it "
            f"(confirm_question_value_id {target['id']}).",
        )


def rechecked_binding(inv: dict) -> tuple[str, str | None]:
    """A complaint stored as bound or none is bound again with today's rules. If that gives another result, the
    investigation is stored as mismatched, so it shows and needs the confirmation (it never changes its value)."""
    from .agent import bind  # the agent imports this module

    if inv["binding"] not in ("bound", "none"):
        return inv["binding"], inv["binding_note"]
    today = bind(inv["account_id"], inv["complaint"])
    if today.kind == inv["binding"] and today.value_id == inv["value_id"]:
        return inv["binding"], inv["binding_note"]
    note = today.note or {
        "bound": f"today the complaint's amount matches value {today.value_id}",
        "none": "today the complaint's amounts match no recorded value",
    }.get(today.kind, f"today the complaint's amounts match {len(today.candidates)} recorded values")
    store.update("investigations", inv["id"], binding="mismatched", binding_note=note)
    return "mismatched", note


def decide_on(value: dict, inv: dict, line_id: str, note: str | None) -> dict:
    """Apply an approved proposal. If the proposal lives in another document (a newer version), the value is
    rejected here and no regression case is saved."""
    finding = inv["finding"]
    doc_id = finding["checked_on"][0]
    if doc_id == value["document_id"]:
        return decide(value["id"], "corrected", finding["proposed_value_text"], line_id, note, inv["id"])
    return decide(
        value["id"], "rejected", None, None, note or f"Superseded: the right value is in document {doc_id}", inv["id"]
    )


@budget.run()
def replay(case_id: int, mode: str, model: str) -> dict:
    case = store.one("SELECT * FROM regression_cases WHERE id = ?", case_id)
    if case is None:
        raise ActionError(404, "No such regression case.")
    passed, detail, cost = replay_checks(case) if mode == "checks" else replay_extract(case, model)
    replay_id = store.insert(
        "replays", case_id=case_id, mode=mode, passed=int(passed), detail=detail, cost_usd=cost, at=store.now()
    )
    return store.get("SELECT * FROM replays WHERE id = ?", replay_id)


def replay_checks(case: dict) -> tuple[bool, str, float]:
    """Run today's checks on the original wrong value. Passing means the checks still catch it."""
    original = case["original"]
    if original["value_text"] is None:
        return original["status"] == "missing", "The original value was missing; a missing value is always flagged.", 0
    try:
        found = AccountTools(case["account_id"]).checks_for(
            case["document_id"],
            case["option_name"],
            case["field"],
            original["value_text"],
            original["line_id"] or "",
            original["quote"],  # the evidence as it was given, not today's line text
        )
    except ToolError as exc:
        return False, f"Could not run the checks: {exc}", 0
    result = status(found, True)
    if result == "verified":
        return False, f"Today's checks accept the original wrong value {original['value_text']}.", 0
    failed = "; ".join(c.detail for c in found if c.passed is False)
    return True, f"Today's checks flag it ({result}): {failed}", 0


def replay_extract(case: dict, model: str) -> tuple[bool, str, float]:
    """Extract the document again with today's prompt and model and compare with the approved expectation."""
    doc = store.get("SELECT * FROM documents WHERE id = ?", case["document_id"])
    result = extract(parsed(doc), doc["filename"], model)
    if result.output is None:
        return False, f"Extraction failed: {result.error}", result.cost_usd
    option = next((o for o in result.output.options if o.option_name == case["option_name"]), None)
    if option is None:
        return False, f"The new extraction has no option '{case['option_name']}'.", result.cost_usd
    cited = getattr(option, case["field"])
    got = parse_cents(cited.value_text)
    expected = case["expected_cents"]
    shown = format_cents(got) if got is not None else "nothing"
    if got is not None:
        try:
            checks = AccountTools(case["account_id"]).checks_for(
                case["document_id"],
                case["option_name"],
                case["field"],
                cited.value_text or "",
                cited.line_id or "",
                cited.quote,
            )
        except ToolError as exc:
            return False, f"The new extraction reads {shown} but its evidence cannot be checked: {exc}", result.cost_usd
        if status(checks, True) == "discrepancy":
            failed = "; ".join(c.detail for c in checks if c.passed is False and c.severity == "discrepancy")
            return False, f"The new extraction reads {shown} but its evidence fails: {failed}", result.cost_usd
    if got == expected:
        return True, f"The new extraction reads {shown}, as approved.", result.cost_usd
    want = format_cents(expected) if expected is not None else "no value"
    return False, f"The new extraction reads {shown}; the approved value is {want}.", result.cost_usd
