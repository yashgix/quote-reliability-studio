"""Local spending caps, checked before every paid model call.

Each call first reserves its worst-case cost in a small ledger file. The reservation is replaced by the real cost when
the reply arrives, and stays when nobody can tell what was charged. The ledger survives restarts, so the total cap
covers everything spent from this folder.
"""

import math
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path

from .settings import setting

LEDGER = Path(__file__).resolve().parents[2] / "data/spend.sqlite"
TOTAL_CAP = ("STUDIO_TOTAL_CAP_USD", 5.00)
RUN_CAP = ("STUDIO_RUN_CAP_USD", 1.50)


class OverBudget(Exception):
    """The next call could pass a cap, or a cap cannot be read. Nothing was sent. The message is safe to show."""


@dataclass
class Run:
    used: int = 0  # millionths of a dollar


@dataclass
class Hold:
    row: int
    run: Run
    amount: int


_run: ContextVar[Run | None] = ContextVar("run", default=None)


@contextmanager
def run() -> Iterator[None]:
    """One user action, such as an extraction or an investigation. Its model calls share one per-run cap."""
    token = _run.set(Run())
    try:
        yield
    finally:
        _run.reset(token)


def cap_usd(cap: tuple[str, float]) -> float:
    name, default = cap
    text = setting(name)
    if text is None:
        return default
    try:
        value = float(text)
    except ValueError:
        value = math.nan
    if not math.isfinite(value) or value < 0:
        raise OverBudget(f"{name} must be a dollar amount such as {default:.2f}.")
    return value


def micro(usd: float) -> int:
    return math.ceil(round(usd * 1e6, 3))


@contextmanager
def ledger() -> Iterator[sqlite3.Connection]:
    LEDGER.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(LEDGER, isolation_level=None, timeout=30)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, held INTEGER NOT NULL, charged INTEGER)")
        yield db


def committed(db: sqlite3.Connection) -> int:
    return db.execute("SELECT COALESCE(SUM(COALESCE(charged, held)), 0) FROM calls").fetchone()[0]


def spent_usd() -> float:
    """Real charges plus the reservations of calls whose cost is unknown."""
    if not LEDGER.exists():
        return 0.0
    with ledger() as db:
        return committed(db) / 1e6


def reserve(worst_usd: float) -> Hold:
    amount, scope = micro(worst_usd), _run.get() or Run()
    run_cap, total_cap = cap_usd(RUN_CAP), cap_usd(TOTAL_CAP)
    if scope.used + amount > micro(run_cap):
        raise OverBudget(refusal("per-run", RUN_CAP[0], run_cap, scope.used, amount))
    with ledger() as db:
        db.execute("BEGIN IMMEDIATE")  # one writer at a time, so two processes cannot both take the last cent
        used = committed(db)
        if used + amount > micro(total_cap):
            db.execute("ROLLBACK")
            raise OverBudget(refusal("total", TOTAL_CAP[0], total_cap, used, amount))
        row = db.execute("INSERT INTO calls (held) VALUES (?)", (amount,)).lastrowid
        db.execute("COMMIT")
    scope.used += amount
    assert row is not None
    return Hold(row, scope, amount)


def refusal(kind: str, name: str, cap: float, used: int, amount: int) -> str:
    return (
        f"The next model call could pass the {kind} spending cap of ${cap:.2f} (used ${used / 1e6:.4f}, next call up "
        f"to ${amount / 1e6:.4f}). Nothing was sent. Raise {name} in .env to allow more."
    )


def settle(hold: Hold, charged_usd: float) -> None:
    charged = micro(charged_usd)
    with ledger() as db:
        db.execute("UPDATE calls SET charged = ? WHERE id = ?", (charged, hold.row))
    hold.run.used += charged - hold.amount
