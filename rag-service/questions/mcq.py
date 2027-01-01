"""One generated MCQ: the prompts, and the checks it must pass before it reaches students.

Kept free of database and network code so every rule can be unit tested.
"""

from __future__ import annotations

import json
import random
import re
from typing import Any, Optional

from finetune.common import content_words, grounding

OPTIONS = 4
MIN_EXPLANATION_GROUNDING = 0.6  # most of the explanation's important words must come from the passage
MIN_ANSWER_GROUNDING = 0.5  # ... and of the correct option's words
PASSAGE_CHARS = 1600  # long enough for 2 questions, short enough for a small model

MCQ_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "question": {"type": "string"},
                    "options": {"type": "array", "items": {"type": "string"}, "minItems": OPTIONS, "maxItems": OPTIONS},
                    "answer": {"type": "integer", "minimum": 0, "maximum": OPTIONS - 1},
                    "explanation": {"type": "string"},
                },
                "required": ["question", "options", "answer", "explanation"],
            },
        }
    },
    "required": ["questions"],
}

SYSTEM = (
    "You write multiple-choice questions (MCQs) for Pakistani students preparing for the MDCAT medical entry test. "
    "You are given one passage from their textbook and the syllabus topic it belongs to.\n"
    "Write up to {n} MCQs about the topic, using this passage.\n"
    "Rules:\n"
    "- Ask only about facts the passage states clearly. Add nothing from your own knowledge.\n"
    "- Exactly 4 options. Exactly one is correct according to the passage; the other three are plausible "
    "but clearly wrong according to the passage.\n"
    "- Never use 'all of the above', 'none of the above' or 'both A and B'.\n"
    "- The question must make sense on its own: never mention 'the passage', 'the text' or 'the author'.\n"
    "- answer is the index of the correct option: 0, 1, 2 or 3.\n"
    "- explanation: one or two sentences saying why the correct option is right, in the passage's words.\n"
    "- Plain text only: no Markdown, no LaTeX, no $ signs.\n"
    "- If the passage is a list of exercise questions, figure labels or unreadable text, or does not cover the "
    "topic, reply with no questions.\n"
    "Reply in JSON: {{\"questions\": [{{\"question\": \"...\", \"options\": [\"...\", \"...\", \"...\", \"...\"], "
    "\"answer\": 0, \"explanation\": \"...\"}}]}}"
)

CHECK_SCHEMA: dict[str, Any] = {
    "type": "object", "properties": {"answer": {"type": "integer"}}, "required": ["answer"]}

CHECK_SYSTEM = (
    "You answer one MDCAT multiple-choice question using ONLY the textbook passage given. "
    "Reply with the index of the correct option (0, 1, 2 or 3) in JSON: {\"answer\": 0}"
)

REFERS_TO_SOURCE = re.compile(r"\b(the|this|given|above) (passage|text|excerpt|paragraph|author)\b|according to the", re.I)
MARKUP = re.compile(r"\$|\*\*|\\\(|\\\[|^#", re.M)
LAZY_OPTION = re.compile(r"\b(all|none) of the (above|these)\b|\bboth\b.+\band\b|^[a-d] and [a-d]$", re.I)


def trim(text: str, limit: int = PASSAGE_CHARS) -> str:
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    cut = text[:limit]
    end = cut.rfind(". ")
    return cut[: end + 1] if end > limit // 2 else cut


def clean(value: Any) -> str:
    return " ".join(str(value).split())


def normalise(stem: str) -> str:
    """Two questions with the same words (any case, any punctuation) count as the same question."""
    return " ".join(re.findall(r"[a-z0-9]+", stem.lower()))


def generate_messages(subject: str, topic: str, passage: str, n: int) -> list[dict[str, str]]:
    return [{"role": "system", "content": SYSTEM.format(n=n)},
            {"role": "user", "content": f"Subject: {subject}\nSyllabus topic: {topic}\nPassage:\n{passage}"}]


def check_messages(passage: str, stem: str, options: list[str]) -> list[dict[str, str]]:
    lines = "\n".join(f"{i}. {o}" for i, o in enumerate(options))
    return [{"role": "system", "content": CHECK_SYSTEM},
            {"role": "user", "content": f"Passage:\n{passage}\n\nQuestion: {stem}\nOptions:\n{lines}"}]


def parse_questions(reply: str) -> list[dict[str, Any]]:
    try:
        data = json.loads(reply)
    except ValueError:
        return []
    items = data.get("questions") if isinstance(data, dict) else None
    return [q for q in items if isinstance(q, dict)] if isinstance(items, list) else []


def parse_check(reply: str) -> Optional[int]:
    try:
        data = json.loads(reply)
    except ValueError:
        return None
    answer = data.get("answer") if isinstance(data, dict) else None
    return answer if isinstance(answer, int) and not isinstance(answer, bool) else None


def option_grounded(option: str, passage: str) -> bool:
    """The correct option must come from the passage: most of its words, or (for short answers such as
    '3 Na+ out' or 'ATP') the text itself."""
    if content_words(option):
        return grounding(option, passage) >= MIN_ANSWER_GROUNDING
    return option.lower().strip(" .") in passage.lower()


def problem(item: dict[str, Any], passage: str) -> Optional[str]:
    """Why a generated MCQ is not good enough for students, or None if it passes every rule."""
    stem = clean(item.get("question", ""))
    options = item.get("options")
    answer = item.get("answer")
    explanation = clean(item.get("explanation", ""))
    if not 15 <= len(stem) <= 300:
        return "question too short or too long"
    if not isinstance(options, list) or len(options) != OPTIONS:
        return "not exactly 4 options"
    opts = [clean(o) for o in options]
    if any(not 1 <= len(o) <= 160 for o in opts):
        return "empty or very long option"
    if len({o.lower().strip(" .") for o in opts}) != OPTIONS:
        return "repeated option"
    if not isinstance(answer, int) or isinstance(answer, bool) or not 0 <= answer < OPTIONS:
        return "no valid answer index"
    if any(LAZY_OPTION.search(o) for o in opts):
        return "'all/none of the above' style option"
    if REFERS_TO_SOURCE.search(stem):
        return "mentions the passage"
    if MARKUP.search(stem) or any(MARKUP.search(o) for o in opts) or MARKUP.search(explanation):
        return "Markdown or LaTeX"
    if not 20 <= len(explanation) <= 500:
        return "explanation too short or too long"
    if not option_grounded(opts[answer], passage):
        return "answer not in the passage"
    if grounding(explanation, passage) < MIN_EXPLANATION_GROUNDING:
        return "explanation not from the passage"
    return None


def shuffled(options: list[str], answer: int, rng: random.Random) -> tuple[list[str], int]:
    """Shuffle the options so the key is not always in the same place (models favour option A)."""
    order = list(range(len(options)))
    rng.shuffle(order)
    return [options[i] for i in order], order.index(answer)
