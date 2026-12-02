"""Use Jev as a cheap first-line judge of other agents' outputs.

Each check below is one Jev request (about $0.00004-0.0003, about 0.5 s). Jev
passes or fails what it is sure about; anything below the certainty threshold
(``Settings.sure_threshold``, 0.9) is marked for a person to review. That is
the escalation rule of an agent eval harness: Jev grades everything, people
look only at the unsure rest.

    python examples/judge_agent_outputs.py

Optionally, ``--pdf PATH`` also checks a claim against a document folder or
PDF (Jev finds the evidence page itself; about $0.001).
"""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

from jevkit import Collection, JevClient
from jevkit.judge import Judge, RubricResult, Verdict


def show(title: str, verdict: Verdict) -> None:
    flag = "  <- needs review" if verdict.needs_review else ""
    print(f"{title:<44} {verdict.verdict:<7} {verdict.reason}{flag}")


def show_rubric(title: str, result: RubricResult) -> None:
    print(f"{title:<44} score {result.score:.2f}  {result.reason}")
    for name, verdict in result.criteria.items():
        show(f"  - {name}", verdict)


async def main(pdf: Path | None) -> None:
    async with JevClient() as jev:
        judge = Judge(jev)

        # 1. Q&A agent answers, graded against a reference answer.
        question = "What service life requirement is stated for the US1 panel wall?"
        answers = {
            "paraphrase of the reference": "The panels must last at least 50 years.",
            "wrong number": "A 25-year service life is required.",
            "refusal": "I could not find this in the documents.",
        }
        results = await asyncio.gather(*(
            judge.grade_answer(question, answer, reference="50 years")
            for answer in answers.values()))
        for title, verdict in zip(answers, results, strict=True):
            show(f"answer: {title}", verdict)

        # 2. An answer with no reference, checked against the source it should come from.
        source = ("VS1 partition wall between two dry rooms: gypsum board 2 x 13 mm, steel stud "
                  "frame c/c 300, mineral wool 50 mm, gypsum board 2 x 13 mm.")
        show("answer vs source material", await judge.grade_answer(
            "What is the stud spacing of VS1?", "Studs at 600 mm centres.", context=source))

        # 3. A claim from an agent's summary: supported, contradicted or not in the source?
        claim = await judge.check_claim("VS1 has 50 mm of mineral wool.", context=source)
        show(f"claim ({claim.details['label']})", claim)

        # 4. A free-text output against a rubric (one request for all criteria).
        show_rubric("rubric: summary", await judge.rubric(
            "Sheet AP1b requires the soil's radon content to be investigated.",
            {"cites_sheet": "Names the sheet the information comes from.",
             "one_sentence": "Is a single sentence.",
             "mentions_extraction": "Says that radon extraction follows a separate design."},
            task="Summarise the radon requirement on sheet AP1b in one sentence."))

        # 5. A tool call: right tool? right arguments (units)? did it reach the goal?
        show_rubric("tool call: thermostat", await judge.check_tool_call(
            "Set the kitchen thermostat to 21 °C.", "set_thermostat",
            {"room": "kitchen", "temperature": 21, "unit": "fahrenheit"},
            available_tools=["set_thermostat", "turn_on_lights", "send_email"],
            tool_result="OK: kitchen target temperature is now 21 °F",
            expected_state="The kitchen thermostat is set to 21 °C."))

        # 6. Optional: a claim checked against documents, with the evidence page.
        if pdf is not None:
            collection = Collection.from_path(pdf)
            verdict = await judge.check_claim(
                "In roof type YP1, the vapour barrier BH1 is laid with 200 mm laps.",
                collection=collection)
            pages = ", ".join(f"{e['doc_name']} p.{e['page_number']}"
                              for e in verdict.details["evidence"])
            show(f"claim vs documents ({pages})", verdict)

        usage = jev.total_usage
        print(f"\n{usage.requests} requests, ${usage.cost:.5f} "
              f"({usage.seconds:.1f} s of request time, most of it in parallel)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--pdf", type=Path, default=None,
                        help="a PDF or folder to check a claim against (e.g. the R_Y001 set)")
    asyncio.run(main(parser.parse_args().pdf))
