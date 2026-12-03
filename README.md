# Quote Reliability Studio

A local web app for checking the numbers an AI model reads from insurance quote PDFs. Every value is shown with the
page and line it came from, tested by code, and handed to a person when a check raises a doubt.

**[Project page](https://yashgix.github.io/quote-reliability-studio/)**

![The Review screen with a flagged value, the reason and the cited line on the page](docs/images/review.png)

## Overview

A broker compares quotes by their premium, fees, limits and deductibles. A model can read those numbers from a PDF
quickly, but a number can be printed on a page and still be the wrong one. It may belong to an older version of the
quote, to another option or coverage section, or to a table that an endorsement later changes. The app asks whether this
is the right amount for this field, in this option, in the current version of the quote.

```mermaid
flowchart LR
  PDF[Quote PDFs] --> Extract[A model reads<br/>the values]
  Extract --> Checks[Code checks<br/>each value]
  Checks --> Review[A person<br/>reviews]
  Review -- flagged value or complaint --> Agent[An agent with<br/>read-only tools investigates]
  Agent --> Checks
  Review -- corrected amount --> Regression[Regression cases]
```

The backend is Python with FastAPI and SQLite. The frontend is React and TypeScript. Claude Haiku 5.5 reads the
documents, Claude Sonnet 5.5 gives a blind second reading of unclear rows, and Claude Opus 5.5 investigates.

## The screens

### Review

Pick an account, which is one client's set of quotes. Upload digital PDFs and run the extraction. The comparison table
marks every value **Checks passed**, **A check failed**, **Needs review** or **Not found**. Select a value to see the line it
was read from, boxed on the page, and every check in plain words. Then approve it, correct it from the page, accept a
flagged value with a reason, or start an investigation.

The checks ask whether the quoted text and amount are on the cited line, whether the label fits the field, option and
coverage section, whether the amount is current, whether the fees and total add up, and whether another version,
endorsement or line says something different. The app also works out how the documents in an account relate, such as
current, revision, separate quote or replaced.

### Investigate

![The Investigate screen where the agent proposes a correction and shows the cited endorsement](docs/images/investigate.png)

An investigation starts from a flagged value or from a complaint written by a broker. If the complaint fits several
recorded values, the app asks which one is meant. The agent can list, search and read the account's documents, look up
the extraction and run the checks. It cannot change anything, and it works within fixed limits on turns, tool calls,
time and cost.

It answers that the value is wrong and proposes a correction, that the value is right, or that the documents do not
settle it. A proposed value goes through the same code checks, and a person approves, rejects or corrects it.

### Evaluate

Evaluate shows stored test runs, with the data and code version behind each one. They compare models, compare simpler
and fuller sets of checks, and test the investigation agent. An amount corrected within its own document is also
kept as a regression case that can be run again.

## Run it

The steps below were tested on macOS. You need:

- [uv](https://docs.astral.sh/uv/) (it installs a suitable Python if needed)
- Node.js 22.22.2 or newer, with npm
- make

Install the dependencies and load the demo data:

```bash
make setup
```

```bash
make demo
```

Start the backend and the frontend, each in its own terminal:

```bash
make api
```

```bash
make web
```

Open http://127.0.0.1:5173. If a port is taken, pick others with `make api API_PORT=8100` and
`make web API_PORT=8100 WEB_PORT=5273`.

The demo data uses invented carriers and insureds. It holds recorded extractions, investigations and test runs, so you
can explore all three screens without an API key. Good places to start are the Meridian Casualty account, where an
endorsement changes a limit, and Harbor Ridge Underwriters, where a revision replaces a quote. `make demo-reset` reloads
the demo database, and files you uploaded stay in `data/`. Stop the backend first.

### Using your own API key

To extract new documents or run new investigations, copy the example settings file and add your Anthropic API key:

```bash
cp .env.example .env
```

| Setting | Meaning | Default |
|---|---|---|
| `ANTHROPIC_API_KEY` | Your key. Git ignores `.env`. A variable of the same name in your shell wins. | none |
| `STUDIO_TOTAL_CAP_USD` | Everything spent from this folder, counted in `data/spend.sqlite`. | 5.00 |
| `STUDIO_RUN_CAP_USD` | Each extraction, investigation or regression case. | 1.50 |

Before every model call the app works out the most the call could cost and refuses it if either cap could be passed. If
a call is interrupted and its cost cannot be known, that highest figure stays counted. A failed call is not repeated
automatically. The caps are a local safety net, so also set a spending limit in your Anthropic account.

The key is sent only to `api.anthropic.com`. It is not written to the database, the logs or the browser. The server
listens on your own computer only and refuses requests from other websites that would change anything or spend money.
It has no sign-in, so do not expose it to a network. PDFs are read inside the server, so upload files you trust. The
text of the documents you extract or investigate is sent to the Anthropic API.

To try an upload, create a new account in Review and add a PDF from `samples/dev/`.

### Commands

| Command | What it does |
|---|---|
| `make setup` | Install backend and frontend dependencies inside this folder |
| `make demo` / `make demo-reset` | Load the demo data, or reload the demo database |
| `make api` / `make web` | Start the backend and the frontend |
| `make test` | Backend and frontend tests. They make no model calls |
| `make lint` / `make typecheck` / `make format` | Style and type checks, and formatting |
| `make samples` | Rebuild the development sample PDFs |
| `make eval-dev` / `make eval-models` | Run evaluations on the development samples. These are paid model calls |
