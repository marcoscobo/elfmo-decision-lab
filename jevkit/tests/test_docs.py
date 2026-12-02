"""The documentation matches the code, the shipped data and the measured reports.

README.md, PRODUCT.md and docs/*.md quote numbers from ``reports/``, list every
environment variable and HTTP error code, and contain commands and Python snippets.
These tests keep them honest: the snippets run against a fake Jev (respx, no
network, no cost), and the question sets work on any checkout.
"""

from __future__ import annotations

import ast
import asyncio
import inspect
import json
import re
import shlex
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from conftest import needs_data

from jevkit import cli
from jevkit.config import DEFAULT_DECISIONS_URL, KEY_FILE_NAMES
from jevkit.engine import _WHOLE_QUESTION
from jevkit.errors import JevkitError
from jevkit.evals import load_eval_set

PROJECT = Path(__file__).resolve().parent.parent
README = PROJECT / "README.md"
PRODUCT = PROJECT / "PRODUCT.md"
DOCS = PROJECT / "docs"
HTTP_API = DOCS / "http-api.md"
ARCHITECTURE = DOCS / "architecture.md"
INTEGRATIONS = DOCS / "integrations.md"
DATASETS = PROJECT / "datasets"
REPORTS = PROJECT / "reports"
SHIPPED_PDF = PROJECT / "tests" / "fixtures" / "r_y001.pdf"
SET_NAMES = ("basic", "hard", "independent")
DOC_FILES = (README, PRODUCT, HTTP_API, ARCHITECTURE, INTEGRATIONS)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _report(name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(_read(REPORTS / f"{name}.json"))
    return data


def _code_blocks(path: Path, language: str) -> list[str]:
    return re.findall(rf"```{language}\n(.*?)```", _read(path), flags=re.S)


# -- question sets ---------------------------------------------------------------------------

@pytest.mark.parametrize("name", SET_NAMES)
@needs_data
def test_question_sets_name_the_shipped_pdf(name: str) -> None:
    path = DATASETS / f"r_y001_{name}.json"
    raw = json.loads(_read(path))["pdf"]
    assert not Path(raw).is_absolute(), "a set must not name a path on one machine"
    evalset = load_eval_set(path)
    assert evalset.pdf is not None
    assert Path(evalset.pdf).resolve() == SHIPPED_PDF.resolve()
    assert SHIPPED_PDF.is_file()


@needs_data
def test_question_sets_load_from_another_working_folder(tmp_path: Path,
                                                        monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    evalset = load_eval_set(DATASETS / "r_y001_independent.json")
    assert evalset.pdf is not None and Path(evalset.pdf).is_file()


def test_docs_name_no_machine_specific_paths() -> None:
    for path in (*DOC_FILES, *DATASETS.glob("*.json")):
        text = _read(path)
        assert "/Users/igor" not in text, path
        assert "~/Downloads/R_Y001" not in text, path


# -- numbers ---------------------------------------------------------------------------------

@needs_data
def test_question_count_matches_the_sets_and_reports() -> None:
    counts = [len(load_eval_set(DATASETS / f"r_y001_{n}.json").items) for n in SET_NAMES]
    for name, count in zip(SET_NAMES, counts, strict=True):
        assert _report(f"oracle_r_y001_{name}")["metrics"]["questions"] == count
    total = sum(counts)
    assert f"{total} hand-checked questions" in _read(README)
    assert f"{total} verified questions" in _read(PRODUCT)
    assert f"{total} questions in `datasets/`" in _read(ARCHITECTURE)
    breakdown = f"{counts[0]} basic, {counts[1]} hard, {counts[2]} independent"
    for path in (README, PRODUCT, ARCHITECTURE):
        assert breakdown in " ".join(_read(path).split()), path


@needs_data
def test_accuracy_figures_match_the_reports() -> None:
    oracle = ", ".join(
        f"{m['correct']}/{m['questions']}"
        for m in (_report(f"oracle_r_y001_{n}")["metrics"] for n in SET_NAMES))
    system = _report("system_independent")["metrics"]
    hits = round(system["page_hit_rate"] * system["questions"])
    readme = _read(README)
    assert oracle in readme
    assert (f"{system['correct']}/{system['questions']} correct, right page "
            f"{hits}/{system['questions']}") in readme
    architecture = " ".join(_read(ARCHITECTURE).split()).replace(" and ", ", ")
    assert oracle in architecture
    for name in (*(f"oracle_r_y001_{n}" for n in SET_NAMES), "system_independent"):
        assert _report(name)["metrics"]["wrong_but_sure"] == 0


@needs_data
def test_cost_figures_match_the_reports() -> None:
    system = _report("system_independent")["metrics"]
    per_question = system["cost_usd"] / system["questions"]
    assert f"${per_question:.4f}" == "$0.0006"
    for path in (README, PRODUCT, ARCHITECTURE):
        text = _read(path)
        assert "$0.0006" in text, path
        assert "$0.0005" not in text, path
        assert "$0.00003 per" not in text, path
    # Per request: about $0.00004 (system run, mostly text) up to about $0.0001 (oracle runs).
    per_request = [system["cost_usd"] / system["requests"]] + [
        m["cost_usd"] / m["requests"]
        for m in (_report(f"oracle_r_y001_{n}")["metrics"] for n in SET_NAMES)]
    assert min(per_request) >= 0.00003 and max(per_request) <= 0.00012
    for path in (README, PRODUCT, ARCHITECTURE):
        assert "$0.00004–0.0001" in _read(path), path


def test_judge_benchmark_size_matches_the_docs() -> None:
    cases = json.loads(_read(PROJECT / "tests" / "data" / "judge_cases.json"))["cases"]
    assert f"{len(cases)}/{len(cases)}" in _read(README)
    assert f"{len(cases)}/{len(cases)}" in _read(INTEGRATIONS)


# -- configuration ---------------------------------------------------------------------------

def _env_vars_read_by_jevkit() -> set[str]:
    names: set[str] = set()
    for path in (PROJECT / "src" / "jevkit").rglob("*.py"):
        names.update(re.findall(r"[\"'](JEVKIT_[A-Z_]+|OPENROUTER_API_KEY)[\"']", _read(path)))
    return names


def test_every_environment_variable_is_documented() -> None:
    names = _env_vars_read_by_jevkit()
    assert {"JEVKIT_DECISIONS_URL", "JEVKIT_TIMEOUT", "JEVKIT_MAX_RETRIES"} <= names
    readme = _read(README)
    missing = sorted(name for name in names if f"`{name}" not in readme)
    assert not missing, f"README.md does not document {missing}"


def test_key_file_names_are_documented() -> None:
    readme = _read(README)
    for name in KEY_FILE_NAMES:
        assert f"`{name}`" in readme


def test_documented_defaults_match_settings() -> None:
    from jevkit.config import Settings

    defaults = Settings()
    readme = _read(README)
    rows = dict(re.findall(r"^\| `(JEVKIT_[A-Z_]+)` \| `([^`]+)` \|", readme, flags=re.M))
    fields = {"JEVKIT_MODEL": "model", "JEVKIT_DECISIONS_URL": "decisions_url",
              "JEVKIT_TIMEOUT": "timeout_s", "JEVKIT_MAX_RETRIES": "max_retries",
              "JEVKIT_SURE_THRESHOLD": "sure_threshold", "JEVKIT_CONCURRENCY": "concurrency",
              "JEVKIT_IMAGE_DPI": "image_dpi", "JEVKIT_TEXT_ENGINE": "text_engine",
              "JEVKIT_MAX_CANDIDATES": "max_candidates",
              "JEVKIT_MAX_IMAGE_CANDIDATES": "max_image_candidates"}
    for var, field in fields.items():
        if not hasattr(defaults, field):
            continue
        assert var in rows, f"README.md has no default for {var}"
        value = getattr(defaults, field)
        documented = rows[var]
        if isinstance(value, float):
            assert float(documented) == value, var
        else:
            assert documented == str(value), var


# -- HTTP API --------------------------------------------------------------------------------

def _documented_error_codes() -> set[tuple[str, int]]:
    """``(code, status)`` rows of the error table in docs/http-api.md."""
    rows = re.findall(r"^\| `([a-z_]+)` \| (\d{3}) \|", _read(HTTP_API), flags=re.M)
    return {(code, int(status)) for code, status in rows}


def _subclasses(cls: type[JevkitError]) -> Iterator[type[JevkitError]]:
    for sub in cls.__subclasses__():
        yield sub
        yield from _subclasses(sub)


def _assert_documented(pairs: set[tuple[str, int]]) -> None:
    wrong = sorted(pairs - _documented_error_codes())
    assert not wrong, f"docs/http-api.md lacks or misstates the codes {wrong}"


def test_error_classes_are_documented() -> None:
    from jevkit import errors

    _assert_documented({(cls.code, cls.http_status) for cls in _subclasses(JevkitError)
                        if cls.__module__ == errors.__name__})


def test_server_error_codes_are_documented() -> None:
    from jevkit.server import app as server_app

    source = _read(Path(server_app.__file__))
    used = {(code, int(status)) for status, code in
            re.findall(r"_error\(\s*(\d{3})\s*,\s*[\"']([a-z_]+)[\"']", source)}
    used |= {(code, status) for status, code in
             getattr(server_app, "_HTTP_ERROR_CODES", {}).items()}
    _assert_documented(used)


def _client(**kwargs: Any) -> Any:
    from fastapi.testclient import TestClient

    from jevkit.server import create_app

    return TestClient(create_app(**kwargs), raise_server_exceptions=False)


def _envelope(response: Any) -> tuple[str, int]:
    body = response.json()
    assert set(body) == {"error"}, body
    assert set(body["error"]) == {"code", "message"}, body
    return body["error"]["code"], response.status_code


def test_http_errors_use_the_documented_envelope_and_codes() -> None:
    seen: set[tuple[str, int]] = set()
    with _client() as client:
        for response in (
            client.get("/api/no-such-route"),
            client.get("/api/ask"),
            client.get("/api/collections/nope"),
            client.post("/api/ask", json={"question": "not an object"}),
            client.post("/api/judge", json={"question": "q", "answer": "a"}),
            client.post("/api/collections/path", json={"path": "."},
                        headers={"Origin": "https://evil.example"}),
        ):
            seen.add(_envelope(response))
    assert {("not_found", 404), ("method_not_allowed", 405), ("forbidden", 403),
            ("bad_request", 400)} <= seen
    _assert_documented(seen)


def test_status_example_shows_no_key_path() -> None:
    text = _read(HTTP_API)
    example = re.search(r"`GET /api/status`\s*```json\n(.*?)```", text, flags=re.S)
    assert example is not None
    status = json.loads(example.group(1))
    assert "/" not in status["key"]["source"]


def test_security_notes_describe_the_server_defaults() -> None:
    readme = " ".join(_read(README).split())
    assert "`allow_local_paths=False`" in readme
    assert "DNS-rebinding" in readme
    assert "cross-origin `POST` and `DELETE`" in readme
    assert "never written to disk" not in readme
    assert "temporary copy" in readme
    from jevkit.server import app as server_app

    default = inspect.signature(server_app.create_app).parameters["allow_local_paths"].default
    assert default is False, "README.md says path loading is opt-in for create_app()"


# -- snippets --------------------------------------------------------------------------------

class _Jev:
    """Answers every decisions request with a plausible, confident answer."""

    def __init__(self) -> None:
        self.requests = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests += 1
        body = json.loads(request.content)
        answers: dict[str, Any] = {}
        for name, question in body["questions"].items():
            kind = question["type"]
            if kind == "noul":
                # "No" to the whole-collection probe, so the snippets find pages too.
                whole = question.get("instructions") == _WHOLE_QUESTION.text
                answers[name] = {"noul": 0.03 if whole else 0.97}
            elif kind in ("choice", "score"):
                keys = (list(question["criteria"]) if kind == "choice"
                        else [str(i) for i in range(len(question["criteria"]))])
                rest = 0.05 / max(1, len(keys) - 1)
                answers[name] = {"confidence": 0.95, "probabilities": {
                    k: 0.95 if i == 0 else rest for i, k in enumerate(keys)}}
                if kind == "choice":
                    answers[name]["choice"] = keys[0]
                else:
                    answers[name]["score"] = 0.0
            else:
                answers[name] = {"box": {"left": 0.1, "top": 0.2, "right": 0.3, "bottom": 0.4},
                                 "confidence": 0.95}
        return httpx.Response(200, json={
            "id": "gen-test", "model": body["model"], "answers": answers,
            "usage": {"input_tokens": 120, "output_tokens": 1, "cost": 0.00004}})


@pytest.fixture
def fake_jev(monkeypatch: pytest.MonkeyPatch) -> Iterator[_Jev]:
    monkeypatch.chdir(PROJECT)  # the snippets use paths relative to the project folder
    monkeypatch.setenv("JEVKIT_MAX_RETRIES", "0")
    fake = _Jev()
    with respx.mock(assert_all_called=False) as router:
        router.post(DEFAULT_DECISIONS_URL).mock(side_effect=fake)
        yield fake


@pytest.mark.parametrize("path", DOC_FILES, ids=lambda p: p.name)
def test_python_snippets_compile(path: Path) -> None:
    for block in _code_blocks(path, "python"):
        compile(block, str(path), "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)


@needs_data
def test_readme_python_snippets_run(fake_jev: _Jev, capsys: pytest.CaptureFixture[str]) -> None:
    blocks = _code_blocks(README, "python")
    assert len(blocks) == 2
    for block in blocks:
        exec(compile(block, str(README), "exec"), {"__name__": "__main__"})
    out = capsys.readouterr().out.splitlines()
    assert out[0].split()[0] in ("C30/37", "C35/45")  # the answer label comes first
    assert "r_y001.pdf" in out[1]
    assert out[2].startswith(("pass", "fail", "unsure", "Verdict"))
    assert fake_jev.requests > 2


@needs_data
def test_integrations_judge_snippet_runs(fake_jev: _Jev,
                                         capsys: pytest.CaptureFixture[str]) -> None:
    block = next(b for b in _code_blocks(INTEGRATIONS, "python") if "judge.rubric" in b)
    code = compile(block, str(INTEGRATIONS), "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    namespace: dict[str, Any] = {
        "page_text": "VS4 partition wall. Fire resistance EI60.",
        "agent_output": "VS4 is EI60 (drawing page 4).",
    }
    result = eval(code, namespace)  # top-level await: a coroutine to run
    if inspect.iscoroutine(result):
        asyncio.run(result)
    out = capsys.readouterr().out
    assert "pass" in out or "fail" in out or "unsure" in out
    assert fake_jev.requests >= 6


def _readme_cli_commands() -> list[list[str]]:
    block = next(b for b in _code_blocks(README, "bash") if "jevkit ask" in b)
    commands = []
    for line in block.replace("\\\n", " ").splitlines():
        argv = shlex.split(line, comments=True)
        if argv and argv[0].endswith("/jevkit"):
            commands.append(argv[1:])
    return commands


@needs_data
def test_readme_cli_commands_run_without_docs_flag(fake_jev: _Jev,
                                                   capsys: pytest.CaptureFixture[str]) -> None:
    commands = _readme_cli_commands()
    assert {argv[0] for argv in commands} >= {"ask", "eval", "judge"}
    for argv in commands:
        if argv[0] == "key":
            continue  # asks OpenRouter about the real key; covered by test_cli
        if argv[0] == "bench":
            # asks LLMs through OpenRouter; tests/test_bench.py runs it with fakes. The
            # README's question sets must exist (the shell expands the pattern).
            sets = [a for a in argv[1:] if a.endswith(".json")]
            assert sets and all(sorted(PROJECT.glob(a)) for a in sets), sets
            continue
        if argv[0] == "eval":
            assert "--docs" not in argv
            argv = [*argv, "--limit", "2", "--concurrency", "1", "--quiet"]
        code = cli.main(argv)
        captured = capsys.readouterr()
        assert code == 0, (argv, captured.err)
        assert "does not exist" not in captured.err


def test_foreign_host_is_refused_when_path_loading_is_on() -> None:
    from fastapi.testclient import TestClient

    from jevkit.server import create_app

    app = create_app(allow_local_paths=True)
    with TestClient(app, base_url="http://rebind.attacker.example:8765") as client:
        response = client.get("/api/collections")
    assert response.status_code in (400, 403)
    if response.headers["content-type"].startswith("text/plain"):
        assert f"plain-text {response.status_code} `{response.text}`" in " ".join(
            _read(HTTP_API).split())
    else:
        _assert_documented({_envelope(response)})
    with TestClient(app, base_url="http://localhost:8765") as client:
        assert client.get("/api/collections").status_code == 200
