# Product

<!-- impeccable:product-schema 1 -->

> Written from the user's brief without an interview: the user asked to proceed and said they had
> nothing more to share. Facts marked *(inferred)* are assumptions to confirm.

## Platform

web

## Stack

Delegated: Python package `jevkit` with a FastAPI server serving a single-page UI written in plain
HTML, CSS and JavaScript (no build step), so it runs anywhere Python runs and is easy to plug into
other systems. The UI is a thin client over a JSON API that other tools can call directly.

## Users

- A member of an ELFMo hackathon team (industry + research partners: Granlund, Siemens, CIC, Konecta,
  F-Secure, University of Helsinki and others) who wants to ask quick, checkable questions about a
  folder of documents, such as structural drawing sheets or equipment manuals, and see how sure
  the answer is.
- Developers on the same team who will integrate the same engine into an agent-evaluation pipeline
  *(inferred from the brief: "evaluate the output of other agents with Jev")*.

## Product Purpose

Make TypeSafe Jev, a fast, cheap, non-generative "decisions model" that answers yes/no,
multiple-choice, scale and locate questions with probabilities, usable without the terminal:
point at material, pick a question type, ask, and get a typed answer with its certainty and the
page it came from. Success: a teammate gets a correct, evidenced answer in a few seconds without
reading documentation, and can tell at a glance when an answer needs a person to check it.

## Positioning

Jev does not write prose; it decides. Every answer is typed, has a calibrated certainty, and in
testing, answers at certainty 0.9 or above were correct every time. The product leans on that:
it shows the decision, how sure Jev is, and the evidence page, and flags anything below the
threshold for review, instead of producing a fluent paragraph that might be wrong.

## Operating Context

- Runs locally (`jevkit serve`, bound to 127.0.0.1) during a hackathon and its follow-up work.
  Loading a folder by path works only on that loopback bind; the server refuses cross-origin
  writes and foreign `Host` headers.
- Material: a local folder path or files dragged in (PDF drawings and manuals, images, text).
- Measured behaviour: about 0.5 s and $0.00004–0.0001 per Jev request with text (more with page
  images); a question over a 15-page set takes about 4 s (median) and $0.0006 including page
  finding.
- The same engine is used from Python, the CLI, Inspect AI and MLflow.

## Capabilities and Constraints

- Question types: yes/no, choice (with an optional "Not stated" option), scale (ordered levels),
  locate (a box on the page image).
- Reading modes: text, image, or both (auto). Scope: best page(s) or the whole collection, chosen
  automatically per question.
- Images sent to Jev are at most 1568 px on the longest side.
- The API key lives in a local `k.txt` / `.openrouter_key` (or an environment variable) and must
  never be shown.
- No accounts, no persistence beyond the running server *(inferred)*.

## Brand Commitments

The user asked for a minimal, intuitive, pretty interface "like Apple design", with a "liquid
glass" feel. Few elements on screen.

## Evidence on Hand

- `datasets/r_y001_*.json`: 202 verified questions (87 basic, 48 hard, 67 independent) about a
  15-page structural drawing set (`tests/fixtures/r_y001.pdf`), with measured accuracy in
  `reports/` (system mode 66/67 on the independent set; oracle 86/87, 46/48, 66/67; 0 wrong
  answers at certainty >= 0.9).
- No user testimonials, logos or brand assets exist; do not invent any.

## Product Principles

1. Show the decision first, then how sure, then where it came from.
2. Never hide uncertainty: below the threshold, say it needs a check.
3. Visual controls over syntax: nothing should require remembering a command.
4. Small surface: one screen, few controls, sensible defaults (auto mode and scope).
5. Same engine everywhere: the UI is one client of an API others can call.

## Accessibility & Inclusion

Keyboard operable, visible focus, readable contrast over translucent surfaces, reduced-motion and
reduced-transparency respected *(inferred; no specific standard was given)*.
