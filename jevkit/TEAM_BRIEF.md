# jevkit: team brief

*ELFMo hackathon, Topic 2 (evals and agents). Status as of 2 December 2026.*

## The idea in one paragraph

Agents that read documents need checking, and checking every answer with a big LLM or a person
is slow and expensive. **Jev** (TypeSafe's decision model on OpenRouter) cannot write text, but it
answers typed questions (yes/no, multiple choice, a rating, a box on a page) in about half a second
for a few hundredths of a cent, and it says how sure it is. We use it two ways:

1. **As a reader**: answer questions about construction drawings directly (it reads the page text
   and the page image).
2. **As a judge**: grade other agents' answers without an answer key, and send only the answers it
   is unsure about to a person or a bigger model.

`jevkit` is the toolkit that does both, with a web app, a command line, an HTTP API, and hooks
into Inspect AI and MLflow.

## What we have

| Piece | What it does | Where |
|---|---|---|
| Web app | Point at a folder or upload files, pick a question type, ask; see the answer, Jev's certainty and the evidence page | `jevkit serve`, then http://127.0.0.1:8765 |
| Command line | `ask`, `eval` (score a question set), `bench` (Jev vs LLMs), `judge` (grade an agent's answer), `key` | `jevkit --help` |
| Python library | Engine (finds the right pages, then asks Jev), judge, eval runner, benchmark | `src/jevkit/` |
| HTTP API | The same, as JSON, for plugging into other systems | `docs/http-api.md` |
| Inspect AI | Jev as a scorer for Inspect evals | `docs/integrations.md` |
| MLflow | Log eval runs (metrics plus the report); Jev as a scorer in `mlflow.genai.evaluate` | `docs/integrations.md` |
| Question sets | 657 questions with checked answer keys over 6 structural drawing sets (details below) | `datasets/` |
| Benchmark | Jev and any OpenRouter LLM on the same pages and options, plus Jev grading their answers; spending cap; HTML report | `docs/benchmark.md`, `reports/` |

Quality: 860+ automated tests (no API calls), lint and type checks clean. The benchmark code was
reviewed by three independent reviewers plus a skeptic who reproduced each finding; all 20
confirmed findings are fixed, each with a regression test.

### Question sets

* **R_Y001** (15-page drawing set, `datasets/r_y001_*.json`): 202 questions, hand-checked. The
  retrieval and prompts were tuned on this set, so treat its scores as optimistic.
* **datasets/bench/** (5 drawing sets jevkit was never tuned on, 455 questions): Pihlajarinne 12,
  Kuusimetsä 4B and 4C (near-copies for sister buildings, good for confusion tests),
  Kuusimetsäntien 4 BC, and a parking facility. Written by one agent per document from the page
  image and text, each with a quoted piece of evidence, then answered blind by a second agent;
  only questions where both agreed were kept. Mix: 215 multiple choice, 200 yes/no, 40 locate;
  levels lookup, reasoning, layer order, rules, "not stated", image-only and trap questions.

## What we found so far

All numbers below: each question asked on its own page (text layer plus page image), the same
material and options for every system. Full report: `reports/bench_frontier.html`.

**Jev vs frontier LLMs on the same 632 questions** (6 drawing sets):

| | Accuracy (95% interval) | Choice (340) | Yes/no (248) | Locate (44) | Wrong but sure (≥ 90%) | Cost / question | Median time per page |
|---|---|---|---|---|---|---|---|
| **Jev** | 94.5% (92.4–96.0) | 98.2% | 98.8% | 40.9% | 2 | $0.00003 | 0.5 s |
| GPT-6.2 Sol | 99.7% (98.9–99.9) | 99.4% | 100% | 100% | 2 | $0.0011 (40× Jev) | 2.8 s |
| Claude Opus 5.5 | 94.6% (92.6–96.1) | 99.7% | 100% | 25.0% | 0 | $0.0027 (95× Jev) | 3.9 s |

**Jev as a judge, without the answer key** (it sees the page and one proposed answer):

| Answers graded | n | Accuracy | Wrong ones failed or sent to review | Wrong passed while sure | Right failed while sure |
|---|---|---|---|---|---|
| The correct answer | 588 | 98.5% | – | – | 1 |
| A wrong option | 588 | 96.6% | 99.5% | 3 | – |
| The frontier LLMs' answers | 1176 | 98.1% | (too few wrong ones to say) | 2 | 4 |

**Statistics run: Jev grading cheap LLMs, three runs each** (`reports/bench_judge.html`).
Qwen 3.7 Flash, GPT-6 Luna and Claude Haiku 5.5 each answered the questions of 48 pages three
times (9 runs, 2,135 multiple-choice and yes/no answers graded); Jev graded every answer seeing
only the page, never the key:

| Jev as a filter on 2,135 LLM answers | |
|---|---|
| Wrong answers before filtering | 97 (4.5%) |
| Accepted by Jev (sure pass) | 1,764 (82.6%), of which **6 wrong = 0.34%** (13× fewer errors) |
| Sent to review (unsure) | 341 (16.0%) |
| Rejected (sure fail) | 30 (1.4%), of which 6 were actually right |
| Real LLM errors caught (failed or sent to review) | 93.8% (95% interval 87–97%); GPT-6 Luna's 40 errors: all caught |
| Same verdict when the same answer is graded again | 99.98% of 4,153 pairs |
| Cost of grading | about $0.00001 per answer |

| Cheap LLM (3 runs) | Accuracy per run | Same answer in all 3 runs | Jev on the same questions | Cost vs Jev |
|---|---|---|---|---|
| Qwen 3.7 Flash | 96.7%, 96.1%, 97.2% | 97.8% | 96.1–96.7% | 2.2×, and 17 s per page |
| GPT-6 Luna | 93.8%, 94.5%, 94.5% | 89.7% | 94.1% | 1.2× |
| Claude Haiku 5.5 | 90.0%, 92.1%, 92.4% | 86.2% | 94.1% | 3.0× |

Qwen reasons at length even at low effort, so about 110 of its 290 answers per run were cut off
at the output limit (counted as missing, not wrong; the limit is raised for future runs).

**Outside check: TriviaQA misinformation labels** (`qa_dataset.csv`, 453 answers from Gemma 4
31B, each labelled by GPT-5.6 Sol as containing misinformation or not; 118 do). Jev saw the
question, the reference answers and Gemma's answer, never the label:

| How Jev was asked | AUROC | Agrees with label | Misinformation caught | False alarms | Agrees when sure |
|---|---|---|---|---|---|
| "Any factual error, in the answer or its added details?" | 0.953 | 91.6% | 97 / 118 | 17 / 335 | 98.8% (56% of rows) |
| "Same answer as the reference?" | 0.846 | 85.4% | 81 / 118 | 29 / 335 | 90.3% (52% of rows) |

906 Jev requests, $0.017. Wording the question to match the label definition matters (a right
answer with a wrong added detail counts as misinformation in this dataset).

What this means:

* **Jev as a judge works**: as a filter in front of cheap LLMs it lets through about one wrong
  answer in 300 while accepting more than 4 in 5 answers automatically, and its verdicts are
  essentially deterministic. That is the Topic 2 story with numbers behind it.
* **Facts read from a page** (values, classes, layer order, rules, "is it stated at all",
  multiple choice and yes/no: 588 questions): Jev 98.5%, the frontier models 99.5–99.8%, at
  1–3% of their cost and 5–7× the speed. Jev is rarely wrong while saying it is sure (2 of 632).
  That makes "Jev answers or grades, people review only the unsure ones" a realistic pipeline.
* **Locate** (draw a box around something on a dense A3 sheet) is Jev's weak spot: 41% right, and
  it knows it (certainty mostly under 40%, so these are always flagged). Opus is worse (25%);
  GPT-6.2 Sol got all 44. Giving Jev the image alone instead of text plus image made no real
  difference (tested). Route locate questions to an LLM, or crop the page first.
* **Answer keys**: the benchmark lists every question where the systems agree against the key and
  every sure Jev verdict that contradicts it. 10 such verdicts came up; in several, both frontier
  models agree with Jev (e.g. `r_y001_hard` H14 "tiled wall DnT,w": all say 44 dB, the key says
  "not stated"; `ry002` P40 "30 mm tile"), so the key itself needs a second look. Fixing these
  would raise every system's score slightly.

Cost of everything above: about $2.70 of OpenRouter credit (Jev's share, answering and grading:
about $0.10).

## Team 1 in the pipeline: Jev grades the pipeline's answers

In our collaboration flow, Victor's golden dataset and Marco's simulation outputs (questions,
answers, sources) both come to Team 1. The web app's **Grade answers** mode takes the two files
and grades every pipeline answer against its golden answer live, so the RAG pipeline stays
separate from the evaluation. Per answer: Jev's probability that it is truthful (nothing in it
contradicts the golden answer) and complete (it gives the golden answer's main facts), a verdict
(pass / review / fail) and a reason; downloadable as Excel or CSV. The golden dataset is in
`datasets/golden/golden_dataset_granlund.xlsx` (59 questions, six drawing sets);
`datasets/golden/sample_pipeline_outputs.csv` is a stand-in for Marco's file (Mistral Small
answers) to rehearse the demo: 56 outputs graded in about 3 seconds for $0.0013.

The idea behind it: run a smaller model that may process EU data (EU-hosted or local), and let
Jev check its answers, so frontier models outside the EU are not needed. For a real deployment
both the answering model and Jev must run where the data may go; in these tests both were
reached through OpenRouter.

## How to run it

```bash
cd jevkit
uv pip install -e ".[web,dev]"        # once; ".[mlflow]" / ".[inspect]" for the integrations
.venv/bin/jevkit key                  # shows which key is used (masked) and the credit left
.venv/bin/jevkit serve                # web app on http://127.0.0.1:8765
.venv/bin/jevkit eval datasets/r_y001_independent.json
.venv/bin/jevkit bench datasets/bench/*.json --llm openai/gpt-6.2-sol --max-cost 0.50 \
    --out reports/my_bench.json --html reports/my_bench.html
```

The OpenRouter key goes in `k.txt` next to the project (or `OPENROUTER_API_KEY`). With several
keys in the file, the last one is used. Never commit or paste the key; jevkit never prints it.
Every benchmark run has a spending cap (`--max-cost`, never above the credit left), and
`--resume` continues a saved run after a top-up instead of starting over.

## What we plan to do next

Ordered by value for the demo; owners to be agreed.

1. **Demo story** (half a day): web app on a drawing set → ask a question → show the evidence
   page and certainty → show the benchmark report: "same accuracy class as a frontier LLM on
   facts, 1% of the cost, and it knows when it does not know".
2. **Judge pipeline demo**: an agent (any LLM) answers drawing questions; Jev grades every answer;
   only unsure ones go to review. The statistics run already gives the numbers (83% accepted,
   16% reviewed, 0.34% errors left); the demo shows it live.
3. **MLflow for benchmark runs**: log each `jevkit bench` run (accuracy, calibration, cost,
   judge numbers, the HTML report) next to the eval runs. Small change; the eval logging exists.
4. **Whole-collection test**: today's benchmark gives every system the right page. Next: Jev's
   own page finding vs an LLM given the whole PDF (closer to real use; `jevkit eval` already runs
   Jev this way).
5. **Locate**: try cropping the page into tiles before asking Jev for a box, or route locate
   questions to an LLM when Jev is unsure.
6. **More documents**: the CIC industrial-network manuals (81 PDFs) as a second domain.

## Open questions for the team

* Which use case do we pitch first: Jev as a reader of drawings, or Jev as a cheap judge of other
  agents? (The numbers support both; the judge story fits Topic 2 more directly.)
* Which LLM do we name as the comparison in the pitch (GPT-6.2 Sol is the most accurate, Opus 5.5
  the closest to our manual tests)?
* Do we have permission to show the Granlund drawings in a public demo?

## Where things are

```
jevkit/
  README.md           setup and usage        TEAM_BRIEF.md   this file
  docs/               architecture, HTTP API, integrations (Inspect AI, MLflow), benchmark
  src/jevkit/         the package (engine, judge, evals, bench, web server, CLI)
  datasets/           question sets; datasets/docs/ holds the 5 benchmark drawing sets
  reports/            eval and benchmark reports (JSON, and HTML pages you can open directly)
  tests/              automated tests (pytest; no API calls unless run with -m live)
```

Credit: the first key has about $0.18 left; the second key ($5) paid for the full runs and has
about $2.60 left.
