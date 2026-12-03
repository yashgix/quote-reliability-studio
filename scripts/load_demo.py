"""Build the demo database from demo/demo-data.json and the sample PDFs. It makes no model calls and needs no key.

Usage (from the backend folder): uv run python ../scripts/load_demo.py [--replace]
"""

import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from studio import store  # noqa: E402

DEMO = ROOT / "demo/demo-data.json"


def load(data: dict[str, list[dict]]) -> None:
    uploads = store.folder() / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    for document in data["documents"]:
        copy = uploads / f"{document['sha256']}.pdf"
        shutil.copyfile(ROOT / document["path"], copy)
        document["path"] = str(copy)
    db = store.db()
    db.execute("BEGIN")
    for table, rows in data.items():
        for row in rows:
            marks = ", ".join("?" for _ in row)
            db.execute(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({marks})", tuple(row.values()))
    db.execute("COMMIT")


def main() -> None:
    path = store.DB_PATH
    if path.exists() and "--replace" not in sys.argv:
        sys.exit(f"{path.relative_to(ROOT)} already exists. Run make demo-reset to replace it with the demo data.")
    for old in (path, path.with_name(path.name + "-wal"), path.with_name(path.name + "-shm")):
        old.unlink(missing_ok=True)
    data = json.loads(DEMO.read_text())
    load(data)
    print(f"Demo data loaded: {len(data['accounts'])} accounts, {len(data['documents'])} sample documents.")


if __name__ == "__main__":
    main()
