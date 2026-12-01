# ELFMo Decision Lab

Compare **large RAG** with **adaptive RAG controlled by a Jev-style decision model**. Ask one question: the app retrieves evidence, expands the context until it is sufficient or a limit is reached, and compares answer-model context and total API cost.

The interface is in English. Live calls use **OpenAI Decisions with GPT-6 Luna** for sufficiency checks and **OpenAI Responses** for answers. This implements the Jev pattern; it does not call TypeSafe Jev.

## Source and document access

[Public source repository](https://github.com/marcoscobo/elfmo-decision-lab).

The document index is **private and excluded from Git**, together with PDFs, the corpus manifest, credentials and build output. It is encrypted before upload and included separately in the protected Vercel deployment. Access to that app requires Vercel Authentication. Public code updates do not automatically upload the private corpus.

A fresh clone contains the application and comparison tests. To query documents, supply an authorised index or build one from your own PDFs. Missing corpus files return a visible unavailable-index message; the app does not fabricate search results.

## Run locally

Requires Node.js 22, or Docker. With an authorised index at `data/rag-index.json.gz`:

```sh
npm ci
npm run dev
```

Or:

```sh
docker compose up --build -d
```

Open http://localhost:3000. The Docker image bundles the local index and does not need the original PDFs at runtime. Stop it with `docker compose down`.

To build an index, install Poppler (`pdftotext` and `pdfinfo`) and run:

```sh
python3 scripts/build_rag.py /path/to/authorised-pdfs --output data
```

Indexing is local and makes no AI calls. Physical PDF pages are split into passages of at most 2,200 characters with 360-character overlap. The immutable BM25 index includes passage text and filename terms. No embedding or search API is required. Citations retain filename, PDF page and passage ID; printed page numbers may differ.

The private installation was prepared with **88 PDFs, 19,873 pages and 24,774 passages**. Its nine example questions include eight answerable cases and one unsupported control. One example combines evidence from two manuals. Expected source pages are shown for review and retrieval testing; expected answers or page labels are never supplied to models. If you replace the corpus, adapt the examples and integration assertions to your documents.

## Comparison protocol

Both paths share the question, ranked passage pool, index revision, maximum N, context-token budget, answer model, instructions and output limit. They generate independent answers. **N counts passages, not documents.**

| Path | Retrieval and generation |
|---|---|
| Large RAG | Generate once with all retrieved passages up to maximum N or the shared token budget. |
| Adaptive RAG + decisions | Start with N=2. Check sufficiency and relevance with Decisions. If both scores meet the threshold, generate with that context. Otherwise double N: 2 → 4 → 8 → 16 → 32 → 64. |

Adaptive retrieval stops at sufficient evidence, maximum N, the token budget or the end of ranked results. If the last context is insufficient, it returns no adaptive answer. No matches means no model calls. Provider errors never approve evidence; usage is marked incomplete when it cannot be fully reported.

Defaults: N=2 to 64, 32,000 estimated context tokens, 80% threshold, GPT-6 Sol answers. Settings allow up to N=128 and 60,000 context tokens, or GPT-6 Luna for both answers. Each comparison has a 250-second app deadline within a 300-second Vercel function limit, with no automatic retries.

## Use the app

1. **Retrieval preview:** real local document search without a key. Inspect passages and possible expansion steps with input-cost estimates. It does not simulate model decisions, answers, stopping points, latency or observed savings.
2. **OpenAI connection:** enter your key. `Use key in this tab` makes no call. `Test access` makes two small billable calls with a fictional connection-test passage.
3. **Live comparison:** run a question or `Run 9-question suite`. The suite runs questions sequentially with the current settings; each A/B comparison runs its paths independently.
4. Review answers and cited passages, inspect context and the cost ledger, rate answer quality and export JSON.

## Measurements

- **RAG context tokens:** local `o200k_base` estimates, including passage headers and separators.
- **Inference usage:** input/output tokens reported by the provider, including question, instructions and request overhead. These drive costs.
- **Large path cost:** one answer generation.
- **Adaptive path cost:** every decision check, including repeated context, plus final generation if called.
- **A/B run cost:** sum of both paths.

Context reduction is shown only when both answer models were called. A cheaper abstention does not establish equivalent answer quality. Cost reduction may be negative. Incomplete runs are excluded from session cost totals. Mixed settings or models make session aggregates descriptive, not a controlled benchmark.

Prompt caching is disabled using explicit mode without breakpoints so one branch does not subsidise the other. Any reported cache reads/writes are priced separately. Costs are Standard USD list-rate estimates, not an invoice, and exclude hosting resources. Preview estimates exclude output and some request overhead.

Pricing snapshot verified on **2026-12-01**, per million tokens:

| Service | Input | Output | Cache read | Cache write |
|---|---:|---:|---:|---:|
| GPT-6 Sol Responses | $2 | $10 | $0.20 | $2.50 |
| GPT-6 Luna Responses | $0.10 | $0.50 | $0.01 | $0.125 |
| GPT-6 Luna Decisions | $0.10 | Not billed | $0.01 | $0.125 |

Sources: [OpenAI Pricing](https://developers.openai.com/api/docs/pricing), [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions#pricing-and-availability).

The code checks that citation IDs exist in the selected context. It does not prove that every claim is supported. Review correctness and completeness before claiming useful savings. BM25 can miss paraphrases or scanned PDF text; increasing N cannot recover information missing from the index. The app does not operate equipment.

## Keys and results

Your API key stays in browser memory and is sent to the app server for OpenAI requests. It is not stored in cookies, browser storage, files, logs or exports. Reloading or removing it clears it. Live questions and retrieved passages are sent to OpenAI; Responses uses `store: false`, and provider data policies still apply.

Results stay in this tab. JSON exports contain questions, evidence, settings, usage, costs and human reviews, never the key. Treat exports as document content. Cancelling cannot undo provider calls already received, and usage may be incomplete.

## Vercel deployment

Next.js 16 App Router, Node.js 22 and standalone Docker output. The same source runs natively on Vercel; no container service or vector database is needed. The index is included in file tracing for `/api/compare` and `/api/corpus`.

Deployment requires a Vercel project with **Vercel Authentication enabled before the private index is uploaded**. Only deploy the corpus to that protected project. Run `npm run corpus:encrypt -- /secure/path/outside-the-repository/corpus-key` to create `data/rag-index.enc` using AES-256-GCM. Keep the key file outside the repository and deployment. Set its value as the server-only Vercel Secret `RAG_INDEX_KEY`, scoped to the deployment environment. Upload only the encrypted corpus file; do not upload `rag-index.json.gz`. On Vercel the server requires encryption and does not fall back to plaintext. The index remains outside Git. Source commit and corpus revision are recorded independently in deployment metadata. Automatic Git-only deployment is intentionally not configured: the public repository has no corpus.

The Docker container uses a non-root user and a read-only filesystem, with port bound to `127.0.0.1:3000` by Compose. The index is immutable at runtime.

## Verification

```sh
npm test
npm run typecheck
npm run build
```

Sixteen comparison/provider tests run without private documents or paid API calls. Two corpus integration tests run when the private index is present; otherwise they are explicitly skipped. All 18 comparison and retrieval tests passed against the prepared private corpus. Additional encryption tests cover round-tripping, wrong keys and tampering.

Coverage includes expansion and stop conditions, budgets, exhaustion, independent contexts and generations, cumulative decision costs, negative savings, abstention, missing citations, failures/refusals, provider contracts using a substituted transport, and source-page retrieval for every answerable example.

A real benchmark of sufficiency, answer quality and savings requires the user's API key in the app. No provider measurement is presented without running real calls.
