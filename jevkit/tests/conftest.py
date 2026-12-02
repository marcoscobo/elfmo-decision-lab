"""Shared fixtures for the jevkit test suite.

Every test except those marked ``live`` runs with:

* a fake API key in ``OPENROUTER_API_KEY`` (so the real key in k.txt is never read),
* no ``JEVKIT_*`` environment variables (so local settings cannot change results),
* outbound network blocked (a test that forgets to mock HTTP fails loudly
  instead of spending money).

:class:`FakeJev` stands in for :class:`jevkit.JevClient` in engine and eval
tests: it answers from the state's contents, records every call and adds up
usage, without any HTTP.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import socket
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

from jevkit.client import Usage
from jevkit.collection import Collection
from jevkit.config import Settings
from jevkit.documents import Document, load_path
from jevkit.engine import _WHOLE_QUESTION
from jevkit.questions import Answer, Question, parse_answer
from jevkit.retrieval import relevance_question

FIXTURES = Path(__file__).parent / "fixtures"
R_Y001_PDF = FIXTURES / "r_y001.pdf"
PROJECT_ROOT = Path(__file__).parent.parent
DATASETS = PROJECT_ROOT / "datasets"

#: The drawing PDFs and question sets are client data kept out of git (README, "Data files").
#: Tests that need them are skipped, with the reason, when they are missing.
HAVE_PDF = R_Y001_PDF.is_file()
HAVE_DATASETS = (DATASETS / "r_y001_independent.json").is_file()
_DATA_HINT = "not in git; see README, 'Data files'"
needs_pdf = pytest.mark.skipif(
    not HAVE_PDF, reason=f"needs tests/fixtures/r_y001.pdf ({_DATA_HINT})")
needs_data = pytest.mark.skipif(
    not (HAVE_PDF and HAVE_DATASETS),
    reason=f"needs datasets/ and tests/fixtures/r_y001.pdf ({_DATA_HINT})")

#: Matches jevkit's key pattern, so redaction and lookup treat it like a real key.
FAKE_KEY = "sk-or-v1-test0000000000000000000000000000000000000000000000000000"


# -- isolation ------------------------------------------------------------------

def _is_local(host: Any) -> bool:
    return host in (None, "localhost", "127.0.0.1", "::1", "") or (
        isinstance(host, str) and host.startswith("/"))


@pytest.fixture(autouse=True)
def _isolate(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """Fake key, clean environment and no network for every non-live test."""
    if request.node.get_closest_marker("live"):
        return
    import os

    for name in list(os.environ):
        if name.startswith("JEVKIT_"):
            monkeypatch.delenv(name, raising=False)
    monkeypatch.delenv("JEVKIT_API_KEY", raising=False)
    monkeypatch.setenv("OPENROUTER_API_KEY", FAKE_KEY)

    real_connect = socket.socket.connect
    real_getaddrinfo = socket.getaddrinfo

    def guarded_connect(self: socket.socket, address: Any) -> Any:
        host = address[0] if isinstance(address, tuple) else address
        if self.family in (socket.AF_INET, socket.AF_INET6) and not _is_local(host):
            raise RuntimeError(f"Network access to {host} is blocked in tests; mock HTTP.")
        return real_connect(self, address)

    def guarded_getaddrinfo(host: Any, *args: Any, **kwargs: Any) -> Any:
        if not _is_local(host):
            raise RuntimeError(f"DNS lookup of {host} is blocked in tests; mock HTTP.")
        return real_getaddrinfo(host, *args, **kwargs)

    monkeypatch.setattr(socket.socket, "connect", guarded_connect)
    monkeypatch.setattr(socket, "getaddrinfo", guarded_getaddrinfo)


# -- documents ------------------------------------------------------------------

@pytest.fixture(scope="session")
def r_y001_path() -> Path:
    if not HAVE_PDF:
        pytest.skip(f"needs tests/fixtures/r_y001.pdf ({_DATA_HINT})")
    return R_Y001_PDF


@pytest.fixture(scope="session")
def r_y001_docs(r_y001_path: Path) -> list[Document]:
    """The 15-page drawing set, loaded once (pdfium text: no dependency on poppler)."""
    return load_path(r_y001_path, Settings(text_engine="pdfium"))


@pytest.fixture
def r_y001(r_y001_docs: list[Document], r_y001_path: Path) -> Collection:
    """A fresh collection (own image cache) over the shared, already-loaded documents."""
    return Collection(r_y001_docs, name="r_y001", source=str(r_y001_path),
                      settings=Settings())


def text_collection(pages: Mapping[str, str], settings: Settings | None = None) -> Collection:
    """A collection with one text file per entry (each short enough to be one page)."""
    files = [(name, text.encode()) for name, text in pages.items()]
    return Collection.from_files(files, name="test", settings=settings or Settings())


def png_bytes(size: tuple[int, int] = (200, 120), color: str = "white",
              fmt: str = "PNG") -> bytes:
    """A small solid-colour image."""
    import io

    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, fmt)
    return buffer.getvalue()


# -- fake Jev -------------------------------------------------------------------

_RELEVANCE_PREFIX = relevance_question("\x00").text.split("\x00")[0]


def state_text(state: Any) -> str:
    """Everything textual in a state, with ``[image]`` for each image part."""
    if isinstance(state, str):
        return state
    if isinstance(state, Mapping):
        return json.dumps(state, ensure_ascii=False)
    parts = []
    for part in state:
        if part.get("type") == "text":
            parts.append(part["text"])
        elif part.get("type") == "image_url":
            parts.append("[image]")
    return "\n".join(parts)


def call_kind(question: Question) -> str:
    """Which engine step a question belongs to: "scope", "relevance" or "answer"."""
    if question.text == _WHOLE_QUESTION.text:
        return "scope"
    if question.text.startswith(_RELEVANCE_PREFIX):
        return "relevance"
    return "answer"


@dataclass
class FakeCall:
    kind: str
    text: str
    question: Question
    has_image: bool
    state: Any


Responder = Callable[[str, Question], dict[str, Any]]


def yes(p: float) -> dict[str, Any]:
    """A raw yes/no answer."""
    return {"noul": p}


def choose(question: Question, label: str, confidence: float) -> dict[str, Any]:
    """A raw choice answer picking ``label``."""
    keys = {v: k for k, v in question.option_keys().items()}
    probabilities = {k: (confidence if k == keys[label] else (1 - confidence) / 4)
                     for k in keys.values()}
    return {"choice": keys[label], "confidence": confidence, "probabilities": probabilities}


class FakeJev:
    """A JevClient stand-in that answers from the state's contents.

    * ``whole``: p(yes) for the engine's "question about the whole collection?" probe,
      or ``whole(question_text) -> p``.
    * ``relevance(text) -> p`` or ``relevance(text, question_text) -> p``: for "does
      this page contain the information" probes (``text`` is the page state).
    * ``answer(text, question) -> raw``: Jev's raw answer to the real question.
    """

    def __init__(self, settings: Settings | None = None, *,
                 whole: float | Callable[[str], float] = 0.0,
                 relevance: Callable[..., float] | None = None,
                 answer: Responder | None = None, cost: float = 0.001) -> None:
        self.settings = settings or Settings(api_key=FAKE_KEY)
        self.whole = whole
        self.relevance = relevance or (lambda text: 0.5)
        self._relevance_args = len(inspect.signature(self.relevance).parameters)
        self.answer = answer or (lambda text, question: yes(0.99))
        self.cost = cost
        self.calls: list[FakeCall] = []
        self.total_usage = Usage()

    def _whole(self, text: str) -> float:
        if callable(self.whole):
            return self.whole(text.removeprefix("Question: "))
        return self.whole

    def _relevance(self, text: str, probe: Question) -> float:
        if self._relevance_args >= 2:
            return self.relevance(text, probe.text.split("Question: ", 1)[1])
        return self.relevance(text)

    def calls_of(self, kind: str) -> list[FakeCall]:
        return [c for c in self.calls if c.kind == kind]

    async def ask(self, state: Any, question: Question) -> tuple[Answer, Usage]:
        answers, usage = await self.ask_many(state, {"q": question})
        return answers["q"], usage

    async def ask_many(self, state: Any, questions: Mapping[str, Question]
                       ) -> tuple[dict[str, Answer], Usage]:
        await asyncio.sleep(0)  # behave like I/O: let other tasks run
        text = state_text(state)
        has_image = "[image]" in text
        answers: dict[str, Answer] = {}
        for name, question in questions.items():
            kind = call_kind(question)
            if kind == "scope":
                raw = yes(self._whole(text))
            elif kind == "relevance":
                raw = yes(self._relevance(text, question))
            else:
                raw = self.answer(text, question)
            self.calls.append(FakeCall(kind, text, question, has_image, state))
            answers[name] = parse_answer(question, raw,
                                         sure_threshold=self.settings.sure_threshold)
        usage = Usage(requests=1, input_tokens=max(1, len(text) // 4), output_tokens=1,
                      cost=self.cost)
        self.total_usage = self.total_usage + usage
        return answers, usage


@pytest.fixture
def fake_jev() -> Iterator[Callable[..., FakeJev]]:
    """Factory for :class:`FakeJev` (keyword arguments as in its constructor)."""
    yield FakeJev
