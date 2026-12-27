"""Step 2: Ollama (running on this Mac) writes MDCAT-style questions and answers from the
textbook chunks. Every answer must use only facts from its chunk; answers that bring in other
words are thrown away (see grounding() in common.py), and the generator then checks each kept
answer against the passage once more, so answers that misread the passage are thrown away too.

    python -m finetune.generate_qa                   # 500 chunks, spread over all topics (or books)
    python -m finetune.generate_qa --limit 50        # a quick trial first
    python -m finetune.generate_qa --generator llama3.2:3b   # faster, simpler questions

It can be stopped (Ctrl+C) and started again: chunks already done are skipped.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import time
from collections import defaultdict
from typing import Any, Callable, Optional

from app.answer import trim
from finetune.common import CHUNKS_FILE, QA_FILE, append_jsonl, chat, grounding, read_jsonl

GENERATOR = "llama3.1:8b"  # a bigger local model writes better questions than the 3B one we train
DEFAULT_LIMIT = 500  # chunks; about 2 Q&A each -> ~1,000 training examples (about 1.5-2 hours)
QUESTIONS_PER_CHUNK = 2
MIN_GROUNDING = 0.7  # at least 70% of an answer's important words must be in its chunk
SEED = 42

Counter_t = dict[str, int]  # reason -> how many pairs were thrown away for it

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"pairs": {"type": "array", "items": {
        "type": "object",
        "properties": {"question": {"type": "string"}, "answer": {"type": "string"}},
        "required": ["question", "answer"]}}},
    "required": ["pairs"],
}

SYSTEM = (
    "You write practice questions for Pakistani students preparing for the MDCAT medical entry test "
    "(Biology, Chemistry, Physics). You are given one passage from their textbook.\n"
    "Write {n} different questions a student could ask a tutor about this passage, and answer each one.\n"
    "Rules:\n"
    "- Each answer uses ONLY facts written in the passage. Add nothing from your own knowledge.\n"
    "- Answers are 2 to 4 sentences of simple, correct English.\n"
    "- Ask about concepts, definitions, processes, causes, functions, formulas or units, as the MDCAT does.\n"
    "- Never mention 'the passage', 'the text' or 'the author'; ask as a student would.\n"
    "- Plain text only: no Markdown, no LaTeX, no $ signs. Write formulas inline, e.g. F = ma.\n"
    "- Ask only about facts the passage states clearly. Never combine unrelated sentences into one answer.\n"
    "- If the passage is a list of exercise questions, figure labels or unreadable text, reply with no pairs.\n"
    "Reply in JSON: {{\"pairs\": [{{\"question\": \"...\", \"answer\": \"...\"}}]}}"
)

CHECK_SCHEMA: dict[str, Any] = {
    "type": "object", "properties": {"correct": {"type": "boolean"}}, "required": ["correct"]}

CHECK_SYSTEM = (
    "You check answers for a medical entry test tutor. You are given a textbook passage, a question and an answer.\n"
    "Reply correct = true only if the passage clearly says what the answer says, the answer really answers the "
    "question, and nothing in the answer contradicts the passage. Otherwise reply correct = false.\n"
    "Reply in JSON: {\"correct\": true} or {\"correct\": false}"
)

REFERS_TO_SOURCE = re.compile(r"\b(the|this|given) (passage|text|excerpt|paragraph|author)\b|according to", re.I)
MARKUP = re.compile(r"\$|\*\*|\\\(|\\\[|^#", re.M)


def group_of(chunk: dict[str, Any]) -> str:
    """The syllabus topic, or the book when the chunk has no topic (no chunk was topic-tagged in
    the 2026-12-15 export, so the books keep every class and subject represented)."""
    return f"topic:{chunk['topicId']}" if chunk.get("topicId") else f"book:{chunk.get('source', '?')}"


def pick_chunks(chunks: list[dict[str, Any]], limit: int, seed: int = SEED) -> list[dict[str, Any]]:
    """Spread `limit` chunks evenly over the topics, or books (round robin), so every topic and every
    book gets questions, not just the ones with the most pages. The pick is the same on every run."""
    rng = random.Random(seed)
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for chunk in chunks:
        groups[group_of(chunk)].append(chunk)
    for group in groups.values():
        rng.shuffle(group)
    order = sorted(groups)
    rng.shuffle(order)
    picked: list[dict[str, Any]] = []
    while len(picked) < limit and any(groups[g] for g in order):
        for name in order:
            if groups[name] and len(picked) < limit:
                picked.append(groups[name].pop())
    return picked


def problem(pair: dict[str, Any], passage: str) -> Optional[str]:
    """Why a generated pair is not good enough to train on, or None if it is fine."""
    question = " ".join(str(pair.get("question", "")).split())
    answer = " ".join(str(pair.get("answer", "")).split())
    if not 15 <= len(question) <= 250 or not question.endswith("?"):
        return "question length or no question mark"
    if not 40 <= len(answer) <= 700:
        return "answer too short or too long"
    if REFERS_TO_SOURCE.search(question) or REFERS_TO_SOURCE.search(answer):
        return "mentions the passage"
    if MARKUP.search(answer):
        return "Markdown or LaTeX"
    if grounding(answer, passage) < MIN_GROUNDING:
        return "facts not from the passage"
    return None


def normalise(question: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", question.lower()))


def parse_pairs(reply: str) -> list[dict[str, Any]]:
    try:
        data = json.loads(reply)
    except ValueError:
        return []
    pairs = data.get("pairs") if isinstance(data, dict) else None
    return [p for p in pairs if isinstance(p, dict)] if isinstance(pairs, list) else []


def make_messages(chunk: dict[str, Any], n: int = QUESTIONS_PER_CHUNK) -> list[dict[str, str]]:
    topic = f"Syllabus topic: {chunk['topic']}\n" if chunk.get("topic") else ""
    return [{"role": "system", "content": SYSTEM.format(n=n)},
            {"role": "user", "content": f"Subject: {chunk['subject']}\n{topic}Passage:\n{trim(chunk['text'])}"}]


def check_messages(passage: str, question: str, answer: str) -> list[dict[str, str]]:
    return [{"role": "system", "content": CHECK_SYSTEM},
            {"role": "user", "content": f"Passage:\n{passage}\n\nQuestion: {question}\nAnswer: {answer}"}]


def parse_check(reply: str) -> bool:
    """True only for a clear {"correct": true}; anything else counts as a failed check."""
    try:
        data = json.loads(reply)
    except ValueError:
        return False
    return isinstance(data, dict) and data.get("correct") is True


def generate_for_chunk(chunk: dict[str, Any], ask: Callable[[list[dict[str, str]]], str],
                       seen: set[str], check: Optional[Callable[[list[dict[str, str]]], str]] = None
                       ) -> tuple[list[dict[str, Any]], Counter_t]:
    """Ask once, keep the good pairs. `seen` holds normalised questions already kept (no repeats).
    With `check`, every pair that passed the rules is checked against the passage once more."""
    passage = trim(chunk["text"])  # the same text the tutor will see at answer time
    kept: list[dict[str, Any]] = []
    rejected: Counter_t = {}
    for pair in parse_pairs(ask(make_messages(chunk))):
        reason = problem(pair, passage)
        key = normalise(str(pair.get("question", "")))
        if reason is None and key in seen:
            reason = "repeated question"
        if reason is None and check is not None and not parse_check(
                check(check_messages(passage, " ".join(str(pair["question"]).split()),
                                     " ".join(str(pair["answer"]).split())))):
            reason = "failed the answer check"
        if reason:
            rejected[reason] = rejected.get(reason, 0) + 1
            continue
        seen.add(key)
        answer = " ".join(str(pair["answer"]).split())
        kept.append({"question": " ".join(str(pair["question"]).split()), "answer": answer,
                     "grounding": round(grounding(answer, passage), 3)})
    return kept, rejected


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m finetune.generate_qa", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT, help=f"chunks to use (default {DEFAULT_LIMIT})")
    parser.add_argument("--generator", default=GENERATOR, help=f"Ollama model that writes the Q&A (default {GENERATOR})")
    args = parser.parse_args()

    if not CHUNKS_FILE.exists():
        raise SystemExit(f"{CHUNKS_FILE} not found. Run `python -m finetune.export_chunks` first.")
    chunks = list(read_jsonl(CHUNKS_FILE))
    done: set[str] = set()
    seen: set[str] = set()
    if QA_FILE.exists():
        for row in read_jsonl(QA_FILE):
            done.add(row["chunkId"])
            seen.update(normalise(p["question"]) for p in row["pairs"])
    todo = [c for c in pick_chunks(chunks, args.limit) if c["id"] not in done]
    print(f"{len(chunks)} chunks available, {len(done)} already done, {len(todo)} to go (generator: {args.generator})")

    def ask(messages: list[dict[str, str]]) -> str:
        reply, _ = chat(args.generator, messages, json_schema=SCHEMA, temperature=0.4, max_tokens=700)
        return reply

    def check(messages: list[dict[str, str]]) -> str:
        reply, _ = chat(args.generator, messages, json_schema=CHECK_SCHEMA, temperature=0.0, max_tokens=20)
        return reply

    total_kept, rejected_all, started = 0, {}, time.perf_counter()
    for i, chunk in enumerate(todo, 1):
        kept, rejected = generate_for_chunk(chunk, ask, seen, check)
        append_jsonl(QA_FILE, {"chunkId": chunk["id"], "generator": args.generator, "pairs": kept})
        total_kept += len(kept)
        for reason, count in rejected.items():
            rejected_all[reason] = rejected_all.get(reason, 0) + count
        if i % 10 == 0 or i == len(todo):
            per_chunk = (time.perf_counter() - started) / i
            left = (len(todo) - i) * per_chunk / 60
            print(f"  {i}/{len(todo)} chunks, {total_kept} Q&A kept, about {left:.0f} min left")
    print(f"Done: {total_kept} new Q&A in {QA_FILE}")
    if rejected_all:
        print("  thrown away: " + ", ".join(f"{count} {reason}" for reason, count in sorted(rejected_all.items())))


if __name__ == "__main__":
    main()
