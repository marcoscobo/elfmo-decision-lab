"""Grading generated answers against golden answers with Jev, from a spreadsheet.

The use case: a smaller model you may run on your own data (for example an EU-hosted one)
answers the questions, and Jev, which is cheap and fast, checks every answer against the
golden answer, so only doubtful answers need a person. For each row Jev gets the question,
the golden answer and the generated answer, and answers two yes/no questions in one request:

* **truthful**: nothing in the generated answer contradicts the golden answer (leaving
  details out is fine);
* **complete**: the generated answer gives the golden answer's main facts.

The verdict follows the truthful probability: ``pass`` when Jev is sure the answer is
truthful, ``fail`` when it is sure it is not, ``review`` otherwise. Files are CSV or Excel
(.xlsx); the columns are found by name (see :data:`COLUMN_NAMES`), every other column is kept.
"""

from __future__ import annotations

import asyncio
import csv
import io
import math
import re
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from .client import Usage
from .errors import DocumentError, JevkitError
from .questions import Question

#: Asked of Jev per row (state: question, golden_answer, generated_answer).
TRUTHFUL_QUESTION = (
    "Is everything the generated_answer states consistent with the golden_answer: does no "
    "number, unit, material, product name, layer, standard or other fact in it contradict the "
    "golden_answer? Leaving details out is fine. If the golden_answer says the item does not "
    "exist or was removed, an answer that describes it anyway is not consistent; if the "
    "golden_answer gives the item, an answer saying it does not exist is not consistent."
)
COMPLETE_QUESTION = (
    "Does the generated_answer actually answer the question with the main facts of the "
    "golden_answer (for a layer: which layer, its thickness and its material or product), with "
    "nothing important missing? An answer that declines or says no answer could be found does "
    "not, unless the golden_answer itself says the item does not exist or is not in the "
    "document, in which case saying so is the main fact."
)
#: Accepted column names, first match wins (case and spaces do not matter).
COLUMN_NAMES: dict[str, tuple[str, ...]] = {
    "question": ("question", "prompt", "query", "input"),
    "golden": ("answer", "golden_answer", "golden", "reference", "reference_answer",
               "expected_answer", "expected", "target"),
    "generated": ("generated_answer", "model_answer", "llm_answer", "response", "output",
                  "prediction", "agent_answer"),
    "label": ("binary_label", "label_misinformation", "is_wrong"),
}
#: In a pipeline's output file the answer column is the generated answer.
OUTPUT_COLUMN_NAMES: dict[str, tuple[str, ...]] = {
    "question": COLUMN_NAMES["question"],
    "generated": ("generated_answer", "answer", "model_answer", "llm_answer", "response",
                  "output", "prediction", "agent_answer"),
    "sources": ("sources", "source", "context", "contexts", "citations", "references",
                "retrieved", "documents"),
}
ID_NAMES = ("question_id", "qid", "id")
#: Columns of a table made by :func:`merge_tables`.
MERGED = {"question": "question", "golden": "golden_answer", "generated": "generated_answer",
          "label": None}
RESULT_COLUMNS = ("jev_p_truthful", "jev_p_complete", "jev_verdict", "jev_needs_review",
                  "jev_reason")
MAX_ROWS = 5000
MAX_TEXT = 3500  # Jev's question limit is 4000 characters; state fields are cut to this


class GradeResult(BaseModel):
    """Jev's grading of one generated answer."""

    row: int
    p_truthful: float | None = None
    p_complete: float | None = None
    verdict: str = "skipped"  # pass | review | incomplete | fail | skipped | error
    reason: str = ""
    error: str | None = None


class GradeTable(BaseModel):
    """A spreadsheet of questions, golden and generated answers, and Jev's grades."""

    columns: list[str]
    rows: list[dict[str, Any]]
    mapping: dict[str, str | None]
    results: list[GradeResult] = Field(default_factory=list)
    usage: Usage = Field(default_factory=Usage)
    sure_threshold: float = 0.9
    #: How the golden and output files were matched (see :func:`merge_tables`).
    match: dict[str, Any] = Field(default_factory=dict)

    def summary(self) -> dict[str, Any]:
        graded = [r for r in self.results if r.p_truthful is not None]
        n = len(graded)
        counts = {v: sum(1 for r in self.results if r.verdict == v)
                  for v in VERDICTS}
        out: dict[str, Any] = {
            "rows": len(self.rows), "graded": n, **counts,
            "mean_p_truthful": (sum(r.p_truthful or 0 for r in graded) / n) if n else None,
            "mean_p_complete": (sum(r.p_complete or 0 for r in graded) / n) if n else None,
            "cost_usd": self.usage.cost, "requests": self.usage.requests,
            **({"match": self.match} if self.match else {}),
        }
        systems = sorted({str(row.get("system", "")) for row in self.rows} - {""})
        if systems:
            out["by_system"] = {name: self._system_summary(name) for name in systems}
        label_col = self.mapping.get("label")
        if label_col:  # 1 = the generated answer is wrong
            pairs = []
            for r in graded:
                raw = str(self.rows[r.row].get(label_col, "")).strip()
                if raw in ("0", "1", "0.0", "1.0"):
                    pairs.append((r.p_truthful or 0.0, int(float(raw)) == 0))
            if pairs:
                agree = sum((p >= 0.5) == ok for p, ok in pairs)
                out["labelled"] = len(pairs)
                out["agreement_with_label"] = agree / len(pairs)
                from .bench import auroc

                out["auroc"] = auroc([p for p, _ in pairs], [ok for _, ok in pairs])
        return out


    def _system_summary(self, system: str) -> dict[str, Any]:
        """Grades of one pipeline (rows whose "system" is ``system``)."""
        indices = {i for i, row in enumerate(self.rows) if row.get("system") == system}
        results = [r for r in self.results if r.row in indices]
        graded = [r for r in results if r.p_truthful is not None]
        n = len(graded)
        costs = [_number(self.rows[i].get("pipeline_cost")) for i in indices]
        known = [c for c in costs if c is not None]
        return {
            "answers": len(indices), "graded": n,
            **{v: sum(1 for r in results if r.verdict == v) for v in VERDICTS},
            "pass_rate": (sum(1 for r in graded if r.verdict == "pass") / n) if n else None,
            "mean_p_truthful": (sum(r.p_truthful or 0 for r in graded) / n) if n else None,
            "mean_p_complete": (sum(r.p_complete or 0 for r in graded) / n) if n else None,
            "pipeline_cost_usd": sum(known) if known else None,
        }


VERDICTS = ("pass", "review", "incomplete", "fail", "skipped", "error")


def _number(value: Any) -> float | None:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _norm(name: str) -> str:
    """A column name for matching: case, spaces, underscores and punctuation do not matter."""
    return "".join(ch for ch in name.lower() if ch.isalnum())


def find_columns(columns: Sequence[str], overrides: Mapping[str, str | None] | None = None
                 ) -> dict[str, str | None]:
    """Which column holds the question, the golden answer, the generated answer, the label."""
    by_norm = {_norm(c): c for c in columns}
    mapping: dict[str, str | None] = {}
    for role, names in COLUMN_NAMES.items():
        chosen = (overrides or {}).get(role)
        if chosen:
            if chosen not in columns:
                raise DocumentError(f"There is no column called {chosen!r}.")
            mapping[role] = chosen
            continue
        mapping[role] = next((by_norm[_norm(n)] for n in names if _norm(n) in by_norm), None)
    missing = [role for role in ("question", "golden", "generated") if not mapping[role]]
    if missing:
        wanted = "; ".join(f"{role}: {', '.join(COLUMN_NAMES[role][:4])}" for role in missing)
        raise DocumentError(f"Could not find the column(s) for {', '.join(missing)} "
                            f"(looked for {wanted}). Rename them, or name them explicitly.")
    return mapping


def read_table(data: bytes, filename: str,
               overrides: Mapping[str, str | None] | None = None) -> GradeTable:
    """Read a CSV or .xlsx file (the first sheet) into a :class:`GradeTable`."""
    columns, rows = read_rows(data, filename)
    return GradeTable(columns=columns, rows=rows, mapping=find_columns(columns, overrides))


def _pick(columns: Sequence[str], names: Sequence[str]) -> str | None:
    by_norm = {_norm(c): c for c in columns}
    return next((by_norm[_norm(n)] for n in names if _norm(n) in by_norm), None)


def _question_key(text: Any) -> str:
    """A question, normalised for matching: case, spacing and punctuation do not matter."""
    cleaned = "".join(ch.lower() if ch.isalnum() else " " for ch in str(text or ""))
    return " ".join(cleaned.split())


def merge_tables(golden_data: bytes, golden_name: str, outputs_data: bytes,
                 outputs_name: str) -> GradeTable:
    """Pair a pipeline's outputs (question, answer, sources) with a golden dataset.

    Rows are matched on a question id column when both files have one, otherwise on the
    question text (ignoring case, spacing and punctuation). Every output row with a golden
    answer becomes one row to grade (several runs of the same question are kept apart);
    golden questions without an output are kept too, so the table shows what is missing.
    """
    g_cols, g_rows = read_rows(golden_data, golden_name)
    o_cols, o_rows = read_rows(outputs_data, outputs_name)
    gq, ga = _pick(g_cols, COLUMN_NAMES["question"]), _pick(g_cols, COLUMN_NAMES["golden"])
    if not gq or not ga:
        raise DocumentError(f"{Path(golden_name).name}: needs a question column and an answer "
                            "column (e.g. question, answer).")
    oq = _pick(o_cols, OUTPUT_COLUMN_NAMES["question"])
    systems = answer_columns(o_cols)
    if not oq or not systems:
        raise DocumentError(f"{Path(outputs_name).name}: needs a question column and an answer "
                            "column (e.g. question, answer, sources).")
    if not any(str(row.get(col, "") or "").strip() for row in o_rows for col in systems.values()):
        answer_cols = ", ".join(systems.values())
        raise DocumentError(f"{Path(outputs_name).name} has no model answers (its {answer_cols} "
                            "column is empty): it looks like a golden dataset. Put the "
                            "pipeline's report with its answers in slot 2.")
    os_ = _pick(o_cols, OUTPUT_COLUMN_NAMES["sources"])
    chunks_col = _pick(o_cols, ("chunks_used", "chunks", "retrieved_chunks"))
    gid, oid = _pick(g_cols, ID_NAMES), _pick(o_cols, ID_NAMES)
    by_id = bool(gid and oid)

    def key(row: Mapping[str, Any], qcol: str, idcol: str | None) -> str:
        if by_id and idcol:
            return str(row.get(idcol, "")).strip()
        return _question_key(row.get(qcol, ""))

    golden = {key(r, gq, gid): r for r in g_rows}
    rows: list[dict[str, Any]] = []
    matched: set[str] = set()
    unmatched_outputs = 0
    multi = len(systems) > 1
    for out in o_rows:
        k = key(out, oq, oid)
        g = golden.get(k)
        if g is None:
            unmatched_outputs += 1
            continue
        matched.add(k)
        chunk_pages = _chunk_pages(str(out.get(chunks_col, "") or "")) if chunks_col else {}
        for system, column in systems.items():
            answer = str(out.get(column, "") or "")
            sources = str(out.get(os_, "") or "") if os_ else _cited(answer, chunk_pages)
            row: dict[str, Any] = {"question": str(g.get(gq, "") or ""),
                                   "golden_answer": str(g.get(ga, "") or ""),
                                   "generated_answer": answer, "sources": sources}
            if multi:
                row["system"] = system
                outcome = _pick(o_cols, (f"{system}_outcome",))
                cost = _pick(o_cols, (f"{system}_total_recorded_cost_usd", f"{system}_cost_usd",
                                      f"{system}_cost"))
                row["outcome"] = str(out.get(outcome, "") or "") if outcome else ""
                row["pipeline_cost"] = _number(out.get(cost)) if cost else None
            rows.append(row)
    missing = [r for k, r in golden.items() if k not in matched]
    for g in missing:
        for system in systems if multi else [""]:
            empty: dict[str, Any] = {"question": str(g.get(gq, "") or ""),
                                     "golden_answer": str(g.get(ga, "") or ""),
                                     "generated_answer": "", "sources": ""}
            if multi:
                empty.update(system=system, outcome="", pipeline_cost=None)
            rows.append(empty)
    unmatched_example = next((str(out.get(oq, "") or "") for out in o_rows
                              if key(out, oq, oid) not in golden), "")
    match = {"golden_example": str(next(iter(golden.values()), {}).get(gq, "") or "")[:160],
             "output_example": unmatched_example[:160],
             "golden_questions": len(golden), "outputs": len(o_rows),
             "matched_outputs": len(o_rows) - unmatched_outputs,
             "outputs_without_golden": unmatched_outputs,
             "golden_without_output": len(missing), "matched_on": "id" if by_id else "question",
             "golden_columns": {"question": gq, "answer": ga},
             "output_columns": {"question": oq, "answers": systems, "sources": os_ or chunks_col},
             "systems": list(systems) if multi else []}
    columns = ["question", "golden_answer", "generated_answer", "sources"]
    if multi:
        columns = ["question", "system", "outcome", "golden_answer", "generated_answer",
                   "sources", "pipeline_cost"]
    return GradeTable(columns=columns, rows=rows, mapping=dict(MERGED), match=match)


def answer_columns(columns: Sequence[str]) -> dict[str, str]:
    """The answer column(s) of a pipeline's output, by system name.

    Several columns ending in "answer" (e.g. large_rag_answer, adaptive_rag_answer) are
    separate pipelines to compare; otherwise the usual names (answer, generated_answer, ...).
    """
    golden_like = {"goldenanswer", "referenceanswer", "expectedanswer", "correctanswer"}
    several = [c for c in columns if _norm(c).endswith("answer") and _norm(c) != "answer"
               and _norm(c) not in golden_like and not _norm(c).endswith("modelanswer")]
    if len(several) > 1:
        return {c[: -len("_answer")] if c.lower().endswith("_answer") else c: c for c in several}
    one = _pick(columns, OUTPUT_COLUMN_NAMES["generated"])
    return {"answer": one} if one else {}


_CHUNK_HEADER = re.compile(r"^\[[^\]|]*\|[^\]]*?\|\s*chunk\s+([^|\]]+?)\s*\|\s*([^|\]]+?)\s*\|"
                           r"\s*page\s+(\d+)", re.M)
_CITATION = re.compile(r"\[([A-Za-z]+-[0-9A-Za-z]+-p\d+-\d+)\]")


def _chunk_pages(chunks: str) -> dict[str, tuple[str, int]]:
    """Chunk id -> (document, page) from a "chunks_used" text with [... | chunk ID | doc |
    page N | ...] headers."""
    return {m.group(1): (m.group(2), int(m.group(3))) for m in _CHUNK_HEADER.finditer(chunks)}


def _cited(answer: str, chunk_pages: Mapping[str, tuple[str, int]]) -> str:
    """The document pages an answer cites by chunk id, e.g. "RY003_EN.pdf p.14"."""
    pages: dict[str, list[int]] = {}
    for chunk in dict.fromkeys(_CITATION.findall(answer)):
        doc, page = chunk_pages.get(chunk, ("", 0))
        if doc and page not in pages.setdefault(doc, []):
            pages[doc].append(page)
    return "; ".join(f"{doc} p.{', '.join(str(p) for p in sorted(ps))}"
                     for doc, ps in pages.items())


def read_rows(data: bytes, filename: str) -> tuple[list[str], list[dict[str, Any]]]:
    """The header and rows of a CSV or .xlsx file (its first sheet)."""
    suffix = Path(filename).suffix.lower()
    if suffix in (".xlsx", ".xlsm"):
        columns, rows = _read_xlsx(data)
    elif suffix in (".csv", ".txt", ""):
        csv.field_size_limit(2**31 - 1)  # pipeline reports carry whole retrieved chunks per cell
        text = data.decode("utf-8-sig", errors="replace")
        reader = csv.DictReader(io.StringIO(text))
        columns = [c for c in (reader.fieldnames or []) if c is not None]
        rows = [{c: (row.get(c) or "") for c in columns} for row in reader]
    else:
        raise DocumentError(f"{Path(filename).name}: give a .csv or .xlsx file.")
    if not columns:
        raise DocumentError(f"{Path(filename).name} has no header row.")
    if len(rows) > MAX_ROWS:
        raise DocumentError(f"{Path(filename).name} has {len(rows)} rows; at most {MAX_ROWS}.")
    return columns, rows


def _read_xlsx(data: bytes) -> tuple[list[str], list[dict[str, Any]]]:
    try:
        from openpyxl import load_workbook
    except ImportError as exc:  # pragma: no cover - depends on the environment
        raise JevkitError("Reading Excel files needs openpyxl: uv pip install openpyxl") from exc
    try:
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:
        raise DocumentError(f"Could not read the Excel file ({type(exc).__name__}).") from exc
    sheet = book.worksheets[0]
    values = list(sheet.iter_rows(values_only=True))
    book.close()
    if not values:
        return [], []
    header = [str(v).strip() if v is not None else "" for v in values[0]]
    keep = [i for i, name in enumerate(header) if name]
    columns = [header[i] for i in keep]
    rows = []
    for raw in values[1:]:
        if raw is None or all(v is None or str(v).strip() == "" for v in raw):
            continue
        rows.append({header[i]: ("" if i >= len(raw) or raw[i] is None else raw[i])
                     for i in keep})
    return columns, rows


async def grade_table(table: GradeTable, client: Any, *, concurrency: int = 8,
                      on_result: Callable[[GradeResult], None] | None = None) -> GradeTable:
    """Ask Jev to grade every row that has a generated answer (one request per row)."""
    threshold = client.settings.sure_threshold
    table.sure_threshold = threshold
    q, g, a = (table.mapping["question"], table.mapping["golden"], table.mapping["generated"])
    assert q and g and a
    limiter = asyncio.Semaphore(max(1, concurrency))
    questions = {"truthful": Question.yesno(TRUTHFUL_QUESTION),
                 "complete": Question.yesno(COMPLETE_QUESTION)}

    async def one(index: int, row: Mapping[str, Any]) -> GradeResult:
        generated = str(row.get(a, "") or "").strip()
        golden = str(row.get(g, "") or "").strip()
        if not generated:
            return GradeResult(row=index, reason="No generated answer in this row.")
        if not golden:
            return GradeResult(row=index, reason="No golden answer in this row.")
        state = {"question": str(row.get(q, "") or "").strip()[:MAX_TEXT],
                 "golden_answer": golden[:MAX_TEXT], "generated_answer": generated[:MAX_TEXT]}
        async with limiter:
            try:
                answers, usage = await client.ask_many(state, questions)
            except JevkitError as exc:
                usage = getattr(exc, "usage", None) or Usage()
                table.usage = table.usage + usage
                return GradeResult(row=index, verdict="error", error=exc.message,
                                   reason=exc.message)
        table.usage = table.usage + usage
        p_true = answers["truthful"].p_yes
        p_full = answers["complete"].p_yes
        if p_true is None or not math.isfinite(p_true):
            return GradeResult(row=index, verdict="error", reason="Jev gave no probability.")
        verdict = verdict_for(p_true, p_full, threshold)
        reason = (f"Jev is {p_true * 100:.0f}% sure the answer is truthful and "
                  f"{(p_full or 0) * 100:.0f}% sure it answers the question completely.")
        return GradeResult(row=index, p_truthful=p_true, p_complete=p_full, verdict=verdict,
                           reason=reason)

    async def run(index: int, row: Mapping[str, Any]) -> GradeResult:
        result = await one(index, row)
        if on_result:
            on_result(result)
        return result

    table.results = list(await asyncio.gather(*(run(i, r) for i, r in enumerate(table.rows))))
    return table


def verdict_for(p_truthful: float, p_complete: float | None, threshold: float) -> str:
    """fail: contradicts the golden answer (sure), or likely wrong and not answering;
    incomplete: likely truthful but declines or misses main facts; pass: sure it is truthful
    and it answers; review: anything in between."""
    if p_truthful <= 1 - threshold:
        return "fail"
    if p_complete is not None and p_complete < 0.5:
        return "fail" if p_truthful < 0.5 else "incomplete"
    if p_truthful >= threshold:
        return "pass"
    return "review"


def result_rows(table: GradeTable) -> list[dict[str, Any]]:
    """Every input row with Jev's columns added."""
    out = []
    by_row = {r.row: r for r in table.results}
    for index, row in enumerate(table.rows):
        r = by_row.get(index)
        extra = {"jev_p_truthful": None if r is None else r.p_truthful,
                 "jev_p_complete": None if r is None else r.p_complete,
                 "jev_verdict": "" if r is None else r.verdict,
                 "jev_needs_review": "" if r is None or r.p_truthful is None
                 else ("yes" if r.verdict != "pass" else "no"),
                 "jev_reason": "" if r is None else r.reason}
        out.append({**row, **extra})
    return out


def write_csv(table: GradeTable) -> bytes:
    columns = [c for c in table.columns if c not in RESULT_COLUMNS] + list(RESULT_COLUMNS)
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=columns, extrasaction="ignore")
    writer.writeheader()
    for row in result_rows(table):
        writer.writerow({k: ("" if v is None else v) for k, v in row.items()})
    return buffer.getvalue().encode("utf-8")


def write_xlsx(table: GradeTable) -> bytes:
    """The graded table as a formatted workbook: results, plus a summary sheet."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    columns = [c for c in table.columns if c not in RESULT_COLUMNS] + list(RESULT_COLUMNS)
    book = Workbook()
    sheet = book.active
    sheet.title = "graded"
    font, bold = Font(name="Arial", size=10), Font(name="Arial", size=10, bold=True)
    fills = {"pass": PatternFill("solid", start_color="E3F4E8"),
             "review": PatternFill("solid", start_color="FFF1D6"),
             "incomplete": PatternFill("solid", start_color="EEF0F4"),
             "fail": PatternFill("solid", start_color="FBE3E6")}
    for c, name in enumerate(columns, 1):
        cell = sheet.cell(row=1, column=c, value=name)
        cell.font = bold
        cell.fill = PatternFill("solid", start_color="E8ECF4")
        long_text = name in (table.mapping.get("question"), table.mapping.get("golden"),
                             table.mapping.get("generated"), "jev_reason")
        sheet.column_dimensions[get_column_letter(c)].width = 55 if long_text else 16
    for r, row in enumerate(result_rows(table), 2):
        verdict = row.get("jev_verdict", "")
        for c, name in enumerate(columns, 1):
            value = row.get(name)
            cell = sheet.cell(row=r, column=c, value=value)
            cell.font = font
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            if name in ("jev_p_truthful", "jev_p_complete") and isinstance(value, float):
                cell.number_format = "0.0%"
            if name == "jev_verdict" and verdict in fills:
                cell.fill = fills[verdict]
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{len(table.rows) + 1}"

    summary = book.create_sheet("summary")
    summary.column_dimensions["A"].width = 34
    summary.column_dimensions["B"].width = 18
    s = table.summary()
    lines: list[tuple[str, Any, str | None]] = [
        ("Rows", s["rows"], None), ("Graded by Jev", s["graded"], None),
        ("Pass (sure it is truthful)", s["pass"], None),
        ("Review (unsure)", s["review"], None),
        ("Incomplete (no answer or main facts missing)", s["incomplete"], None),
        ("Fail (contradicts the golden answer)", s["fail"], None),
        ("Skipped (no generated answer)", s["skipped"], None), ("Errors", s["error"], None),
        ("Mean probability truthful", s["mean_p_truthful"], "0.0%"),
        ("Mean probability complete", s["mean_p_complete"], "0.0%"),
        ("Jev cost (USD)", s["cost_usd"], "0.0000"),
    ]
    if "agreement_with_label" in s:
        lines += [("Rows with binary_label", s["labelled"], None),
                  ("Agreement with binary_label", s["agreement_with_label"], "0.0%"),
                  ("AUROC (1 = perfect, 0.5 = chance)", s["auroc"], "0.000")]
    for system, sy in (s.get("by_system") or {}).items():
        lines += [(f"{system}: pass rate", sy["pass_rate"], "0.0%"),
                  (f"{system}: mean probability truthful", sy["mean_p_truthful"], "0.0%"),
                  (f"{system}: mean probability complete", sy["mean_p_complete"], "0.0%"),
                  (f"{system}: pipeline cost (USD)", sy["pipeline_cost_usd"], "0.0000")]
    lines.append((f"Sure threshold: {table.sure_threshold:.0%}. fail = contradicts the golden "
                  "answer; incomplete = no answer or main facts missing.", None, None))
    for i, (label, value, fmt) in enumerate(lines, 1):
        a = summary.cell(row=i, column=1, value=label)
        a.font = font
        b = summary.cell(row=i, column=2, value=value)
        b.font = bold
        if fmt and isinstance(value, (int, float)):
            b.number_format = fmt
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def write_table(table: GradeTable, path: str | Path) -> None:
    """Write the graded table as .xlsx or .csv, by the file name."""
    target = Path(path)
    data = write_xlsx(table) if target.suffix.lower() in (".xlsx", ".xlsm") else write_csv(table)
    target.write_bytes(data)
