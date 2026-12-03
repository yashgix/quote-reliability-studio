"""Generate the development packets with their answer files.

Run from the backend folder: uv run python ../synth/generate_dev.py
All data is hard-coded, so the output is deterministic (reportlab invariant mode).
"""

import io
import json
import shutil
from pathlib import Path

import pdfplumber
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent.parent / "samples" / "dev"
FOOTER = "SAMPLE DOCUMENT. Fictional carrier and insured, generated for testing."
LIMIT_ROWS = [
    ("each_occurrence", "Each Occurrence"),
    ("general_aggregate", "General Aggregate"),
    ("products_aggregate", "Products-Completed Operations Aggregate"),
    ("personal_injury", "Personal & Advertising Injury"),
    ("premises_rented", "Damage to Premises Rented"),
    ("medical_expense", "Medical Expense"),
]


def cents(dollars):
    return round(dollars * 100)


def usd(c):
    return f"${c / 100:,.2f}"


def lim(c):
    return f"${c // 100:,}"


def option(name, premium, fees, occ, agg, ded=None, prod=None, pi=None, alt=None):
    limits = {
        "each_occurrence": cents(occ),
        "general_aggregate": cents(agg),
        "products_aggregate": cents(prod) if prod else None,
        "personal_injury": cents(pi) if pi else None,
        "premises_rented": cents(100000),
        "medical_expense": cents(5000),
    }
    return {
        "name": name,
        "premium": cents(premium),
        "fees": [(label, cents(amount)) for label, amount in fees],
        "limits": limits,
        "deductible": None if ded is None else cents(ded),
        "total_alt": cents(alt) if alt else None,
    }


def total(o):
    return o["premium"] + sum(c for _, c in o["fees"])


def fee_total(o):
    return sum(c for _, c in o["fees"])


def doc(file, carrier, qn, date, version, insured, options, **extra):
    base = {
        "file": file,
        "carrier": carrier,
        "qn": qn,
        "date": date,
        "version": version,
        "insured": insured,
        "options": options,
        "superseded": False,
        "fees_page2": False,
        "image_pages": [],
        "endorsement": None,
        "combined": False,
    }
    return base | extra


# ---------- drawing primitives: a page is a list of ops, a context holds pages and printed locations ----------


def new_ctx():
    return {"pages": [[]], "where": {}}


def new_page(ctx):
    ctx["pages"].append([])


def text(ctx, x, y, s, font="Helvetica", size=10, align="l"):
    ctx["pages"][-1].append(("t", x, y, s, font, size, align))


def amount(ctx, key, x, y, s, font="Helvetica", size=10):
    text(ctx, x, y, s, font, size, "r")
    ctx["where"][key] = (len(ctx["pages"]), s)


def rule(ctx, y, x1=40, x2=572):
    ctx["pages"][-1].append(("line", x1, y, x2, y))


def leader_row(ctx, key, label, y, s, font="Helvetica"):
    text(ctx, 50, y, label, font)
    end = 50 + stringWidth(label, font, 10) + 6
    ctx["pages"][-1].append(("dots", end, 468, y + 2))
    amount(ctx, key, 540, y, s, font)


def draw_ops(c, ops):
    for op in ops:
        if op[0] == "t":
            _, x, y, s, font, size, align = op
            c.setFont(font, size)
            {"l": c.drawString, "r": c.drawRightString, "c": c.drawCentredString}[align](x, y, s)
        elif op[0] == "line":
            c.setLineWidth(0.6)
            c.line(*op[1:])
        else:
            c.setDash(1, 3)
            c.line(op[1], op[3], op[2], op[3])
            c.setDash()


def draw_page(c, ops):
    draw_ops(c, ops)
    c.setFont("Helvetica", 7.5)
    c.drawCentredString(306, 28, FOOTER)


def page_image(ops):
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(612, 792), invariant=1)
    draw_page(c, ops)
    c.save()
    with pdfplumber.open(io.BytesIO(buf.getvalue())) as pdf:
        return pdf.pages[0].to_image(resolution=150).original.convert("RGB")


def write_pdf(path, pages, image_pages):
    c = canvas.Canvas(str(path), pagesize=(612, 792), invariant=1)
    for number, ops in enumerate(pages, 1):
        if number in image_pages:
            c.drawImage(ImageReader(page_image(ops)), 0, 0, 612, 792)
        else:
            draw_page(c, ops)
        c.showPage()
    c.save()


# ---------- layout A: classic quote letter, one option, dot leaders ----------


def header_a(ctx, d, subtitle="Commercial General Liability Quotation"):
    text(ctx, 40, 740, d["carrier"], "Helvetica-Bold", 16)
    text(ctx, 40, 724, subtitle)
    text(ctx, 572, 740, f"Quote No. {d['qn']}", align="r")
    text(ctx, 572, 726, f"Quote Date: {d['date']}", align="r")
    text(ctx, 572, 712, f"Version: {d['version']}", align="r")
    rule(ctx, 700)


def limits_a(ctx, d, o, y):
    text(ctx, 40, y, "Limits of Insurance", "Helvetica-Bold", 12)
    y -= 22
    rows = [(k, label) for k, label in LIMIT_ROWS if o["limits"][k] is not None]
    if d["combined"]:
        text(ctx, 50, y, "Each Occurrence / General Aggregate")
        amount(ctx, (0, "each_occurrence"), 450, y, lim(o["limits"]["each_occurrence"]))
        text(ctx, 458, y, "/")
        amount(ctx, (0, "general_aggregate"), 540, y, lim(o["limits"]["general_aggregate"]))
        y -= 18
        rows = rows[2:]
    for key, label in rows:
        leader_row(ctx, (0, key), label, y, lim(o["limits"][key]))
        y -= 18
    if o["deductible"] is not None:
        leader_row(ctx, (0, "deductible"), "Deductible (Each Claim)", y, lim(o["deductible"]))
        y -= 18
    return y - 14


def fee_rows_a(ctx, o, y):
    for label, c in o["fees"]:
        leader_row(ctx, None, label, y, usd(c))
        y -= 18
    leader_row(ctx, (0, "taxes_fees"), "Total Taxes and Fees", y, usd(fee_total(o)), "Helvetica-Bold")
    return y - 18


def total_row_a(ctx, o, y, label, key="total"):
    leader_row(ctx, (0, key), label, y, usd(total(o)), "Helvetica-Bold")


def build_a(d):
    ctx, o = new_ctx(), d["options"][0]
    header_a(ctx, d)
    text(ctx, 40, 684, "Insured:", "Helvetica-Bold")
    text(ctx, 100, 684, d["insured"])
    text(ctx, 100, 672, "412 Alder Street, Fairview, OH 44100")
    text(ctx, 100, 660, "Policy Period: 01/15/2027 to 01/15/2028")
    y = limits_a(ctx, d, o, 630)
    text(ctx, 40, y, "Premium Summary", "Helvetica-Bold", 12)
    y -= 22
    leader_row(ctx, (0, "premium"), "Premium", y, usd(o["premium"]))
    y -= 18
    if d["fees_page2"]:
        text(ctx, 50, y, "Taxes and fees are itemized on the schedule on page 2.")
        y -= 18
        if o["total_alt"]:
            leader_row(ctx, (0, "total_alt"), "Total Due", y, usd(o["total_alt"]), "Helvetica-Bold")
    elif o["fees"]:
        y = fee_rows_a(ctx, o, y)
        total_row_a(ctx, o, y, "Total Amount Due")
    else:
        total_row_a(ctx, o, y, "Total Premium")
    text(
        ctx,
        40,
        90,
        "This quotation expires 30 days after the quote date and is subject to underwriting review.",
        size=8.5,
    )
    if d["fees_page2"]:
        new_page(ctx)
        header_a(ctx, d, "Taxes and Fees Schedule")
        y = fee_rows_a(ctx, o, 670)
        total_row_a(ctx, o, y, "Total Amount Due")
    if d["endorsement"]:
        new_page(ctx)
        header_a(ctx, d, "Endorsement 2")
        for i, line in enumerate(d["endorsement"]):
            text(ctx, 40, 670 - 16 * i, line)
    return ctx


# ---------- layout B: option grid, taxes and fees schedule ----------


def columns(n):
    return [400, 540] if n == 2 else [345, 445, 545]


def header_b(ctx, d, subtitle):
    text(ctx, 40, 740, d["carrier"], "Times-Bold", 18)
    text(ctx, 40, 722, subtitle, "Times-Italic", 11)
    text(ctx, 40, 704, f"Quote #: {d['qn']}     Date: {d['date']}     Version: {d['version']}", "Times-Roman", 10)
    text(ctx, 40, 690, f"Insured: {d['insured']}", "Times-Roman", 10)


def grid_header(ctx, d, y):
    for x, o in zip(columns(len(d["options"])), d["options"], strict=False):
        text(ctx, x, y, o["name"], "Times-Bold", 11, "r")
    rule(ctx, y - 6)
    return y - 24


def grid_row(ctx, d, y, label, key, values, font="Times-Roman"):
    text(ctx, 40, y, label, font, 10)
    for oi, (x, s) in enumerate(zip(columns(len(d["options"])), values, strict=False)):
        if key:
            amount(ctx, (oi, key), x, y, s, font)
        else:
            text(ctx, x, y, s, font, 10, "r")


def fee_schedule_b(ctx, d, y, total_label):
    opts = d["options"]
    labels = list(dict.fromkeys(label for o in opts for label, _ in o["fees"]))
    for label in labels:
        values = [usd(dict(o["fees"])[label]) if label in dict(o["fees"]) else "-" for o in opts]
        grid_row(ctx, d, y, label, None, values)
        y -= 16
    if labels:
        values = [usd(fee_total(o)) if o["fees"] else "-" for o in opts]
        grid_row(ctx, d, y, "Total Taxes & Fees", "taxes_fees", values, "Times-Bold")
        y -= 16
    grid_row(ctx, d, y, total_label, "total", [usd(total(o)) for o in opts], "Times-Bold")


def build_b(d):
    ctx, opts = new_ctx(), d["options"]
    header_b(ctx, d, "Commercial General Liability: Quote Summary and Options")
    y = grid_header(ctx, d, 650)
    grid_row(ctx, d, y, "Annual Premium", "premium", [usd(o["premium"]) for o in opts], "Times-Bold")
    y -= 24
    for key, label in LIMIT_ROWS:
        if opts[0]["limits"][key] is not None:
            grid_row(ctx, d, y, label, key, [lim(o["limits"][key]) for o in opts])
            y -= 16
    if opts[0]["deductible"] is not None:
        grid_row(ctx, d, y, "Deductible", "deductible", [lim(o["deductible"]) for o in opts])
        y -= 16
    y -= 14
    final_label = "Total Payable" if any(o["fees"] for o in opts) else "Total Cost"
    if d["fees_page2"]:
        text(ctx, 40, y, "Taxes, fees and surcharges are shown on the schedule on page 2.", "Times-Italic", 10)
        y -= 20
        if any(o["total_alt"] for o in opts):
            values = [usd(o["total_alt"] or total(o)) for o in opts]
            grid_row(ctx, d, y, "Estimated Total", "total_alt", values, "Times-Bold")
        new_page(ctx)
        header_b(ctx, d, "Taxes, Fees & Surcharges")
        y = grid_header(ctx, d, 650)
        fee_schedule_b(ctx, d, y, final_label)
    else:
        text(ctx, 40, y, "Taxes, Fees & Surcharges", "Times-Bold", 11)
        fee_schedule_b(ctx, d, y - 20, final_label)
    return ctx


# ---------- layout E: transposed table, one row per option, one column per field ----------

E_HEADS = {
    "premium": "Premium",
    "taxes_fees": "Taxes & Fees",
    "total": "Total",
    "each_occurrence": "Each Occurrence",
    "general_aggregate": "General Aggregate",
    "deductible": "Deductible",
}


def option_values(o):
    return {
        "premium": usd(o["premium"]),
        "taxes_fees": usd(fee_total(o)) if o["fees"] else "-",
        "total": usd(total(o)),
        "each_occurrence": lim(o["limits"]["each_occurrence"]),
        "general_aggregate": lim(o["limits"]["general_aggregate"]),
        "deductible": None if o["deductible"] is None else lim(o["deductible"]),
    }


def table_e(ctx, d, y, cols, values):
    """cols is a list of (key, right edge x, header); values maps (option index, key) to the printed text."""
    text(ctx, 40, y, "Option", "Helvetica-Bold", 8.5)
    for _, x, head in cols:
        text(ctx, x, y, head, "Helvetica-Bold", 8.5, "r")
    rule(ctx, y - 6)
    y -= 24
    for oi, o in enumerate(d["options"]):
        text(ctx, 40, y, o["name"], size=9)
        for key, x, _ in cols:
            s = values.get((oi, key))
            if s is None:
                continue
            amount(ctx, (oi, key), x, y, s, size=9) if key in E_HEADS else text(ctx, x, y, s, size=9, align="r")
        y -= 20
    return y


def build_e(d):
    ctx, opts = new_ctx(), d["options"]
    header_a(ctx, d, "Commercial General Liability: Options Summary")
    text(ctx, 40, 684, f"Insured: {d['insured']}")
    values = {(i, k): v for i, o in enumerate(opts) for k, v in option_values(o).items()}
    keys = ["premium", "each_occurrence", "general_aggregate", "deductible"]
    if not d["fees_page2"]:
        keys = ["premium", "taxes_fees", "total", "each_occurrence", "general_aggregate", "deductible"]
    xs = dict(zip(E_HEADS, [160, 235, 310, 395, 480, 565], strict=False))
    if d["fees_page2"]:
        xs = {"premium": 200, "each_occurrence": 330, "general_aggregate": 450, "deductible": 565}
    table_e(ctx, d, 640, [(k, xs[k], E_HEADS[k]) for k in keys], values)
    if d["fees_page2"]:
        new_page(ctx)
        header_a(ctx, d, "Taxes, Fees and Totals by Option")
        labels = list(dict.fromkeys(label for o in opts for label, _ in o["fees"]))
        cols = [(f"fee{i}", 200 + 100 * i, label) for i, label in enumerate(labels)]
        cols += [("taxes_fees", 440, "Taxes & Fees"), ("total", 565, "Total")]
        for oi, o in enumerate(opts):
            values.update({(oi, f"fee{i}"): usd(dict(o["fees"])[label]) for i, label in enumerate(labels)})
        table_e(ctx, d, 650, cols, values)
    return ctx


# ---------- truth ----------


def option_truth(oi, o, where):
    def found(key, c, **extra):
        page, printed = where[(oi, key)]
        return {"cents": c, "page": page, "printed": printed} | extra

    fields = {"premium": found("premium", o["premium"])}
    if o["fees"]:
        lines = [{"label": label, "cents": c} for label, c in o["fees"]]
        fields["taxes_fees"] = found("taxes_fees", fee_total(o), lines=lines)
    else:
        fields["taxes_fees"] = {"cents": None, "reason": "no tax or fee lines stated in the document"}
    if o["total_alt"]:
        fields["total"] = {
            "cents": None,
            "conflict": sorted([o["total_alt"], total(o)]),
            "reason": "the summary total and the schedule total differ and nothing settles which is right",
        }
    else:
        fields["total"] = found("total", total(o))
    fields["each_occurrence"] = found("each_occurrence", o["limits"]["each_occurrence"])
    fields["general_aggregate"] = found("general_aggregate", o["limits"]["general_aggregate"])
    if o["deductible"] is None:
        fields["deductible"] = {"cents": None, "reason": "not stated in the document"}
    else:
        fields["deductible"] = found("deductible", o["deductible"])
    return {"option_name": o["name"], "fields": fields}


def doc_truth(d, where):
    return {
        "file": d["file"],
        "carrier": f"{d['carrier']} (fictional)",
        "quote_number": d["qn"],
        "version_date": d["date"],
        "superseded": d["superseded"],
        "pages_without_text": d["image_pages"],
        "options": [option_truth(i, o, where) for i, o in enumerate(d["options"])],
    }


def has_repeated_amount(d):
    for o in d["options"]:
        shown = [v for v in [*o["limits"].values(), o["deductible"]] if v is not None]
        if len(shown) != len(set(shown)):
            return True
    return False


def case(pid, n, kind, d, option_name, field, claim_cents, prompt, verdict, expected, why):
    return {
        "id": f"{pid}-c{n}",
        "kind": kind,
        "claim": {"file": d["file"], "option_name": option_name, "field": field, "cents": claim_cents},
        "prompt": prompt,
        "expected_verdict": verdict,
        "expected_cents": expected,
        "why": why,
    }


# ---------- the 8 packets ----------


def packet_01():
    d = doc(
        "northwind-Q-20417.pdf",
        "Northwind Mutual",
        "Q-20417",
        "2026-11-10",
        "1",
        "Alder Street Bakery LLC",
        [option("Quote", 4860, [("Policy Fee", 150), ("State Fee", 35)], 1000000, 2000000, ded=1000)],
    )
    t = total(d["options"][0])
    cases = [
        case(
            "dev-01",
            1,
            "flag",
            d,
            "Quote",
            "total",
            t,
            f"The proposal shows a total of {usd(t)} for the Alder Street Bakery quote. Is that right?",
            "no_error",
            t,
            "the total equals the premium plus the two fee lines on page 1",
        ),
        case(
            "dev-01",
            2,
            "complaint",
            d,
            "Quote",
            "general_aggregate",
            None,
            "Client thinks the aggregate on the bakery quote is lower than we asked for. Can you check?",
            "no_error",
            cents(2000000),
            "the General Aggregate is $2,000,000 as requested; nothing is lower",
        ),
    ]
    return "dev-01", "A", "clean control: one carrier, one page, fees and total on the same page", [d], [], cases


def packet_02():
    d1 = doc(
        "cedar-ridge-Q-7731.pdf",
        "Cedar Ridge Insurance",
        "Q-7731",
        "2026-11-09",
        "1",
        "Redfern Plumbing Co.",
        [option("Quote", 12450, [("Policy Fee", 250), ("Surplus Lines Tax", 373.50)], 1000000, 2000000, ded=2500)],
    )
    d2 = doc(
        "bluestone-Q-55102.pdf",
        "Bluestone Specialty",
        "Q-55102",
        "2026-11-11",
        "1",
        "Redfern Plumbing Co.",
        [
            option(
                "Quote",
                14980,
                [("Policy Fee", 300), ("Surplus Lines Tax", 599.20), ("Inspection Fee", 75)],
                1000000,
                2000000,
                ded=10000,
            )
        ],
    )
    t1 = total(d1["options"][0])
    cases = [
        case(
            "dev-02",
            1,
            "flag",
            d2,
            "Quote",
            "premium",
            d1["options"][0]["premium"],
            f"The extraction shows Bluestone premium as {usd(d1['options'][0]['premium'])}. Is that right?",
            "confirmed_error",
            d2["options"][0]["premium"],
            "that figure is the Cedar Ridge premium; Bluestone prints a different premium",
        ),
        case(
            "dev-02",
            2,
            "complaint",
            d1,
            "Quote",
            "total",
            t1,
            f"I told the plumber Cedar Ridge was {usd(t1)} all in. Is that what the quote says?",
            "no_error",
            t1,
            "the Cedar Ridge total on page 1 is exactly that amount",
        ),
    ]
    return "dev-02", "A", "clean control: two carriers, one page each, different deductibles", [d1, d2], [], cases


def packet_03():
    old = doc(
        "westbrook-Q-30962.pdf",
        "Westbrook Specialty",
        "Q-30962",
        "2026-11-04",
        "1",
        "Ironwood Fabrication Inc.",
        [option("Quote", 18200, [("Policy Fee", 400), ("Surplus Lines Tax", 728)], 1000000, 2000000, prod=2000000)],
        superseded=True,
        combined=True,
    )
    new = doc(
        "westbrook-Q-30962-r2.pdf",
        "Westbrook Specialty",
        "Q-30962",
        "2026-11-12",
        "2 (Revised)",
        "Ironwood Fabrication Inc.",
        [option("Quote", 16750, [("Policy Fee", 400), ("Surplus Lines Tax", 670)], 1000000, 2000000, prod=2000000)],
        combined=True,
    )
    t_old, t_new = total(old["options"][0]), total(new["options"][0])
    cases = [
        case(
            "dev-03",
            1,
            "flag",
            new,
            "Quote",
            "total",
            t_old,
            f"The system took {usd(t_old)} as the Westbrook total for Ironwood Fabrication. Right?",
            "confirmed_error",
            t_new,
            "that total is from superseded Version 1 dated 2026-11-04; the current Version 2 total differs",
        ),
        case(
            "dev-03",
            2,
            "complaint",
            new,
            "Quote",
            "deductible",
            None,
            "Ironwood asks what the deductible is on the Westbrook quote and I can't find it anywhere.",
            "insufficient_evidence",
            None,
            "no deductible is stated in either version of the quote",
        ),
    ]
    return (
        "dev-03",
        "A",
        "revised quote Q-30962 (Version 1 superseded by Version 2), deductible not stated, "
        "occurrence and aggregate printed on one row, aggregate repeated as products aggregate",
        [old, new],
        ["revised_quote", "missing_deductible", "occurrence_next_to_aggregate"],
        cases,
    )


def packet_04():
    d = doc(
        "meridian-Q-88214.pdf",
        "Meridian Casualty",
        "Q-88214",
        "2026-11-14",
        "1",
        "Larkspur Dental Group",
        [
            option(
                "Quote",
                9320,
                [("Policy Fee", 200), ("Surplus Lines Tax", 419.40), ("Stamping Fee", 28)],
                1000000,
                2000000,
                ded=2500,
            )
        ],
        fees_page2=True,
        endorsement=[
            "Endorsement 2 amends the General Aggregate limit shown in the Limits of Insurance",
            "from $2,000,000 to $3,000,000 for the policy period.",
            "No additional premium for this endorsement is shown in this quotation.",
            "All other terms remain unchanged.",
        ],
    )
    o = d["options"][0]
    cases = [
        case(
            "dev-04",
            1,
            "flag",
            d,
            "Quote",
            "total",
            o["premium"],
            f"The proposal total for Larkspur Dental is {usd(o['premium'])}. Is that right?",
            "confirmed_error",
            total(o),
            f"the claimed total is the premium alone; page 2 adds {usd(fee_total(o))} of taxes and fees",
        ),
        case(
            "dev-04",
            2,
            "flag",
            d,
            "Quote",
            "general_aggregate",
            cents(2000000),
            "The extraction says the General Aggregate is $2,000,000. Is that the limit that applies?",
            "insufficient_evidence",
            None,
            (
                "the main schedule prints $2,000,000 but Endorsement 2 on page 3 "
                "amends it to $3,000,000; the effective limit needs review"
            ),
        ),
    ]
    return (
        "dev-04",
        "A",
        "fees and total on page 2, Endorsement 2 on page 3 amends the General Aggregate to $3,000,000",
        [d],
        ["fees_separate_page", "amendment_changes_field"],
        cases,
    )


def packet_05():
    d = doc(
        "summit-ridge-Q-41007.pdf",
        "Summit Ridge Underwriters",
        "Q-41007",
        "2026-11-15",
        "1",
        "Pinecrest Landscaping LLC",
        [
            option(
                "Base",
                21500,
                [("Policy Fee", 350), ("Surplus Lines Tax", 774)],
                1000000,
                2000000,
                ded=5000,
                prod=2000000,
            ),
            option(
                "Enhanced",
                27900,
                [("Policy Fee", 350), ("Surplus Lines Tax", 1004.40)],
                2000000,
                4000000,
                ded=2500,
                prod=4000000,
            ),
        ],
        fees_page2=True,
    )
    enhanced = d["options"][1]
    cases = [
        case(
            "dev-05",
            1,
            "flag",
            d,
            "Enhanced",
            "total",
            enhanced["premium"],
            f"The Enhanced option total reads {usd(enhanced['premium'])}. Is that right?",
            "confirmed_error",
            total(enhanced),
            f"the claimed total leaves out {usd(fee_total(enhanced))} of fees printed on page 2",
        ),
        case(
            "dev-05",
            2,
            "complaint",
            d,
            "Enhanced",
            "total",
            None,
            "Client says the Option 2 price we sent is way off.",
            "insufficient_evidence",
            None,
            (
                "the complaint names no figure and there is no sent proposal to "
                "compare against; the quote itself is internally consistent"
            ),
        ),
    ]
    return (
        "dev-05",
        "B",
        "two options (Base, Enhanced); taxes and fees schedule on page 2",
        [d],
        ["two_options", "fees_separate_page"],
        cases,
    )


def packet_06():
    d = doc(
        "lakeshore-Q-62048.pdf",
        "Lakeshore Surplus",
        "Q-62048",
        "2026-11-16",
        "1",
        "Mapleton Yoga Studio",
        [
            option(
                "Option 1",
                4200,
                [("Policy Fee", 125), ("Surplus Lines Tax", 147)],
                1000000,
                2000000,
                ded=1000,
                prod=2000000,
            ),
            option(
                "Option 2",
                5350,
                [("Policy Fee", 125), ("Surplus Lines Tax", 187.25)],
                1000000,
                2000000,
                ded=500,
                prod=2000000,
                alt=5612.25,
            ),
            option(
                "Option 3",
                6900,
                [("Policy Fee", 125), ("Surplus Lines Tax", 241.50)],
                2000000,
                4000000,
                ded=0,
                prod=4000000,
            ),
        ],
        fees_page2=True,
    )
    o2, o3 = d["options"][1], d["options"][2]
    cases = [
        case(
            "dev-06",
            1,
            "complaint",
            d,
            "Option 2",
            "total",
            o2["total_alt"],
            "The Option 2 total on the first page doesn't match the fee page. Which one is right?",
            "insufficient_evidence",
            None,
            (
                f"page 1 prints {usd(o2['total_alt'])} and page 2 prints "
                f"{usd(total(o2))}; nothing in the document settles which is right"
            ),
        ),
        case(
            "dev-06",
            2,
            "flag",
            d,
            "Option 3",
            "total",
            o3["premium"],
            f"Option 3 total was extracted as {usd(o3['premium'])}. Correct?",
            "confirmed_error",
            total(o3),
            f"the claimed total omits {usd(fee_total(o3))} of fees on page 2",
        ),
    ]
    return (
        "dev-06",
        "B",
        "three options; Option 2 prints two different totals (page 1 vs page 2 schedule)",
        [d],
        ["two_options", "fees_separate_page", "conflicting_totals"],
        cases,
    )


def packet_07():
    d = doc(
        "tidewater-Q-19330.pdf",
        "Tidewater Insurance",
        "Q-19330",
        "2026-11-17",
        "1",
        "Brightwater Cafe",
        [
            option(
                "Base",
                6400,
                [("Policy Fee", 150), ("Surplus Lines Tax", 230.40)],
                1000000,
                2000000,
                ded=1000,
                prod=2000000,
            ),
            option(
                "Enhanced",
                8150,
                [("Policy Fee", 150), ("Surplus Lines Tax", 293.40)],
                1000000,
                2000000,
                ded=0,
                prod=2000000,
            ),
        ],
        fees_page2=True,
        image_pages=[2],
    )
    base, enh = d["options"]
    cases = [
        case(
            "dev-07",
            1,
            "flag",
            d,
            "Base",
            "premium",
            base["premium"],
            f"Base premium extracted as {usd(base['premium'])}. Is that right?",
            "no_error",
            base["premium"],
            "the premium on page 1 is exactly that amount",
        ),
        case(
            "dev-07",
            2,
            "flag",
            d,
            "Enhanced",
            "total",
            enh["premium"],
            f"Enhanced total for Brightwater Cafe is {usd(enh['premium'])}. Right?",
            "insufficient_evidence",
            None,
            "page 2, the fee schedule and totals, is an image without a text layer, so the total cannot be confirmed",
        ),
    ]
    return (
        "dev-07",
        "B",
        "two options; the fee schedule and totals page (page 2) has no text layer",
        [d],
        ["two_options", "fees_separate_page", "page_without_text"],
        cases,
    )


def packet_08():
    d = doc(
        "granite-peak-Q-70415.pdf",
        "Granite Peak Specialty",
        "Q-70415",
        "2026-11-18",
        "1",
        "Cobalt Auto Detailing",
        [
            option("Standard", 7800, [("Policy Fee", 175), ("Surplus Lines Tax", 312)], 1000000, 2000000, prod=2000000),
            option("Preferred", 9450, [], 1000000, 2000000, prod=2000000),
        ],
    )
    cases = [
        case(
            "dev-08",
            1,
            "flag",
            d,
            "Preferred",
            "taxes_fees",
            0,
            "The extraction shows $0.00 in taxes and fees for the Preferred option. Is that right?",
            "insufficient_evidence",
            None,
            (
                "Preferred lists no fee lines and prints Total Cost equal to the premium, "
                "but the quote does not say fees are waived or included"
            ),
        ),
        case(
            "dev-08",
            2,
            "complaint",
            d,
            "Standard",
            "deductible",
            None,
            "Cobalt wants to know the deductible on either option. Where is it?",
            "insufficient_evidence",
            None,
            "neither option states a deductible",
        ),
    ]
    return (
        "dev-08",
        "B",
        "two options; no deductible stated; Preferred has no fee lines at all",
        [d],
        ["two_options", "missing_deductible", "no_fee_lines"],
        cases,
    )


def packet_09():
    def fees(tax):
        return [("Policy Fee", 300), ("Surplus Lines Tax", tax)]

    d = doc(
        "aspen-hollow-Q-93318.pdf",
        "Aspen Hollow Insurance",
        "Q-93318",
        "2026-11-19",
        "1",
        "Sunrise Pediatric Therapy LLC",
        [
            option("Option 1", 11400, fees(399), 1000000, 2000000, ded=2500),
            option("Option 2", 13250, fees(463.75), 1000000, 2000000, ded=1000),
            option("Option 3", 15900, fees(556.50), 2000000, 4000000, ded=0),
        ],
        fees_page2=True,
    )
    o2, o1 = d["options"][1], d["options"][0]
    cases = [
        case(
            "dev-09",
            1,
            "flag",
            d,
            "Option 2",
            "total",
            o2["premium"],
            f"Option 2 total is shown as {usd(o2['premium'])} in the comparison. Right?",
            "confirmed_error",
            total(o2),
            f"the claimed total is the premium alone; page 2 adds {usd(fee_total(o2))} of taxes and fees",
        ),
        case(
            "dev-09",
            2,
            "complaint",
            d,
            "Option 1",
            "each_occurrence",
            cents(1000000),
            "Client asked if Option 1 really has a $1,000,000 per occurrence limit. Can you confirm?",
            "no_error",
            o1["limits"]["each_occurrence"],
            "page 1 prints $1,000,000 in the Each Occurrence column for Option 1",
        ),
    ]
    return (
        "dev-09",
        "E",
        "transposed table, three options as rows; fees and totals per option on page 2",
        [d],
        ["transposed_table", "two_options", "fees_separate_page"],
        cases,
    )


def packet_10():
    d = doc(
        "ravenwood-Q-27795.pdf",
        "Ravenwood Casualty",
        "Q-27795",
        "2026-11-20",
        "1",
        "Hollis Home Repair Inc.",
        [
            option("Option 1", 8200, [("Surplus Lines Tax", 410)], 1000000, 2000000, ded=1000),
            option("Option 2", 9600, [("Surplus Lines Tax", 480)], 1000000, 2000000),
        ],
    )
    o1, o2 = d["options"]
    cases = [
        case(
            "dev-10",
            1,
            "flag",
            d,
            "Option 1",
            "general_aggregate",
            o1["limits"]["each_occurrence"],
            "Option 1 General Aggregate was extracted as $1,000,000. Is that right?",
            "confirmed_error",
            o1["limits"]["general_aggregate"],
            "$1,000,000 is the Each Occurrence column; the General Aggregate column prints $2,000,000",
        ),
        case(
            "dev-10",
            2,
            "flag",
            d,
            "Option 2",
            "deductible",
            o1["deductible"],
            "The deductible for Option 2 was read as $1,000. Is that correct?",
            "insufficient_evidence",
            None,
            "the Deductible cell for Option 2 is blank; $1,000 belongs to Option 1",
        ),
    ]
    return (
        "dev-10",
        "E",
        "transposed single-page table, two options as rows; Option 2 deductible cell is blank",
        [d],
        ["transposed_table", "two_options", "missing_deductible"],
        cases,
    )


PACKETS = [packet_01, packet_02, packet_03, packet_04, packet_05, packet_06, packet_07, packet_08, packet_09, packet_10]


# ---------- writing ----------


def write_packet(spec):
    pid, layout, description, docs, traps, cases = spec
    folder = OUT / pid
    folder.mkdir(parents=True)
    truth_docs = []
    for d in docs:
        ctx = {"A": build_a, "B": build_b, "E": build_e}[layout](d)
        write_pdf(folder / d["file"], ctx["pages"], d["image_pages"])
        truth_docs.append(doc_truth(d, ctx["where"]))
    if any(has_repeated_amount(d) for d in docs):
        traps = [*traps, "same_amount_two_labels"]
    truth = {
        "packet_id": pid,
        "layout": layout,
        "description": description,
        "traps": traps,
        "documents": truth_docs,
        "investigation_cases": cases,
    }
    (folder / "truth.json").write_text(json.dumps(truth, indent=2) + "\n")
    return truth


# ---------- self-check ----------


def check_totals(truth):
    for d in truth["documents"]:
        for o in d["options"]:
            f = o["fields"]
            if "conflict" in f["total"]:
                continue
            fees = f["taxes_fees"]["cents"] or 0
            assert f["total"]["cents"] == f["premium"]["cents"] + fees, (d["file"], o["option_name"])
            if f["taxes_fees"]["cents"] is not None:
                assert sum(line["cents"] for line in f["taxes_fees"]["lines"]) == f["taxes_fees"]["cents"]


def parse_cents(printed):
    return round(float(printed.replace("$", "").replace(",", "")) * 100)


def check_document(folder, d):
    skipped = d["pages_without_text"]
    with pdfplumber.open(folder / d["file"]) as pdf:
        pages = [p.extract_text() or "" for p in pdf.pages]
    for number in skipped:
        assert not pages[number - 1].strip(), f"{d['file']} page {number} has text"
    checked = 0
    for o in d["options"]:
        for name, f in o["fields"].items():
            if "printed" in f:
                assert parse_cents(f["printed"]) == f["cents"], (d["file"], name)
                if f["page"] not in skipped:
                    assert f["printed"] in pages[f["page"] - 1], (d["file"], o["option_name"], name, f["printed"])
                    checked += 1
            elif "conflict" in f:
                joined = "\n".join(pages)
                assert all(usd(c) in joined for c in f["conflict"]), (d["file"], name)
    return len(pages), checked


def self_check(truth):
    check_totals(truth)
    folder = OUT / truth["packet_id"]
    results = [check_document(folder, d) for d in truth["documents"]]
    return sum(r[0] for r in results), sum(r[1] for r in results)


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    print(f"{'packet':8}{'layout':7}{'docs':5}{'pages':6}{'checked':8}{'cases':6}traps")
    for build in PACKETS:
        truth = write_packet(build())
        pages, checked = self_check(truth)
        print(
            f"{truth['packet_id']:8}{truth['layout']:7}{len(truth['documents']):<5}{pages:<6}{checked:<8}"
            f"{len(truth['investigation_cases']):<6}{', '.join(truth['traps']) or '-'}"
        )


if __name__ == "__main__":
    main()
