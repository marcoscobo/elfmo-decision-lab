# ELFMo Decision Lab

Compare **large RAG** with **adaptive RAG controlled by a Jev-style decision model**. Both methods search the same documents. The adaptive method starts with a small context, checks whether it contains enough evidence, generates a candidate answer, and checks its grounding, completeness and usefulness. A rejected candidate restarts the loop at a larger N.

The app, diagrams and reports are in English. Live RAG calls support **OpenAI, Anthropic and Google Gemini**, using each selected provider for both answer generation and evidence/answer checks. The RAG experiment implements the Jev pattern. The optional [Jevkit Python toolkit](jevkit/README.md) calls **TypeSafe Jev through OpenRouter** for typed document questions and judging other agents.

- [Source code](https://github.com/marcoscobo/elfmo-decision-lab)
- [Hosted installation](https://elfmo-decision-lab.vercel.app) — Vercel Authentication required; access to the project is needed.
- [ELFMoHub](https://github.com/ELFMo/ELFMoHub)

The hosted web app runs [runtime commit `437eb94`](https://github.com/marcoscobo/elfmo-decision-lab/commit/437eb94384f26278f98b97802f1d1322c807dc3f), deployed on **2026-12-02** with the Siemens expansion, answer-verification loop, multi-provider support, selectable golden evaluation and **HTML/CSV reports**. Its private corpus revision is `acb172c391b1fa69` (170 documents, 39,682 passages); its golden archive revision is `895c1d17c37556e9` (two selectable datasets, 194 questions). Vercel Authentication protects all deployments. Source publication and private-corpus deployments remain separate operations.

## Two experiments, one repository

| Component | Purpose | Run it | Credentials |
|---|---|---|---|
| Decision Lab web app | Compare fixed large RAG against adaptive retrieval, generation and answer verification; evaluate a selected private golden dataset | Docker below, or the protected hosted installation | OpenAI, Anthropic or Gemini key entered in the tab |
| [Jevkit](jevkit/README.md) | Typed decisions over document text/page images; local CLI, Python API, agent judge and page benchmarks | Optional local Python setup below | Separate OpenRouter key |

```mermaid
flowchart LR
  S[Authorised source documents] --> R[Decision Lab: local BM25 index]
  R --> AB[Large vs adaptive RAG]
  G[Separate golden references] --> J[Post-run reference judge]
  AB --> J
  J --> O[HTML and CSV reports]
  S --> K[Jevkit: text and page images]
  K --> T[TypeSafe Jev typed decisions]
  T --> B[Separate page benchmarks and judge reports]
```

The two benchmarks measure different tasks. Decision Lab compares retrieval and free-form answer generation. Jevkit's oracle-page benchmark compares typed answers when the relevant page is supplied. Their accuracy and savings are not interchangeable. Jevkit is not connected to the public web API or deployed to Vercel; its single-user server has no account authentication. Keep it on loopback. Neither component ships source documents, private references or API keys.

For the optional toolkit, install Python 3.11+ and use the same authorised **source-only** dataset folder or a chosen document. Keep evaluation references separate from the folder being searched:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install './jevkit[web,dev]'
# Set JEVKIT_KEY_FILE to a key file outside this checkout,
# or set OPENROUTER_API_KEY using your normal secret-management mechanism.
.venv/bin/jevkit ask /absolute/path/to/source-documents "Is a maintenance interval stated?"
.venv/bin/jevkit serve --host 127.0.0.1
```

Open the toolkit at [localhost:8765](http://localhost:8765). Its key is separate from the provider key entered in Decision Lab. Use `.venv/bin/jevkit --help` for typed question options, judge and budgeted benchmark commands. Stop the local toolkit with Ctrl+C. Offline tests for both components run in the same GitHub verification workflow.

## Start with your consortium datasets

Requires Docker Desktop (or Docker Engine with Compose v2). No host Python, Node.js, database, embedding service or prebuilt index is needed.

```sh
git clone https://github.com/marcoscobo/elfmo-decision-lab.git
cd elfmo-decision-lab
DATASETS_PATH="/absolute/path/to/consortium-datasets" docker compose up --build -d
```

Open [localhost:3000](http://localhost:3000) when indexing finishes. Follow startup progress with `docker compose logs -f`. Initial indexing may take several minutes. It runs locally and makes **no AI calls**.

To save the path instead of setting it on each command:

```sh
cp .env.example .env
# Set DATASETS_PATH in .env to the absolute path of your datasets folder.
docker compose up --build -d
```

For Windows, use a Docker Desktop shared directory such as `C:/datasets/consortium`. Quote paths containing spaces in `.env`. Keep the datasets folder **outside this Git checkout**. The folder must already exist and be readable. You can point to the whole consortium folder or a smaller authorised subset.

At startup the container:

1. Mounts that folder read-only at `/datasets`.
2. Finds supported sources and excludes evaluation-only material.
3. Builds the local index into the private `rag-index` Docker volume, or reuses it if the source inventory and builder configuration match.
4. Starts the web app only after the index is ready.

An API key is **not** required to start or preview retrieval. Select a provider in **AI connection** and enter its key for live comparisons. The key must have access to the listed answer and decision services. Switching provider removes the current key before any request can be sent. The key stays in browser memory and is cleared by reloading. `Use key in this tab` makes no call; `Test access` makes two small billable calls with fictional test data.

```sh
# Stop the app; preserve the generated index.
docker compose down
# After adding/changing datasets or changing DATASETS_PATH, recheck/rebuild at startup.
docker compose up --build -d
# Optional: delete this project's generated index and force a fresh build next time.
docker compose down --volumes
```

If you supplied the path only in your shell, prefix subsequent Compose commands with the same `DATASETS_PATH=...` assignment. Using `.env` avoids repeating it. The external datasets folder stays outside Git. `.env`, keys, generated indexes, PDFs and solver files are ignored. Markdown/JSON datasets placed under an arbitrary folder inside the checkout are not automatically ignored; use the external path shown above. The Docker build context excludes datasets and indexes; document content is **not baked into the image**. The app binds to `127.0.0.1:3000`, runs as a non-root user and has a read-only filesystem apart from its index volume and temporary directory.

## Supported AI providers

| Provider | Answer models | Decision / evaluation model | Implementation |
|---|---|---|---|
| OpenAI | `gpt-6-sol`, `gpt-6-luna` | `gpt-6-luna` | Native Decisions API for checks; Responses for answers. |
| Anthropic | `claude-sonnet-5-5`, `claude-haiku-5-5` | `claude-haiku-5-5` | Messages API with structured JSON: **LLM judge**, not a dedicated discriminative decision endpoint. Its generated scores are not calibrated probabilities and output tokens are billed. |
| Google Gemini | `gemini-3.8-flash` | `gemini-decision-1` | Native Gemini Decisions (`v1beta`) for checks; structured GenerateContent for answers. |

Use a **workspace-scoped Anthropic Developer API key**. Organization-scoped keys requiring a separate `anthropic-workspace-id` header are not supported by this key-only UI. Gemini requires a **Gemini Developer API / AI Studio key**; Vertex AI credentials are not interchangeable with that native Decisions endpoint. Model/service access, quotas and availability depend on the provider account.

The API key is never persisted, logged or exported. The server validates model/provider pairings and uses fixed official endpoints; there is no automatic cross-provider fallback. Viewing a historical run from another provider also clears the key. Both paths use the same answer model within a run. Native API shapes and usage differ: Anthropic cache counters are normalized into total input, and Gemini billed thoughts are included in output. The report retains the actual model IDs returned by each service.

A shared `o200k_base` estimate lets you compare the same RAG text; it is **not** the native Anthropic/Gemini tokenizer. Billing uses provider-reported usage. An 80% threshold does not have identical calibration across providers, and mixed-provider session totals are descriptive, not a provider leaderboard.

Official decision/evaluation references: [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions), [Claude classification](https://platform.claude.com/cookbook/capabilities-classification-guide), [Gemini Decisions](https://aistudio.google.com/docs/decisions-api).

## What gets indexed

Supported formats: **PDF, Markdown (`.md`), JSON, Nastran model decks (`.bdf`) and solver output (`.f06`)**. Files can be nested under the supplied folder. Symlinks are not followed. Image-only PDFs need OCR before indexing; this app does not perform OCR.

For the Siemens X1 benchmark, the permitted material is the README, aircraft description, baseline decks/results and case decks/results/analysis summaries. **Answer keys, golden results, evaluator folders and tools are excluded**, including when nested. Do not copy evaluation labels into an otherwise permitted source file. Example source references are for review/retrieval tests and are never injected into the model prompt.

The prepared consortium corpus contains **170 files: 88 PDFs and 82 Siemens text sources**, with **19,873 PDF pages**. Exact deduplication reduces 175,346 source chunks to **39,682 indexed passages**, preserving every original text-source location. These counts describe the local prepared corpus; a different dataset folder will produce its own counts and revision. The public repository contains no documents or index.

The included suite has **13 questions**: eight manual/building questions, four Siemens questions and one unsupported control. Examples are filtered to sources present in your index. Siemens examples cover units/axes, flutter scope, baseline mass/CG/modes, and checking an engineer summary against the solver's CYCLES/RADIANS columns.

## How retrieval works

The index is one compressed JSON file, `data/rag-index.json.gz`, plus a manifest. It contains passage text, source locations, document lengths and an inverted term index. Search runs locally with **BM25**, with no embedding or search API charges.

- PDFs: physical pages split into passages capped at 2,200 characters, with 360-character overlap. Citations keep filename, PDF page and passage ID; printed page numbers may differ.
- Text sources: content-defined boundaries of 8–32 lines, capped at 2,200 characters, with three lines of overlap. Fixed-width solver columns and indentation are preserved. Long lines are split while retaining their actual source line number.
- Identical text within the same format shares one passage body. All original source paths and inclusive line spans are retained in `sources`.
- A query naming `case_18`, for example, selects the matching provenance alias and excludes passages belonging only to other numbered cases. The evidence still includes general/baseline sources when relevant. Both comparison paths receive exactly the same resulting ranking.
- Query/document terms are Unicode-folded, with English/Spanish stopwords removed. Filename terms also contribute. The ranking is capped by maximum N and the shared token budget.

BM25 can miss paraphrases or text absent from extraction. A larger N cannot retrieve information that is missing from the index. This app produces research answers; it does not operate equipment.

## Comparison protocol: adaptive-rag-v3

**N counts ranked passages, not documents.** Both paths share the query, index revision, ranked pool, maximum N, context-token budget, answer model, generation instructions and output limit. They generate independent answers and never share a candidate answer.

```mermaid
flowchart TD
  Q[Question] --> R[Shared local BM25 ranking]
  R --> A[Large RAG: up to maximum N]
  A --> AG[Generate once]
  AG --> AR[Record answer and usage]
  R --> N[Adaptive: start at small N]
  N --> E{Evidence sufficient and relevant?}
  E -->|Yes| G[Generate candidate answer]
  G --> V{Grounded, complete, useful and valid citations?}
  V -->|Yes| P[Publish answer]
  E -->|No| L{Larger N available?}
  V -->|No| L
  L -->|Yes| D[Double N, capped at final limit]
  D --> E
  L -->|No| X[Abstain; retain rejected attempts]
```

Defaults: **N=2 → 4 → 8 → 16 → 32 → 64**, 32,000 estimated context tokens, 80% threshold and GPT-6 Sol answers. Settings allow maximum N=128, up to 60,000 context tokens and GPT-6 Luna answers.

Both sufficiency/relevance probabilities must meet the threshold before generation. The same threshold applies independently to grounding, completeness and usefulness after generation. Citation IDs must exist in the exact generation context and match the answer's inline citations. Low scores, an abstention or invalid citations restart the evidence gate at a **strictly larger N**. No candidate rejected at the final limit is published as an approved answer.

The loop stops at maximum N, the context budget or the end of ranked results. No matches means no model calls. Provider errors/refusals stop that path without approving an answer; the other path and completed ledgers are preserved. A comparison has a 250-second app deadline inside a 300-second Vercel function limit. Transport calls are not automatically retried. Cancellation cannot undo calls already received by the provider, so some usage may remain unreported.

## Run and download a report

1. Use **Retrieval preview** to inspect actual ranked passages and possible expansion steps without API calls. Preview cost estimates exclude answer verification, output and possible repeated generations; they are not measured savings.
2. Select OpenAI, Anthropic or Google Gemini in **AI connection**, enter its API key, and choose **Live comparison**.
3. Run one question or the available question suite. Suite questions run sequentially with the current settings.
4. Review the two answers, evidence gates and every answer attempt. Expand the passage drawers to see the text sent to each call.
5. In **Test results**, download the suite as HTML or CSV. Session and individual comparison exports are also available.

The standalone HTML report works offline and needs no external scripts, fonts or services. It includes:

- Suite identity, status, question count, timestamps, protocol, models, thresholds, limits and corpus revision.
- Every question and both methods' published answer or abstention/error.
- All evidence gates, candidate answers, rejected attempts and grounding/completeness/usefulness scores.
- The exact chunk sets used at each stage, with full content, IDs, filenames, PDF pages or text lines and retained provenance aliases.
- Input/output/cache token ledgers, generation/evidence/verification costs, cumulative generator context and final published context.
- Per-question and aggregate comparisons, human reviews and incomplete-usage caveats.

A cancelled or failed suite can export the comparisons already received and is explicitly marked partial. An in-flight request whose response never arrives cannot be reconstructed by the browser. Results and the last suite stay in tab memory; download before reloading. Reports contain dataset text, so treat them with the same access restrictions as the source documents. **API keys are never included in exports.**

CSV exports use **one question per row**, with both answers, settings, token/cost ledgers and completion status. The **last column** contains the complete used chunks, separated by semicolons and labelled by method, stage and attempt. CSV fields preserve commas, quotes and line breaks through standard quoting; text that could be interpreted as a spreadsheet formula is escaped. Import the file as UTF-8 comma-delimited CSV. Spreadsheet cell-size limits can truncate very large evidence cells; the HTML report retains the full navigable evidence.

## Evaluate a golden dataset

Put authorised evaluation files in a dedicated `Goldens` directory immediately inside `DATASETS_PATH`, then restart the container. A path pointing directly to `Goldens` is also supported for building the evaluation archive. Nested benchmark answer keys, such as a simulator's own `golden` folder, are not automatically imported as evaluation datasets.

```text
consortium-datasets/
  ...source documents...
  Goldens/
    building-evaluation.csv
    manual-evaluation.csv
```

CSV files need `question` and `answer` columns. JSON/JSONL support `question` and `answer` or `referenceAnswer`; JSON can be an array or `{ "name": "My evaluation", "questions": [...] }`. Existing `generated_answer` and `binary_label` columns are ignored: outputs and judgments are produced by the current run. Each valid file becomes a separately selectable dataset with stable IDs, its own revision and question count. Private golden files and generated archives must stay outside Git.

The container automatically builds `data/golden-datasets.json.gz` beside the RAG index. For development without Docker, run:

```sh
python3 scripts/build_golden.py /absolute/path/to/consortium-datasets --output data --ensure
```

In **Compare RAG**, the quick example suite remains available. Under **Golden dataset evaluation**, select a dataset, switch to **Live comparison**, and choose **Run selected golden dataset**. It uses the current provider, models, N limits, token budget and threshold. No manually entered question or reference is needed. The supplied building dataset initially contains 59 questions; additional files are discovered automatically.

For every golden question:

1. Run large and adaptive RAG normally. **Reference answers and evaluation labels never enter retrieval, generation, sufficiency checks or adaptive answer verification.** The RAG indexer excludes `Goldens`, `golden_datasets` and `golden-datasets` in addition to other evaluation folders.
2. After both methods finish, independently compare each published answer with the private reference using the selected decision service. Judge correctness, completeness and absence of contradictions. Equivalent wording is allowed; this is reference agreement, not exact string matching or independently proven accuracy.
3. Count up to two extra judging calls per question. Anthropic judge output is billable; native decision output is not. Keep evaluation tokens/cost separate from both RAG strategy ledgers and include them in the overall benchmark spend.
4. Show reference checks for both methods. **Quality-qualified savings** require both answers to pass all three criteria at the configured threshold with complete usage. A cheaper rejected answer does not count as equivalent savings.

In **Test results**, download the golden report as **HTML or CSV**. It includes the selected dataset/revision, every question and reference, both answers and criterion scores, all attempts, complete chunks, tokens, RAG costs, separate evaluation costs and quality-qualified savings. The CSV puts one evaluated question per row and the full semicolon-separated evidence in its last column. Original A/B answer-pair statistics in HTML are marked ungraded. Both formats contain private reference/source text; share them accordingly.

The suite runs sequentially. You may cancel and download received results as a partial report, including when no case completed. An in-flight response that never arrives cannot be reconstructed, so its usage may be missing. Keep the tab open and download before reloading or replacing the last golden run. Dataset revision changes stop further requests rather than silently mixing references.

On Vercel, supply **both encrypted files**, `data/rag-index.enc` and `data/golden-datasets.enc`, using the matching server-only `RAG_INDEX_KEY`. `npm run corpus:encrypt -- /secure/outside/path/corpus-key` encrypts both local archives when present. Never upload their `.json.gz` sources, manifest files, original evaluation files or key files. The golden catalog endpoint returns dataset metadata and questions without reference answers; references are returned only with completed golden evaluations and remain behind deployment authentication.

## Measuring the full cost

| Measurement | Definition |
|---|---|
| Cumulative generator RAG context | Local `o200k_base` estimate summed across **every** generation attempt, including rejected candidates. |
| Final context | Only the context supporting a published answer; zero for an abstention. |
| Provider usage | API-reported input/output/cache tokens, including question, instructions and request overhead. |
| Large path cost | One answer generation; zero decision calls. |
| Adaptive path cost | Every evidence gate + every candidate generation + every answer-verification call. |
| A/B run cost | Sum of both paths. |

Context and cost reduction percentages require both paths to publish an answer and both usage ledgers to be complete. Negative reduction means the adaptive method used more context or cost more. Session cost totals include fully reported abstentions and label them separately; mixed settings remain visible and are not a controlled benchmark. Model approval is an estimate, not proof of factual correctness: inspect evidence before claiming equivalent answer quality.

OpenAI prompt caching is disabled explicitly; Anthropic requests omit opt-in cache controls. Gemini answer generation can use automatic implicit caching, which cannot be uniformly disabled by this app. Any reported cache usage is priced separately and may affect the comparison. The app does not alter prompts with random nonces or route keys to another provider. Native decision APIs and LLM judges are recorded distinctly. Costs are Standard USD list-rate estimates, not an invoice, and exclude hosting/indexing resources.

Pricing snapshot dated **2026-12-02**, USD per million tokens:

| Service | Input | Output | Cache read | Cache write |
|---|---:|---:|---:|---:|
| GPT-6 Sol Responses | $2 | $10 | $0.20 | $2.50 |
| GPT-6 Luna Responses | $0.10 | $0.50 | $0.01 | $0.125 |
| GPT-6 Luna Decisions | $0.10 | Not billed | $0.01 | $0.125 |
| Claude Sonnet 5.5 | $2 | $10 | $0.10 | $2.50 |
| Claude Haiku 5.5 (answers or judge, ≤100k input) | $0.10 | $0.50 | $0.01 | $0.125 |
| Claude Haiku 5.5 (>100k input) | $0.50 | $2.50 | $0.05 | $0.625 |
| Gemini 3.8 Flash (through 2026-12-31) | $0.75 | $3.75 | $0.075 | — |
| Gemini 3.8 Flash (from 2027-01-01) | $1.50 | $7.50 | $0.15 | — |
| Gemini Decision 1 | $0.10 | Not billed | Not available | — |

Anthropic cache-write rates shown are the 5-minute tier; this app does not request cache writes. Gemini prices include billed thinking tokens; the announced January rate change is applied by request date. Provider free tiers, negotiated rates, taxes and explicit cache storage charges are not simulated.

Sources: [Anthropic models/pricing](https://platform.claude.com/docs/en/models/overview), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions#pricing-and-availability).

## Develop without Docker

Requires Node.js 22, Python 3.10+ and Poppler (`pdftotext`, `pdfinfo`). On macOS, install Poppler with `brew install poppler`; on Debian/Ubuntu, install `poppler-utils`.

```sh
npm ci
python3 scripts/build_rag.py /absolute/path/to/consortium-datasets --output data --ensure
python3 scripts/build_golden.py /absolute/path/to/consortium-datasets --output data --ensure
npm run dev
```

To force a rebuild, omit `--ensure`. The freshness check uses permitted source paths, sizes, modification times and the builder implementation/configuration; a stored size and SHA-256 also detect index corruption and trigger a rebuild. Documents are hashed into the corpus revision when building. Restart the app after rebuilding because each server process caches its loaded index. Source PDFs/text never need to be copied into this repository.

## Protected Vercel deployment

The same Next.js source runs natively on Vercel; Docker is for reproducible local startup. A Git-only deployment cannot retrieve private documents because the public repository has no corpus. The hosted installation is managed separately from source publication; check deployment metadata for its source commit/corpus revision.

1. Build the private RAG index and golden archive locally from the authorised dataset path.
2. Enable **Vercel Authentication for all deployments** on the target project before supplying any corpus.
3. Run `npm run corpus:encrypt -- /secure/path/outside-the-repository/corpus-key`. This creates `data/rag-index.enc` and `data/golden-datasets.enc` using AES-256-GCM and, if needed, a new key file outside the repository. Keep that key private.
4. Set the key's value as the server-only Vercel Secret `RAG_INDEX_KEY`, scoped to the target environment.
5. Deploy source and **only the two encrypted archives**, with the matching secret. Exclude plaintext indexes, manifests, PDFs, source text and key files from the upload. The archives are included in server file tracing for the comparison, corpus and golden API routes; they are not public assets. `.vercelignore` restricts the upload to application source, build configuration and those two encrypted files. Jevkit is local-only and excluded from this deployment.
6. Confirm anonymous access to the app and data routes is blocked before sharing the URL. Record the source commit and corpus revision separately.

On Vercel the server requires encryption and does not fall back to plaintext. The app has no raw-index download route. Standalone CDN/storage uploads have their own access policy; deployment authentication does not protect them automatically. Live calls send selected question/evidence only to the chosen provider. OpenAI Responses uses storage disabled; each provider's own data and retention policies still apply.

## Verification

```sh
npm test
python3 tests/indexer.test.py
python3 tests/golden_indexer.test.py
npm run typecheck
npm run build
# Optional toolkit, after installing its dev extra as above:
cd jevkit && ../.venv/bin/python -m pytest -q
```

GitHub Actions runs the web checks, verifies Docker startup using synthetic documents and runs the optional toolkit's offline tests in a separate job. Tests run without paid provider keys. They cover increasing-N retries after answer rejection, grounding/citation checks, independent branches, cumulative context and costs, provider failures/refusals/malformed output, source provenance, HTML escaping and offline report content, indexing exclusions/deduplication/line spans and freshness. Private-corpus integration tests run when an index is present; absent corpus files are explicitly skipped. Those tests use only examples whose sources exist in the selected corpus.

For the full Docker path, start with an empty index volume, supply `DATASETS_PATH`, inspect the startup logs, preview retrieval, then recreate the container to verify index reuse. A real benchmark of answer quality and savings requires entering a key for the selected provider in the app; substituted provider tests are not presented as live model measurements.
