# jevkit

Ask [TypeSafe Jev](https://openrouter.ai/~typesafe/jev-latest) questions about a folder of
documents, and use Jev to judge other agents' outputs.

Jev is a "decisions model": it does not write text. It answers **yes/no**, **choice**,
**scale** and **locate** questions with probabilities, in about half a second, for about
$0.00004–0.0001 per request with text (requests with page images cost more). jevkit adds
what a team needs around it:

* **Finding the page.** Point it at a folder (PDF drawings and manuals, images, text). jevkit
  finds the page(s) that answer the question and reads the text and the page image together,
  because values in drawings often exist only as graphics.
* **Knowing when to trust it.** Every answer has a certainty. In our tests, every answer at
  0.9 or above was correct; below that, jevkit flags it for review.
* **Judging agents.** Grade another agent's answer against a reference or source material,
  check claims, run rubrics and tool-call checks, with Inspect AI and MLflow integrations.
* **Three ways in:** a web app, a CLI and a Python API, all on the same engine.

![The jevkit web app](docs/screenshot.png)

Team overview (what we have, results so far, next steps): [TEAM_BRIEF.md](TEAM_BRIEF.md).

## Install

Requires Python 3.11+. From this folder:

```bash
uv venv && uv pip install -e ".[web]"
```

Optional extras: `inspect` (Inspect AI scorer), `mlflow` (experiment logging), `dev` (tests).
Optional system tool: poppler's `pdftotext` (`brew install poppler`) gives the best text layout
for PDFs; without it jevkit rebuilds the layout itself.

**API key.** jevkit uses an OpenRouter key. Put it in a `k.txt` (or `.openrouter_key`) file in
this folder or a parent folder, set `OPENROUTER_API_KEY` (or `JEVKIT_API_KEY`), or point
`JEVKIT_KEY_FILE` at a file. The key is re-read on every request, so you can swap it without
restarting. It is never printed, and it is sent only to OpenRouter: pointing
`JEVKIT_DECISIONS_URL` anywhere else also needs `JEVKIT_ALLOW_CUSTOM_URL=1`.

## Data files

The drawings are client data from the hackathon, so they are not in git, and neither are the
question sets written from them or the reports that quote them. Ask Igor for them and put them
here (the tests that need them are skipped, with the reason, until they are in place):

| Path | What |
|---|---|
| `tests/fixtures/r_y001.pdf` | `R_Y001_RAKENNETYYPIT_EN.pdf` from the Granlund folder |
| `datasets/r_y001_*.json` | the 202 hand-checked R_Y001 questions |
| `datasets/bench/*.json` | the 455 benchmark questions on 5 more drawing sets |
| `datasets/docs/*.pdf` | those 5 drawing sets (`R_Y100_Rakennetyypit_EN.pdf`, `RY001_EN.pdf`, `RY002_EN.pdf`, `RY003_EN.pdf`, `R00Y6000_EN.pdf`) |
| `reports/` | benchmark and eval reports (JSON and HTML) |

The benchmark results are summarised in [TEAM_BRIEF.md](TEAM_BRIEF.md).

## Use it

### Web app

```bash
.venv/bin/jevkit serve
```

Opens `http://localhost:8765`. Type a folder path or drop files, pick the question type
(Yes / No, Choice, Scale, Locate), type the question and press Return. You get the answer,
how sure Jev is (with a "Check this" flag below 0.9), the page it came from (click to open),
the cost and "How Jev got here".

### Grading pipeline answers (golden dataset)

In the web app, switch to **Grade answers**. Load the golden dataset (columns `question`,
`answer`) once, then drop the pipeline's outputs (CSV or Excel with `question`, `answer`,
`sources`). Jev pairs each output with its golden answer (by a `question_id` column if both
files have one, else by question text) and grades it live: the probability that the answer is
truthful (nothing contradicts the golden answer) and complete, and a verdict (pass, review,
fail). Download the result as Excel or CSV. One file with `question`, `answer` and
`generated_answer` columns works too. From the command line:

```bash
.venv/bin/jevkit grade pipeline_outputs.csv --golden golden_dataset.xlsx --out graded.xlsx
```

### Command line

```bash
.venv/bin/jevkit ask tests/fixtures/r_y001.pdf "Is the VS1 wall load-bearing?"
.venv/bin/jevkit ask tests/fixtures/r_y001.pdf "Which concrete class is used in the AP3 slab?" \
    --kind choice --options "C30/37 XC2 | C35/45 XC4 XF3 | C25/30"
.venv/bin/jevkit eval datasets/r_y001_independent.json      # accuracy, cost, per-level table
.venv/bin/jevkit bench datasets/bench/*.json --llm openai/gpt-6.2-sol --max-cost 0.50 \
    --html reports/bench.html                                # Jev vs an LLM, Jev as judge
.venv/bin/jevkit judge --question "What is 2+2?" --answer "5" --reference "4"
.venv/bin/jevkit key                                         # where the key is, credit left
```

`ask` takes a file or a folder (searched recursively). The question sets in `datasets/` name
their document, the 15-page drawing set that ships in `tests/fixtures/r_y001.pdf`, so `eval`
needs no `--docs`; pass `--docs PATH` to run a set against other material. `--json` prints
machine-readable output; `jevkit <command> --help` lists every option.

### Python

```python
import asyncio
from jevkit import Collection, Engine, JevClient, Question

async def main():
    docs = Collection.from_path("tests/fixtures/r_y001.pdf")   # a file or a folder
    async with JevClient() as jev:
        result = await Engine(jev).ask(docs, Question.choice(
            "Which concrete class is used in the AP3 slab?", ["C30/37 XC2", "C35/45 XC4 XF3"]))
    print(result.answer.label, result.answer.certainty, result.needs_review)
    print([(e.doc_name, e.page_number) for e in result.evidence])

asyncio.run(main())
```

Judging another agent's output:

```python
import asyncio
from jevkit import JevClient
from jevkit.judge import Judge

async def main():
    async with JevClient() as jev:
        verdict = await Judge(jev).grade_answer(
            "What fire class does the VS4 wall have?", "EI 60", reference="EI60")
    print(verdict.verdict, verdict.certainty, verdict.needs_review)

asyncio.run(main())
```

More in [docs/integrations.md](docs/integrations.md).

## How well it works

Measured on a 15-page structural drawing set (`datasets/`, 202 hand-checked questions:
87 basic, 48 hard, 67 independent):

| Run (latest, reports in `reports/`) | Result |
|---|---|
| Jev given the right page (oracle) | 86/87, 46/48, 66/67 on the three sets |
| Full system, finding the page itself (independent set) | 66/67 correct, right page 66/67 |
| Answers with certainty ≥ 0.9 | all correct, in every run (0 wrong-but-sure) |
| Agent-output judge benchmark (`tests/data/judge_cases.json`) | 24/24 |
| Cost and time per question (15 pages, full system) | about $0.0006 and 4 s (median; 1–7 s) |

Repeated runs vary by about one question either way. The independent set was written and
blind-checked by separate agents, so it was not tuned to the system.

Where it struggles: wording like "directly above/below" a layer, and counting across many
pages. In both cases Jev usually reports low certainty, so the review flag catches it.
Details and the reasoning behind each design choice: [docs/architecture.md](docs/architecture.md).

## Configuration

Environment variables (all optional):

| Variable | Default | Meaning |
|---|---|---|
| `OPENROUTER_API_KEY` | – | API key (`JEVKIT_API_KEY` works too); else a key file |
| `JEVKIT_KEY_FILE` | – | Path to a key file; else `k.txt` or `.openrouter_key` in the working folder, a parent of it, or next to the project |
| `JEVKIT_MODEL` | `typesafe/jev-1.14-20261014` | Pinned Jev version; `~typesafe/jev-latest` to follow updates |
| `JEVKIT_DECISIONS_URL` | `https://openrouter.ai/api/alpha/decisions` | Jev endpoint. The key is sent there, so a URL outside `https://openrouter.ai` is refused unless `JEVKIT_ALLOW_CUSTOM_URL=1` |
| `JEVKIT_ALLOW_CUSTOM_URL` | – | `1` lets jevkit send the key to a `JEVKIT_DECISIONS_URL` outside OpenRouter (a proxy or test server you trust) |
| `JEVKIT_TIMEOUT` | `60` | Seconds before one request times out |
| `JEVKIT_MAX_RETRIES` | `3` | Retries after rate limits, 5xx answers and network errors |
| `JEVKIT_SURE_THRESHOLD` | `0.9` | Certainty at which answers count as sure |
| `JEVKIT_CONCURRENCY` | `8` | Requests in flight at once |
| `JEVKIT_IMAGE_DPI` | `100` | Resolution of page images sent to Jev |
| `JEVKIT_TEXT_ENGINE` | `auto` | PDF text: `auto`, `poppler` or `pdfium` |
| `JEVKIT_MAX_CANDIDATES` | `24` | Pages with text checked for relevance per question |
| `JEVKIT_MAX_IMAGE_CANDIDATES` | `60` | Pages without a text layer (scans, photos) checked for relevance per question, on top of `JEVKIT_MAX_CANDIDATES` |

An invalid value (for example `JEVKIT_TIMEOUT=soon` or `JEVKIT_TEXT_ENGINE=Poppler`) stops
jevkit with a message naming the variable.

## Project layout

```
src/jevkit/
  config.py  errors.py  questions.py  client.py     core: settings, key, types, API client
  documents.py  collection.py  retrieval.py  engine.py   finding and answering
  judge.py  evals.py  integrations/                  judging agents, eval runs, Inspect, MLflow
  bench.py  bench_report.py                          Jev vs LLMs benchmark and its HTML report
  server/ (app.py, static/)  cli.py                  web app and command line
datasets/        verified question sets: R_Y001 (202) and bench/ (455 on 5 more drawing sets)
datasets/docs/   the 5 drawing sets the bench/ questions are about
reports/         latest eval reports (oracle runs of all three sets, system run)
docs/            architecture, HTTP API, integrations, benchmark
tests/           pytest suite (mocked; live tests with -m live); fixtures/r_y001.pdf
```

## Development

```bash
uv pip install -e ".[web,dev]"
.venv/bin/pytest -q                 # offline, mocked
.venv/bin/pytest -q -m live         # a few real API calls (costs < $0.01)
.venv/bin/ruff check src tests examples
.venv/bin/mypy src/jevkit
```

## Security notes

* `jevkit serve` listens on `127.0.0.1` by default. Loading folders by path (which lets the
  browser read any supported file on this computer) is turned on only when it listens on a
  loopback address (`127.0.0.1`, `localhost`, `::1`); with any other `--host` only uploads work.
* Path loading is opt-in everywhere else: `create_app()` builds the app with
  `allow_local_paths=False`. Pass `allow_local_paths=True` only for a server that no one else
  can reach. Without path loading the app does not check the `Host` header, so if you serve
  it yourself on a loopback address, add Starlette's `TrustedHostMiddleware` to keep
  DNS-rebinding pages from spending credit through it.
* The server refuses cross-origin `POST` and `DELETE` requests (an `Origin` that is not its
  own, or `Sec-Fetch-Site: cross-site`), so another web page cannot load files, delete them or
  spend credit through it. While path loading is on, it also refuses any `Host` other than
  `localhost`, `127.0.0.1` or `[::1]`, which blocks DNS-rebinding attacks.
* The API key is never logged, returned by the API, or included in error messages.
  `/api/status` says whether a key was found, but never returns the key or the key file's path.
* Uploaded files stay in memory, with two short-lived exceptions: when `pdftotext` is
  installed, PDF text is extracted from a temporary copy that is deleted right away, and the
  server spools each uploaded file over 1 MB to a temporary file while receiving it (deleted
  after the request). An upload that declares more than the size limit is refused before it
  is read.
