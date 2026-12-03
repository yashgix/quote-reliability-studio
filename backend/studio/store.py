"""SQLite persistence. Plain SQL, one file. Columns ending in _json hold JSON."""

import json
import sqlite3
import threading
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = ROOT / "data/studio.sqlite"

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), filename TEXT NOT NULL,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, page_count INTEGER NOT NULL, origin TEXT NOT NULL,
  pages_json TEXT NOT NULL, text_ok INTEGER NOT NULL, problem TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
  model TEXT NOT NULL, prompt_version TEXT NOT NULL, status TEXT NOT NULL, error TEXT, cost_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER, started_at TEXT NOT NULL, finished_at TEXT, recorded INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS extractions (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), document_id INTEGER NOT NULL,
  output_json TEXT, error TEXT, cost_usd REAL NOT NULL DEFAULT 0, latency_ms INTEGER, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS field_values (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), document_id INTEGER NOT NULL,
  option_name TEXT NOT NULL, field TEXT NOT NULL, value_text TEXT, value_cents INTEGER, line_id TEXT, quote TEXT,
  label TEXT, note TEXT, parts_json TEXT, status TEXT NOT NULL, checks_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY, value_id INTEGER NOT NULL REFERENCES field_values(id), action TEXT NOT NULL,
  value_text TEXT, value_cents INTEGER, line_id TEXT, quote TEXT, note TEXT, investigation_id INTEGER,
  document_sha256 TEXT NOT NULL, checks_json TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS investigations (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), value_id INTEGER, complaint TEXT,
  simulated INTEGER NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
  verdict TEXT, explanation TEXT, finding_json TEXT, proposal_checks_json TEXT, proposal_verified INTEGER NOT NULL
  DEFAULT 0, review TEXT NOT NULL DEFAULT 'pending', review_note TEXT, reviewed_at TEXT, cost_usd REAL NOT NULL
  DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, tool_calls INTEGER NOT NULL DEFAULT 0, latency_ms INTEGER,
  stop_reason TEXT, trace_json TEXT NOT NULL DEFAULT '[]', document_hashes_json TEXT NOT NULL,
  created_at TEXT NOT NULL, binding TEXT, binding_candidates_json TEXT, binding_note TEXT);
CREATE TABLE IF NOT EXISTS regression_cases (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, document_id INTEGER NOT NULL, option_name TEXT NOT NULL,
  field TEXT NOT NULL, original_json TEXT NOT NULL, expected_cents INTEGER, expected_line_id TEXT,
  decision_id INTEGER NOT NULL, investigation_id INTEGER, title TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS replays (
  id INTEGER PRIMARY KEY, case_id INTEGER NOT NULL REFERENCES regression_cases(id), mode TEXT NOT NULL,
  passed INTEGER NOT NULL, detail TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS readings (
  id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, spot TEXT NOT NULL, model TEXT NOT NULL, prompt TEXT NOT NULL,
  reading_json TEXT NOT NULL, cost_usd REAL NOT NULL, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS readings_key ON readings (sha256, spot, model, prompt);
CREATE TABLE IF NOT EXISTS sample_complaints (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS eval_annotations (
  id INTEGER PRIMARY KEY, eval_id INTEGER NOT NULL REFERENCES eval_runs(id), kind TEXT NOT NULL, text TEXT NOT NULL,
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS eval_runs (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, data_split TEXT NOT NULL, commit_sha TEXT NOT NULL,
  created_at TEXT NOT NULL, summary_json TEXT NOT NULL, rows_json TEXT NOT NULL, notes TEXT NOT NULL);
"""
_local = threading.local()
_path = DB_PATH


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def use(path: Path) -> None:
    """Point the store at another file (tests, evals)."""
    global _path
    _path = path
    _local.__dict__.clear()


def folder() -> Path:
    """The folder of the current database; uploads live beside it."""
    return _path.parent


def db() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        _path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(_path, isolation_level=None, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.executescript(SCHEMA)
        _local.conn = conn
    return conn


def decode(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    out = {}
    for key in row.keys():  # noqa: SIM118 (iterating a Row yields values)
        value = row[key]
        if key.endswith("_json"):
            out[key[:-5]] = json.loads(value) if value is not None else None
        else:
            out[key] = value
    return out


def rows(sql: str, *args) -> list[dict]:
    return [decode(row) for row in db().execute(sql, args).fetchall()]  # type: ignore[misc]


def one(sql: str, *args) -> dict | None:
    return decode(db().execute(sql, args).fetchone())


def get(sql: str, *args) -> dict:
    """Like one(), for a row that must exist."""
    row = one(sql, *args)
    if row is None:
        raise LookupError(f"no row for: {sql}")
    return row


def encode(values: dict) -> dict:
    """Lists and dicts go to their _json column; pass `name_json=None` to clear one."""
    out = {}
    for key, value in values.items():
        if key.endswith("_json"):
            out[key] = None if value is None else json.dumps(value)
        elif isinstance(value, list | dict):
            out[f"{key}_json"] = json.dumps(value)
        else:
            out[key] = value
    return out


def insert(table: str, **values) -> int:
    cols = encode(values)
    sql = f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})"
    return db().execute(sql, tuple(cols.values())).lastrowid  # type: ignore[return-value]


def update(table: str, row_id: int, **values) -> None:
    cols = encode(values)
    db().execute(f"UPDATE {table} SET {', '.join(f'{k} = ?' for k in cols)} WHERE id = ?", (*cols.values(), row_id))
