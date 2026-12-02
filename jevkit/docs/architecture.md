# Architecture

jevkit is a small Python package with one job: turn questions about documents (or about
another agent's output) into requests for TypeSafe Jev, and turn Jev's typed answers into
something a person or a program can act on. Everything else (CLI, web app, Inspect AI, MLflow)
is a thin client of the same core.

```
                    ┌────────────────────────── clients ──────────────────────────┐
                    │  web app (server/)   CLI (cli.py)   Inspect AI   MLflow      │
                    └──────────┬───────────────┬──────────────┬───────────┬───────┘
                               │               │              │           │
                         ┌─────▼─────┐   ┌─────▼─────┐   ┌────▼────┐ ┌────▼────┐
                         │  engine   │   │   evals   │   │  judge  │ │ (your   │
                         │ ask(...)  │   │ run_eval  │   │ grade / │ │  code)  │
                         └──┬─────┬──┘   └─────┬─────┘   │ rubric  │ └────┬────┘
                            │     │            │         └────┬────┘      │
              ┌─────────────▼┐  ┌─▼────────────▼──────────────▼───────────▼──┐
              │ collection + │  │ client: JevClient (retries, concurrency,    │
              │ documents +  │  │ usage, key re-read per request)             │
              │ retrieval    │  └──────────────────────┬──────────────────────┘
              └──────────────┘                         │ HTTPS
                                          OpenRouter /api/alpha/decisions (Jev)
```

## Modules

| Module | Responsibility | Depends on |
|---|---|---|
| `config` | `Settings` (env overrides), API key lookup (env, `k.txt` / `.openrouter_key`, re-read every request) | – |
| `errors` | One exception family with user-readable messages and HTTP status codes | – |
| `questions` | `Question` (yesno, choice, scale, locate), `Answer`, wire format, answer parsing | pydantic |
| `client` | `JevClient`: async HTTP, retries with backoff, concurrency limit, usage/cost accounting, `key_info` | httpx |
| `documents` | Load PDF/image/text files into `Page`s; layout-preserving text; page rendering | pypdfium2, Pillow, optional poppler |
| `collection` | A loaded set of documents, keyword index, image cache; registry for the server | documents, retrieval |
| `retrieval` | BM25 keywords, identifier matching, Jev relevance, combined ranking | client (types only) |
| `engine` | `Engine.ask`: scope decision, page finding, reading mode, follow-up attempts, result | all of the above |
| `evals` | Question-set formats, scoring (incl. locate boxes), system/oracle runs, metrics | engine |
| `judge` | Grade another agent's answer, check claims, rubrics, tool-call checks | client, engine |
| `bench` | Jev vs LLMs on the same pages and options; Jev grading the LLMs without the key; spending cap; metrics (accuracy, calibration, cost, speed) | evals, client, httpx |
| `bench_report` | Self-contained HTML page for a benchmark report | bench |
| `integrations` | Inspect AI scorer, MLflow logging/scorer (optional extras, imported lazily) | judge, evals |
| `server` | FastAPI JSON API + the single-page UI (optional extra `web`); path loading opt-in, Origin and Host checks | engine |
| `cli` | `jevkit ask / eval / bench / judge / serve / key` | everything |

The core (`config` … `engine`) has four runtime dependencies (httpx, pydantic, pypdfium2,
Pillow) and no web framework, so it can be embedded anywhere.

## How a question is answered

`Engine.ask(collection, question, AskOptions(mode, scope, page_ids))`:

1. **Scope.** With `scope="auto"`, Jev itself is asked (on the question text alone) whether
   the question is about the collection as a whole: counting, listing, ranking or comparing
   across pages. If yes and the collection's text fits (`max_whole_chars`, default 150k
   characters), all page texts go into one request. Otherwise the best page(s) are used.
2. **Candidates.** Pages are ranked by BM25 keywords and by *identifier match*: tokens that mix
   letters and digits (`AP3`, `US1`, `IE2000`) and appear on few pages. Up to
   `max_candidates` pages with text, plus up to `max_image_candidates` pages without a text
   layer (keywords cannot rank those), become candidates; a note says when some were skipped.
3. **Relevance.** Each candidate is checked by Jev in parallel ("does this page contain the
   information needed …?"). Image-only pages are checked from a low-resolution render.
4. **Ranking.** Reciprocal rank of relevance + reciprocal rank of keywords + identifier match.
5. **Answer.** The top page is read as text + image (`mode="auto"`), text only or image only.
   If the answer is unsure or "not stated", the next page is tried (up to `max_attempts`,
   skipping pages with low relevance and no identifier match). The clearest answer wins.
6. **Result.** `AskResult` carries the answer, the evidence pages, every attempt and the
   ranked candidates, notes, total usage (requests, tokens, USD) and wall time, and
   `needs_review` when the answer is below the sure threshold.

Cost for a question over a 15-page set (`reports/system_independent.json`): about 15 requests
(at most 18), $0.0006 and 4 seconds (median; 1–7 s). One request with text costs about
$0.00004–0.0001; page images cost more.

## Decisions and the measurements behind them

All numbers come from the R_Y001 structural drawing set (15 pages, shipped as
`tests/fixtures/r_y001.pdf`) and the 202 questions in `datasets/` (87 basic, 48 hard,
67 independent). Re-run them with `jevkit eval datasets/<set>.json` (add `--oracle` to give
Jev the right page, as in `reports/oracle_*.json`); the sets name the PDF, so no `--docs` is
needed.

| Decision | Evidence |
|---|---|
| Report `certainty` everywhere and flag below 0.9 | Across 250+ graded answers, every answer at certainty ≥ 0.9 was correct; all errors were below it. |
| Default reading mode is text **and** image | Layer thicknesses, dimensions, dB and EI values in these drawings exist only as graphics (absent from the text layer). Reading both answered all 11 image-only questions; text-only answered "not stated". |
| Choice questions get a "Not stated" option by default | Without it, Jev picked a plausible but absent value in 1 of 7 controls (p 0.62). |
| Identifier match in ranking | Keywords alone found the right page for 48 of 55 self-contained questions, Jev relevance 51, combined with identifier match 55. |
| Stricter whole-collection prompt | The first wording sent 18 of 67 single-item questions to whole-collection reading (scope right for 49); the current wording gets 66 of 67. |
| `pdftotext -layout` when available, rebuilt layout otherwise | pdfium's raw text separates labels from values ("FIRE RESISTANCE:" far from "R30") and scrambles layer numbers; layout order matters for "which layer is above…" questions. |
| Pinned model `typesafe/jev-1.14-20261014` | Reproducible results; `~typesafe/jev-latest` follows updates (set `JEVKIT_MODEL`). |
| Images capped at 1568 px (longest side) | Jev rejects larger images ("Invalid image dimensions"). Reading accuracy was the same from 70 dpi up; it degrades at 50 dpi. |

End-to-end result (system mode, 67 independent questions): 66 correct, right page found for
66, no confidently wrong answers. With the right page given (oracle mode): 86/87, 46/48 and
66/67 on the basic, hard and independent sets, again with no confidently wrong answers. Known weak spots: "directly above/below" wording, and
counting across many pages (Jev is then usually unsure, which the review flag catches).

## Jev API notes (learned by probing; not officially documented here)

* Endpoint `POST https://openrouter.ai/api/alpha/decisions`, body
  `{"model", "state", "questions"}`; `questions` is an object keyed by name.
* Question types: `noul` (needs `instructions`), `choice` (`criteria`: object key→description),
  `score` (`criteria`: list of levels), `box` (`instructions`).
* `state` may be a string, a JSON object, or a list mixing `{"type":"text"}` and
  `{"type":"image_url"}` parts.
* 25 questions in one request worked; 10 parallel requests worked.
* Jev reads images as pixels (a blank page and a full drawing of the same size cost the same
  tokens); it cannot transcribe text, only judge it.

## Extending

* **New question type or prompt:** `questions.py` (`Question.to_payload`, `parse_answer`).
* **New file type:** `documents.py` (`load_bytes`), returning `Page`s with text and
  `kind` (`pdf` / `image` / `text`); `render_page` if it has a picture.
* **Different retrieval:** replace `Engine._candidates`; it returns ranked `Candidate`s.
* **Another client:** use `Engine` / `Judge` directly, or call the HTTP API (`docs/http-api.md`).
