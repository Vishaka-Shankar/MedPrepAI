"""Step 1: copy the textbook chunks (with subject and syllabus topic) from MongoDB to
data/finetune/chunks.jsonl, so the next steps work offline and always see the same chunks.

    python -m finetune.export_chunks

Only textbook chunks are used (the syllabus file names topics and past papers ask questions;
neither explains anything), only real ones (not the sample data), and only chunks that teach
something: long enough, not an end-of-chapter exercise page, and not OCR noise.
"""

from __future__ import annotations

import argparse
import re
from collections import Counter
from typing import Any, Iterable, Optional

from config import load_settings
from finetune.common import CHUNKS_FILE, write_jsonl
from ingestion.store import connect

MIN_CHARS = 300  # shorter chunks are headings, captions or lists: not enough for a question and answer
# End-of-chapter exercise pages (MCQs, short/long questions) teach nothing: questions generated from them
# had wrong answers in the first trial (2026-12-15), e.g. the MCQ options were read as facts.
EXERCISE_HEADINGS = re.compile(
    r"multiple choice|\bMCQs?\b|short answer|long answer|short questions|long questions|\bERQs?\b|\bCRQs?\b|"
    r"\bSRQs?\b|encircle the correct|tick mark|fill in the blanks?|review questions|numerical problems|"
    r"end of unit questions", re.I)
EXERCISE_CAPS = re.compile(r"\bEXERCISE\b|Exercise Questions")  # case-sensitive: "during exercise" is biology
OPTION_RUN = re.compile(r"\(?\b[aA]\)\s*[^()\n]{1,90}?\(?\b[bB]\)\s*[^()\n]{1,90}?\(?\b[cC]\)")  # (a) .. (b) .. (c)
MIN_WORDINESS = 0.35  # below this, OCR turned equations or diagrams into noise (1% of the 3,466 chunks)

PIPELINE: list[dict[str, Any]] = [
    {"$match": {"isSample": {"$ne": True}}},
    {"$lookup": {"from": "source_documents", "localField": "docId", "foreignField": "_id", "as": "doc"}},
    {"$match": {"doc.type": "textbook"}},
    {"$lookup": {"from": "subjects", "localField": "subjectId", "foreignField": "_id", "as": "subject"}},
    {"$lookup": {"from": "topics", "localField": "topicId", "foreignField": "_id", "as": "topic"}},
    {"$project": {"page": 1, "text": 1, "topicId": 1,
                  "source": {"$first": "$doc.source"}, "subject": {"$first": "$subject.name"},
                  "topic": {"$first": "$topic.name"}}},
]


def to_record(row: dict[str, Any]) -> dict[str, Any]:
    """The fields the next steps need, as plain JSON (ObjectIds become strings)."""
    return {
        "id": str(row["_id"]),
        "source": row.get("source") or "?",
        "page": row.get("page"),
        "subject": row.get("subject") or "?",
        "topicId": str(row["topicId"]) if row.get("topicId") else None,
        "topic": row.get("topic"),
        "text": " ".join(str(row.get("text", "")).split()),
    }


def wordiness(text: str) -> float:
    """Share of the tokens that look like ordinary words (a capital or small letter, then 2+ small letters)."""
    tokens = text.split()
    words = sum(1 for t in tokens if re.fullmatch(r"[A-Za-z][a-z]{2,}[.,;:]?", t))
    return words / len(tokens) if tokens else 0.0


def drop_reason(text: str) -> Optional[str]:
    """Why a chunk is not used for training, or None if it teaches something."""
    if len(text) < MIN_CHARS:
        return "too short"
    if EXERCISE_HEADINGS.search(text) or EXERCISE_CAPS.search(text) or len(OPTION_RUN.findall(text)) >= 2:
        return "exercise page"
    if wordiness(text) < MIN_WORDINESS:
        return "unreadable OCR"
    return None


def keep(record: dict[str, Any]) -> bool:
    return drop_reason(record["text"]) is None


def export(rows: Iterable[dict[str, Any]], dropped: Optional[Counter] = None) -> list[dict[str, Any]]:
    kept = []
    for record in (to_record(row) for row in rows):
        reason = drop_reason(record["text"])
        if reason is None:
            kept.append(record)
        elif dropped is not None:
            dropped[reason] += 1
    return kept


def main() -> None:
    argparse.ArgumentParser(prog="python -m finetune.export_chunks", description=__doc__).parse_args()
    client, db = connect(load_settings().mongodb_uri)
    try:
        dropped: Counter = Counter()
        records = export(db.chunks.aggregate(PIPELINE), dropped)
    finally:
        client.close()
    write_jsonl(CHUNKS_FILE, records)
    subjects = Counter(r["subject"] for r in records)
    topics = {r["topicId"] for r in records if r["topicId"]}
    untagged = sum(1 for r in records if not r["topicId"])
    print(f"Saved {len(records)} textbook chunks to {CHUNKS_FILE}")
    print("  by subject: " + ", ".join(f"{name} {count}" for name, count in sorted(subjects.items())))
    print(f"  syllabus topics covered: {len(topics)} ({untagged} chunks have no topic)")
    if dropped:
        print("  left out: " + ", ".join(f"{count} {reason}" for reason, count in sorted(dropped.items())))


if __name__ == "__main__":
    main()
