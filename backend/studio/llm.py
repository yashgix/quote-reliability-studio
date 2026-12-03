"""Model calls to the Anthropic Messages API with your own key, inside the spending caps of budget.py.

The key is read for each call, sent only to API_URL, and never logged, stored or returned.
"""

import json
import re
import threading
import time
from collections.abc import Callable
from concurrent.futures import Future
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from . import budget
from .settings import setting

API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2026-10-21"
KEY_NAME = "ANTHROPIC_API_KEY"
KEY_SHAPE = re.compile(r"[A-Za-z0-9_-]{8,512}")
NO_KEY = f"No API key is set. Everything stored can be explored. To run a model, add {KEY_NAME} to the .env file."
BAD_KEY = f"{KEY_NAME} has unexpected characters. Copy the key again into the .env file."
TOOLS: list[dict] = json.loads((Path(__file__).with_name("tool_schemas.json")).read_text())
CALL_TIMEOUT = 300.0

# USD per million tokens (input, output), from the Anthropic pricing page, checked 3 Dec 2026.
PRICES = {
    "claude-haiku-5-5": (0.10, 0.50),
    "claude-sonnet-5-5": (2.00, 10.00),
    "claude-opus-5-5": (4.00, 20.00),
}
LONG_PROMPT = {"claude-haiku-5-5": (100_000, 0.50, 2.50)}  # dearer above this many input tokens
CACHE_RATE = 1.25  # the dearest price of a cached input token; reservations assume it for every input token
LABELS = {
    "claude-haiku-5-5": "Claude Haiku 5.5",
    "claude-sonnet-5-5": "Claude Sonnet 5.5",
    "claude-opus-5-5": "Claude Opus 5.5",
}
MAX_OUTPUT_TOKENS = 8000
EFFORT = "medium"
OVERHEAD_TOKENS = 8192  # allowance for what the API adds around a request, such as tool instructions
BLOCKS: dict[str, dict[str, type]] = {  # the reply blocks the app accepts, cut to these fields
    "text": {"text": str},
    "tool_use": {"id": str, "name": str, "input": dict},
    "thinking": {"thinking": str, "signature": str},
    "redacted_thinking": {"data": str},
}
STOPS = {"end_turn": "ok", "tool_use": "tool_use"}
BAD_STOPS = {"max_tokens": "truncated", "model_context_window_exceeded": "truncated", "refusal": "refused"}
ERROR_TYPE = re.compile(r"[a-z_]{1,64}")
TOO_LATE = "The time limit ran out before the call could be made. Nothing was sent."
UNREADABLE = "The reply could not be read, so its worst-case cost stays counted."
LEAKED = "The reply contained the API key, so it was thrown away."


class ModelError(Exception):
    """The call was refused or failed. The message is safe to show. `cost_usd` is what a call that ran but ended badly
    (such as a truncated reply) was charged, so callers can count it."""

    def __init__(self, message: str, cost_usd: float = 0.0):
        super().__init__(message)
        self.cost_usd = cost_usd


@dataclass
class Reply:
    stop: str
    content: list[dict]
    input_tokens: int
    output_tokens: int
    cost_usd: float
    ms: int


_one_call = threading.Lock()


def tools(*names: str) -> list[dict]:
    """The pinned definitions, by name, in a fixed order."""
    chosen = [tool for tool in TOOLS if tool["name"] in names]
    if len(chosen) != len(names):
        raise ValueError(f"unknown tool in {names}")
    return chosen


def api_key() -> str:
    key = setting(KEY_NAME)
    if key is None:
        raise ModelError(NO_KEY)
    if not KEY_SHAPE.fullmatch(key):
        raise ModelError(BAD_KEY)
    return key


def problem() -> str | None:
    """Why no model call can be made right now, or None."""
    try:
        api_key()
        budget.cap_usd(budget.RUN_CAP)
        budget.cap_usd(budget.TOTAL_CAP)
    except (ModelError, budget.OverBudget) as exc:
        return str(exc)
    return None


def call(model: str, system: str, messages: list[dict], tool_list: list[dict], timeout: float = CALL_TIMEOUT) -> Reply:
    """One model call within `timeout` seconds. One call is waited on at a time and none is retried, so a call is
    never paid for twice."""
    if model not in PRICES:
        raise ModelError(f"Unknown model '{model}'.")
    deadline = time.monotonic() + timeout
    if not _one_call.acquire(timeout=max(timeout - 1, 0)):
        raise ModelError("The time limit ran out while waiting for another model call. Nothing was sent.")
    try:
        body = request_body(model, system, messages, tool_list)
        return _send(model, body, {tool["name"] for tool in tool_list}, deadline)
    finally:
        _one_call.release()


def request_body(model: str, system: str, messages: list[dict], tool_list: list[dict]) -> bytes:
    body = {
        "model": model,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "system": system,
        "messages": messages,
        "tools": tool_list,
        "thinking": {"type": "adaptive"},
        "output_config": {"effort": EFFORT},
    }
    return json.dumps(body).encode()


def _send(model: str, body: bytes, tool_names: set[str], deadline: float) -> Reply:
    key = api_key()
    try:
        hold = budget.reserve(worst_case_usd(model, len(body)))
    except budget.OverBudget as exc:
        raise ModelError(str(exc)) from None
    started = time.monotonic()
    if started >= deadline:
        budget.settle(hold, 0)
        raise ModelError(TOO_LATE)
    response = _post(body, key, deadline - started, hold)
    ms = int((time.monotonic() - started) * 1000)
    if response.status_code != 200:
        raise refused(response, hold)  # only the error's type is read from it
    data = decoded(response)
    if key in json.dumps(data, ensure_ascii=False):  # searched after decoding, so escapes cannot hide it
        raise ModelError(LEAKED)
    try:
        return to_reply(model, data, tool_names, hold, ms)
    except (KeyError, TypeError, ValueError, AttributeError):
        pass
    raise ModelError(UNREADABLE)


def decoded(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _post(body: bytes, key: str, timeout: float, hold: budget.Hold) -> httpx.Response:
    headers = {"x-api-key": key, "anthropic-version": API_VERSION, "content-type": "application/json"}
    try:
        return within(timeout, lambda: httpx.post(API_URL, content=body, headers=headers, timeout=timeout))
    except httpx.ConnectError:
        failure = None
    except Exception as exc:  # only the type is kept: an error's text could quote the request headers
        failure = type(exc).__name__
    # raised outside the handler, so the new error does not carry the old one and its request headers
    if failure is None:
        budget.settle(hold, 0)
        raise ModelError("Could not connect to the Anthropic API. Nothing was sent.")
    raise ModelError(f"The model call was interrupted ({failure}), so its worst-case cost stays counted.")


def within(seconds: float, send: Callable[[], httpx.Response]) -> httpx.Response:
    """What `send` returns, or TimeoutError after `seconds`. The timeout of httpx only bounds each read."""
    result: Future[httpx.Response] = Future()

    def work() -> None:
        try:
            result.set_result(send())
        except BaseException as exc:
            result.set_exception(exc)

    threading.Thread(target=work, daemon=True).start()
    return result.result(timeout=seconds)


def refused(response: httpx.Response, hold: budget.Hold) -> ModelError:
    """A 4xx answer is never charged. After any other error the charge is unknown, so the reservation stays."""
    status = response.status_code
    if 400 <= status < 500 and status not in (408, 409):
        budget.settle(hold, 0)
    try:
        kind = response.json()["error"]["type"]
    except (KeyError, TypeError, ValueError):
        kind = None
    known = f" {kind}" if isinstance(kind, str) and ERROR_TYPE.fullmatch(kind) else ""
    hint = " Check the API key in .env." if status == 401 else ""
    return ModelError(f"The Anthropic API did not accept the call (HTTP {status}{known}).{hint}")


def to_reply(model: str, data: dict, tool_names: set[str], hold: budget.Hold, ms: int) -> Reply:
    if not re.fullmatch(re.escape(model) + r"(-\d{8}|-\d{4}-\d{2}-\d{2})?", data["model"]):
        raise ValueError("another model answered")
    usage = data["usage"]
    fresh = count(usage["input_tokens"])
    cached = count(usage.get("cache_creation_input_tokens") or 0) + count(usage.get("cache_read_input_tokens") or 0)
    output = count(usage["output_tokens"])
    cost = cost_usd(model, fresh, cached, output)
    overrun = budget.micro(cost) > hold.amount
    budget.settle(hold, cost)
    if overrun:
        raise ModelError(f"The call cost more than was reserved (${cost:.4f}). It is counted and was not used.", cost)
    stop = data["stop_reason"]
    if stop not in STOPS:
        raise ModelError(f"The model call ended as '{BAD_STOPS.get(stop, 'invalid')}' (cost ${cost:.4f}).", cost)
    blocks = [clean_block(block, tool_names) for block in data["content"]]
    if None in blocks:
        raise ModelError(f"The reply held content the app does not accept (cost ${cost:.4f}).", cost)
    return Reply(STOPS[stop], [b for b in blocks if b], fresh + cached, output, cost, ms)


def clean_block(block: dict, tool_names: set[str]) -> dict | None:
    """The block cut to the accepted fields, or None for another kind of block or a tool that was not offered."""
    fields = BLOCKS.get(block.get("type", "")) if isinstance(block, dict) else None
    if fields is None or any(type(block.get(name)) is not kind for name, kind in fields.items()):
        return None
    if block["type"] == "tool_use" and block["name"] not in tool_names:
        return None
    return {"type": block["type"], **{name: block[name] for name in fields}}


def count(value: object) -> int:
    if type(value) is not int or value < 0:
        raise ValueError("a token count is not a whole number")
    return value


def rates(model: str, input_tokens: int) -> tuple[float, float]:
    long = LONG_PROMPT.get(model)
    return long[1:] if long and input_tokens > long[0] else PRICES[model]


def cost_usd(model: str, fresh: int, cached: int, output: int) -> float:
    price_in, price_out = rates(model, fresh + cached)
    return ((fresh + cached * CACHE_RATE) * price_in + output * price_out) / 1e6


def worst_case_usd(model: str, request_bytes: int) -> float:
    """Upper bound for one call: at most one input token per byte of the request, each at the dearest input price,
    plus the full output allowance."""
    return cost_usd(model, 0, request_bytes + OVERHEAD_TOKENS, MAX_OUTPUT_TOKENS)


def bound_usd(model: str, system: str, messages: list[dict], tool_list: list[dict]) -> float:
    """The most that a call with this request could cost."""
    return worst_case_usd(model, len(request_body(model, system, messages, tool_list)))
