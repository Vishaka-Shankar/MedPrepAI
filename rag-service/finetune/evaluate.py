"""Step 6: compare the stock model with our fine-tuned one on the TEST split (passages neither
model was trained on), using the exact prompt the tutor uses.

    python -m finetune.evaluate                         # llama3.2:3b vs medprep-tutor, 120 questions
    python -m finetune.evaluate --limit 30              # quicker
    python -m finetune.evaluate --models medprep-tutor  # one model only

Writes data/finetune/eval_report.md (the table for the defence) and eval_outputs.jsonl (every
answer, to show examples). What is measured, for each model:

- Answers when it should: the right passage was given, and the model answered (not "not covered").
- Cites the right passage: its answer cites [n] for the passage the question came from.
- Invalid citations: it cited a passage number that does not exist (the app removes these).
- Overlap with reference: word-overlap F1 between its answer and the reference answer (0..1).
- Grounded in passage: share of its answer's important words found in the right passage.
- Says "not covered" correctly: no passage answers the question, and it says so.
- Plain text: no Markdown or LaTeX (the rules ask for plain text).
- Seconds per answer on this Mac.
"""

from __future__ import annotations

import argparse
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from app.answer import CITATION, NO_ANSWER
from finetune.common import (BASE_MODEL, OUT_DIR, TEST_FILE, TUNED_MODEL, WORD, append_jsonl, chat, grounding,
                             read_jsonl)

DEFAULT_LIMIT = 120
REPORT_FILE = OUT_DIR / "eval_report.md"
OUTPUTS_FILE = OUT_DIR / "eval_outputs.jsonl"
MARKUP = re.compile(r"\$|\*\*|\\\(|\\\[|^#", re.M)


def cited_numbers(text: str) -> list[int]:
    return [int(x) for match in CITATION.finditer(text) for x in re.split(r"\s*,\s*", match.group(1))]


def without_citations(text: str) -> str:
    return " ".join(CITATION.sub("", text).split())


def says_not_covered(text: str) -> bool:
    """The exact NO_ANSWER sentence, allowing for case, quotes and spacing."""
    def norm(s: str) -> str:
        return " ".join(WORD.findall(s.lower()))

    return norm(NO_ANSWER) in norm(text)


def token_f1(prediction: str, reference: str) -> float:
    """SQuAD-style word overlap F1 between two answers (0..1)."""
    pred = WORD.findall(without_citations(prediction).lower())
    ref = WORD.findall(without_citations(reference).lower())
    if not pred or not ref:
        return 0.0
    common = sum((Counter(pred) & Counter(ref)).values())
    if common == 0:
        return 0.0
    precision, recall = common / len(pred), common / len(ref)
    return 2 * precision * recall / (precision + recall)


def target_passage(example: dict[str, Any]) -> str:
    """The text of passage [target] inside the user prompt (between its header and the next one)."""
    n = example["meta"]["target"]
    prompt = example["messages"][1]["content"]
    match = re.search(rf"^\[{n}\] \(.*?\)\n(.*?)(?=\n\n\[\d+\] \(|\n\nStudent's question:)", prompt, re.S | re.M)
    return match.group(1) if match else ""


def score(example: dict[str, Any], answer: str) -> dict[str, Any]:
    """Every measure for one answer. None = the measure does not apply to this kind of question."""
    meta = example["meta"]
    cited = cited_numbers(answer)
    refused = says_not_covered(answer)
    result: dict[str, Any] = {
        "invalid_citation": any(not 1 <= n <= meta["passages"] for n in cited),
        "plain_text": not MARKUP.search(answer),
        "answered": None, "cites_target": None, "f1": None, "grounded": None, "correct_refusal": None,
    }
    if meta["kind"] == "answer":
        result["answered"] = not refused
        result["cites_target"] = meta["target"] in cited
        result["f1"] = token_f1(answer, meta["reference"]) if not refused else 0.0
        result["grounded"] = grounding(without_citations(answer), target_passage(example)) if not refused else 0.0
    else:
        result["correct_refusal"] = refused
    return result


@dataclass
class Totals:
    scores: list[dict[str, Any]] = field(default_factory=list)
    seconds: list[float] = field(default_factory=list)

    def mean(self, key: str) -> Optional[float]:
        values = [float(s[key]) for s in self.scores if s[key] is not None]
        return sum(values) / len(values) if values else None


ROWS = [  # (label, key, shown as percent?)
    ("Answers when it should", "answered", True),
    ("Cites the right passage", "cites_target", True),
    ("Invalid citations (lower is better)", "invalid_citation", True),
    ("Overlap with reference answer (F1)", "f1", False),
    ("Grounded in the passage", "grounded", True),
    ('Says "not covered" correctly', "correct_refusal", True),
    ("Plain text (no Markdown/LaTeX)", "plain_text", True),
]


def report(totals: dict[str, Totals], count: int) -> str:
    models = list(totals)
    lines = [f"# MedPrep AI: base model vs fine-tuned ({count} test questions)", "",
             "| Measure | " + " | ".join(models) + " |", "|---|" + "---|" * len(models)]
    for label, key, percent in ROWS:
        cells = []
        for model in models:
            value = totals[model].mean(key)
            cells.append("-" if value is None else f"{value * 100:.0f}%" if percent else f"{value:.2f}")
        lines.append(f"| {label} | " + " | ".join(cells) + " |")
    seconds = [sum(totals[m].seconds) / len(totals[m].seconds) if totals[m].seconds else 0.0 for m in models]
    lines.append("| Seconds per answer | " + " | ".join(f"{s:.1f}" for s in seconds) + " |")
    lines += ["", "Test questions come from textbook passages that were not used in training.",
              "Each model got the same system rules and numbered passages as the live tutor (temperature 0.2)."]
    return "\n".join(lines) + "\n"


def evaluate(examples: list[dict[str, Any]], models: list[str],
             ask: Callable[[str, list[dict[str, str]]], tuple[str, float]],
             on_answer: Optional[Callable[[dict[str, Any]], None]] = None) -> dict[str, Totals]:
    totals = {m: Totals() for m in models}
    # One model at a time, so Ollama loads each model once instead of swapping on every question
    for model in models:
        print(f"{model}:")
        for i, example in enumerate(examples, 1):
            answer, seconds = ask(model, example["messages"][:2])  # system + user; the reference stays hidden
            result = score(example, answer)
            totals[model].scores.append(result)
            totals[model].seconds.append(seconds)
            if on_answer:
                on_answer({"model": model, "question": i, "kind": example["meta"]["kind"],
                           "expected": example["messages"][2]["content"], "answer": answer, "seconds": round(seconds, 1),
                           **result})
            if i % 10 == 0 or i == len(examples):
                print(f"  {i}/{len(examples)} questions done")
    return totals


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m finetune.evaluate", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", nargs="+", default=[BASE_MODEL, TUNED_MODEL])
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    args = parser.parse_args()
    if not TEST_FILE.exists():
        raise SystemExit(f"{TEST_FILE} not found. Run `python -m finetune.build_dataset` first.")
    examples = list(read_jsonl(TEST_FILE))[: args.limit]
    OUTPUTS_FILE.unlink(missing_ok=True)
    print(f"Asking {len(examples)} test questions to: {', '.join(args.models)}")

    def ask(model: str, messages: list[dict[str, str]]) -> tuple[str, float]:
        return chat(model, messages, temperature=0.2, max_tokens=500)

    totals = evaluate(examples, args.models, ask, lambda row: append_jsonl(OUTPUTS_FILE, row))
    text = report(totals, len(examples))
    REPORT_FILE.write_text(text, encoding="utf-8")
    print("\n" + text + f"\nSaved {REPORT_FILE} and every answer in {OUTPUTS_FILE}")


if __name__ == "__main__":
    main()
