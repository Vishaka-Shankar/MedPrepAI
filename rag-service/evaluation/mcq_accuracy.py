"""REQ-EVL-4: does retrieval help the model answer MCQs? Accuracy with and without the textbook passages.

    python -m evaluation.mcq_accuracy               # 100 questions from the question bank
    python -m evaluation.mcq_accuracy --limit 30 --model medprep-tutor

Each MCQ is answered twice by the same model (OLLAMA_MODEL unless --model):
- without retrieval: the question and its 4 options only
- with retrieval: the same, plus the top textbook passages the tutor's search finds for the question
Past-paper questions are reported separately from AI-generated ones: an AI-generated MCQ was written from a
textbook passage, which search may find again, so its "with retrieval" score is an upper bound.
Writes data/evaluation/mcq_accuracy.md.
"""

from __future__ import annotations

import argparse
import random
from typing import Any, Callable, Optional

from questions.mcq import CHECK_SCHEMA, parse_check

DEFAULT_LIMIT = 100
LETTERS = "ABCD"
SYSTEM = ("You answer MDCAT multiple-choice questions (Biology, Chemistry, Physics). Pick the one correct option. "
          "Reply in JSON with its index (0, 1, 2 or 3): {\"answer\": 0}")


def mcq_messages(stem: str, options: list[str], passages: Optional[list[str]] = None) -> list[dict[str, str]]:
    lines = "\n".join(f"{i}. {o}" for i, o in enumerate(options))
    context = ""
    if passages:
        context = "Textbook passages:\n" + "\n\n".join(f"[{i + 1}] {p}" for i, p in enumerate(passages)) + "\n\n"
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": f"{context}Question: {stem}\nOptions:\n{lines}"}]


def run(questions: list[dict[str, Any]], ask: Callable[[list[dict[str, str]]], str],
        passages_for: Callable[[dict[str, Any]], list[str]]) -> list[dict[str, Any]]:
    rows = []
    for i, q in enumerate(questions, 1):
        plain = parse_check(ask(mcq_messages(q["stem"], q["options"])))
        with_rag = parse_check(ask(mcq_messages(q["stem"], q["options"], passages_for(q))))
        rows.append({"aiGenerated": bool(q.get("aiGenerated")), "plain": plain == q["answerKey"], "rag": with_rag == q["answerKey"]})
        print(f"  [{i}/{len(questions)}] without {'right' if rows[-1]['plain'] else 'wrong'}, "
              f"with {'right' if rows[-1]['rag'] else 'wrong'}", flush=True)
    return rows


def table(rows: list[dict[str, Any]], model: str) -> str:
    lines = ["# MCQ accuracy with and without retrieval (SRS REQ-EVL-4)", "", f"Model: {model}.", "",
             "| Questions | n | Without retrieval | With retrieval |", "|---|---|---|---|"]
    for label, group in (("Past papers", [r for r in rows if not r["aiGenerated"]]),
                         ("AI-generated", [r for r in rows if r["aiGenerated"]]), ("All", rows)):
        if group:
            plain = sum(r["plain"] for r in group) / len(group)
            rag = sum(r["rag"] for r in group) / len(group)
            lines.append(f"| {label} | {len(group)} | {plain:.0%} | {rag:.0%} |")
    lines += ["", "AI-generated questions come from textbook passages that search can find again, so their "
              "'with retrieval' accuracy is an upper bound. Past-paper questions (none until a past-paper import) are the fair test."]
    return "\n".join(lines) + "\n"


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m evaluation.mcq_accuracy", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    parser.add_argument("--model", help="Ollama model (default: OLLAMA_MODEL from .env)")
    args = parser.parse_args(argv)

    from app.answer import CONTEXT_CHARS, MAX_CONTEXT_CHUNKS, trim
    from app.main import default_services
    from evaluation.common import save_report
    from finetune.common import chat

    services = default_services()
    model = args.model or services.qa.ollama_model
    db = services.db()
    bank = list(db.questions.find({}, {"stem": 1, "options": 1, "answerKey": 1, "aiGenerated": 1, "topicId": 1}))
    if not bank:
        print("The question bank is empty. Run `python -m questions.generate` first.")
        return 1
    questions = random.Random(11).sample(bank, min(args.limit, len(bank)))
    subject_of = {t["_id"]: t["subjectId"] for t in db.topics.find({}, {"subjectId": 1})}

    def passages_for(q: dict[str, Any]) -> list[str]:
        found = services.retriever(q["stem"], k=5, subject_id=subject_of.get(q["topicId"]))
        return [trim(h.text, CONTEXT_CHARS) for h in found.chunks if h.source_type == "textbook"][:MAX_CONTEXT_CHUNKS]

    def ask(messages: list[dict[str, str]]) -> str:
        return chat(model, messages, json_schema=CHECK_SCHEMA, temperature=0.0, max_tokens=30)[0]

    print(f"{len(questions)} MCQs, model {model} ...")
    text = table(run(questions, ask, passages_for), model)
    print(text)
    print(f"Saved {save_report('mcq_accuracy.md', text)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
