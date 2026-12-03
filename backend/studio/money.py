"""Money text to integer cents. All arithmetic in the app uses cents, never floats."""

import re
from decimal import Decimal

# "$1,000,000", "1,000,000.00", "$12,450", "$1M", "$2.5M", "500K", "-$100.00", "($100.00)". A bare number under
# 1,000 with no $, comma, decimals or suffix (page numbers, years, counts) is not money, and neither is "$1.234".
AMOUNT = re.compile(
    r"(?<![\w.-])(\()?(-\s?)?(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(MM|M|K)(?![A-Za-z]))?(\))?(?![\d,])(?!\.\d)",
    re.IGNORECASE,
)
SCALE = {"": 1, "k": 1_000, "m": 1_000_000, "mm": 1_000_000}


def amounts(text: str) -> list[int]:
    """Every money amount in the text, in cents, in order. Credits print as negative amounts."""
    found = []
    for match in AMOUNT.finditer(text):
        opened, minus, dollar, whole, decimals, suffix, closed = match.groups()
        digits = whole.replace(",", "")
        if decimals and not suffix and len(decimals) != 3:
            continue  # "$1.234" or "1.5" is not a money amount
        if not (dollar or decimals or suffix or "," in whole) and (
            int(digits) < 1000 or (len(digits) == 4 and digits.startswith(("19", "20")))
        ):
            continue  # a count, a page number or a year
        value = Decimal(digits + (decimals or "")) * 100 * SCALE[(suffix or "").lower()]
        if value != value.to_integral_value():
            continue
        cents = int(value)
        found.append(-cents if minus or (opened and closed) else cents)
    return found


def parse_cents(text: str | None) -> int | None:
    """The single amount in a value string such as '$12,450.00', or None if there is not exactly one."""
    if not text:
        return None
    found = amounts(text)
    return found[0] if len(found) == 1 else None


def format_cents(cents: int) -> str:
    sign, cents = ("-", -cents) if cents < 0 else ("", cents)
    dollars, rest = divmod(cents, 100)
    return f"{sign}${dollars:,}" + (f".{rest:02d}" if rest else "")
