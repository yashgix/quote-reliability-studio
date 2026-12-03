"""Settings come from the environment, else from the git-ignored .env file in the project folder."""

import os
from pathlib import Path

ENV_FILE = Path(__file__).resolve().parents[2] / ".env"


def setting(name: str) -> str | None:
    return (os.environ.get(name) or env_file().get(name, "")).strip() or None


def env_file() -> dict[str, str]:
    """NAME=value lines. The values are not exported, so child processes never inherit them from here."""
    if not ENV_FILE.exists():
        return {}
    found = {}
    for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
        name, separator, value = line.strip().removeprefix("export ").partition("=")
        if separator and not name.startswith("#"):
            found[name.strip()] = value.strip().strip("\"'")
    return found
