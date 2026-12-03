# Sample quote packets

Every carrier, insured, person and address in these samples is invented.

A packet is one client's set of quote PDFs with a `truth.json` file that records the right answers. The format is
described in [`TRUTH_FORMAT.md`](TRUTH_FORMAT.md).

| Folder | What it holds |
|---|---|
| `samples/dev/` | Ten development packets in different layouts, written by `generate_dev.py` |
| `samples/multi-quote/` | Five packets covering revisions, a package quote and look-alike quote numbers |

Rebuild the development packets with `make samples`. The output is the same every time. The script checks the recorded
answer values against the PDF pages.
