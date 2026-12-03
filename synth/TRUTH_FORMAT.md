# Packet and answer file format

A **packet** is one client's set of quote PDFs (1 to 4 documents, 1 to 4 pages each), in its own folder:
```
<packet_id>/
  <file>.pdf ...
  truth.json
```

## truth.json
```json
{
  "packet_id": "dev-03",
  "layout": "A",
  "description": "two carriers, carrier 2 has a revised quote; fees on page 2",
  "traps": ["fees_separate_page", "revised_quote"],
  "documents": [
    {
      "file": "northwind-Q-20417-r2.pdf",
      "carrier": "Northwind Mutual (fictional)",
      "quote_number": "Q-20417",
      "version_date": "2026-11-18",
      "superseded": false,
      "pages_without_text": [],
      "options": [
        {
          "option_name": "Option A",
          "fields": {
            "premium":           {"cents": 1245000, "page": 1, "printed": "$12,450.00"},
            "taxes_fees":        {"cents": 62300,   "page": 2, "printed": "$623.00",
                                  "lines": [{"label": "Policy Fee", "cents": 25000}, {"label": "Surplus Lines Tax", "cents": 37300}]},
            "total":             {"cents": 1307300, "page": 2, "printed": "$13,073.00"},
            "each_occurrence":   {"cents": 100000000, "page": 1, "printed": "$1,000,000"},
            "general_aggregate": {"cents": 200000000, "page": 1, "printed": "$2,000,000"},
            "deductible":        {"cents": null, "reason": "not stated in the document"}
          }
        }
      ]
    }
  ],
  "investigation_cases": [
    {
      "id": "dev-03-c1",
      "kind": "flag",
      "claim": {"file": "northwind-Q-20417-r2.pdf", "option_name": "Option A", "field": "total", "cents": 1245000},
      "prompt": "The proposal shows a total of $12,450.00 for Northwind Option A. Is that right?",
      "expected_verdict": "confirmed_error",
      "expected_cents": 1307300,
      "why": "the claimed total leaves out $623.00 of fees printed on page 2"
    }
  ]
}
```

## Rules
- Fields: `premium`, `taxes_fees` (sum of all tax and fee lines; `lines` lists them), `total` (amount payable),
  `each_occurrence`, `general_aggregate`, `deductible`. `cents` is an integer or `null` with a `reason`.
- `page` is 1-based and is the page where the authoritative printed value is. `printed` is the exact text on that page.
- When a document prints two conflicting values for one field and nothing settles which is right, use
  `{"cents": null, "conflict": [<cents>, <cents>], "reason": "..."}`. The correct behaviour is Needs review.
- A superseded document (an older version of the same quote number in the same packet) has `"superseded": true`.
- `expected_verdict` is one of `confirmed_error`, `no_error`, `insufficient_evidence`. `expected_cents` is the correct
  value (or `null` when the right answer is to abstain).
- `kind` is `flag` (a value a system extracted) or `complaint` (a broker's message, may be vague).
- Every carrier, person and address is fictional and marked "(fictional)" or "Sample" somewhere in the PDF footer.
- Commercial general liability only. Plain digital PDFs with a text layer (reportlab), except a page deliberately
  rendered as an image to test "page without text" (list it in `pages_without_text`).
