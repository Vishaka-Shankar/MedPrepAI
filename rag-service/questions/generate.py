"""Fill the question bank (SRS 4.4, REQ-PRQ-5): MCQs generated from textbook passages, per syllabus topic.

    python -m questions.generate                          # every topic up to 10 questions (resumable)
    python -m questions.generate --per-topic 5            # a quicker first pass
    python -m questions.generate --subject biology --topic Enzymes --dry-run   # print, save nothing

For each topic (from `npm run db:seed-topics`):
1. Find textbook passages with the search the tutor uses: the topic name and each of its syllabus
   subtopics (config/mdcat-syllabus-2025.json), inside the topic's subject. Exercise pages, OCR noise
   and very short chunks are skipped (the same filter as the fine-tuning data).
2. Ask the local model (Ollama, default llama3.1:8b) for up to 2 MCQs per passage, with an explanation.
3. Keep an MCQ only if it passes every rule in questions/mcq.py (4 different options, one valid key,
   no "all of the above", the correct option and the explanation come from the passage, no repeats)
   AND the model, asked again without the key, picks the same answer from the passage.
4. Shuffle the options and save it in `questions` with aiGenerated = true, the topic, and the passage's
   chunk id (the explanation's citation).

Re-running only tops up topics that have fewer than --per-topic questions; passages already used for a
topic are not used again.
"""

from __future__ import annotations

import argparse
import json
import random
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from bson import ObjectId
from pymongo.database import Database

from config import REPO_ROOT
from finetune.export_chunks import drop_reason
from questions.mcq import (CHECK_SCHEMA, MCQ_SCHEMA, check_messages, clean, generate_messages, normalise, parse_check,
                           parse_questions, problem, shuffled, trim)

SYLLABUS_FILE = REPO_ROOT / "config" / "mdcat-syllabus-2025.json"
GENERATOR = "llama3.1:8b"  # the same local model that wrote the fine-tuning questions
DEFAULT_PER_TOPIC = 10  # SRS TBD-7: the minimum number of questions a topic should have
PER_PASSAGE = 2
MAX_PASSAGES = 14  # per topic and run; stops a topic with poor passages from running for ever
HITS_PER_QUERY = 4
SEED = 42

Ask = Callable[[list[dict[str, str]], dict[str, Any]], str]


@dataclass
class Passage:
    chunk_id: ObjectId
    text: str


@dataclass
class TopicTask:
    topic_id: ObjectId
    subject_id: ObjectId
    subject: str
    name: str
    subtopics: list[str]
    existing: int = 0
    used_chunks: set[str] = field(default_factory=set)
    seen_stems: set[str] = field(default_factory=set)


def load_subtopics(path=SYLLABUS_FILE) -> dict[tuple[str, str], list[str]]:
    """(subject code, unit name) -> its subtopics, from the syllabus file the backend seeds topics from."""
    data = json.loads(path.read_text(encoding="utf-8"))
    return {(s["code"], u["name"]): list(u.get("subtopics", [])) for s in data["subjects"] for u in s["units"]}


def load_tasks(db: Database, subtopics: dict[tuple[str, str], list[str]], subject: Optional[str] = None,
               topic: Optional[str] = None) -> list[TopicTask]:
    """The topics to work on, with what the bank already holds for each (for resuming and no repeats)."""
    subjects = {s["_id"]: s for s in db.subjects.find({"code": {"$in": ["BIO", "CHEM", "PHY"]}})}
    tasks = []
    for t in db.topics.find({"weightage": {"$gt": 0}, "subjectId": {"$in": list(subjects)}}).sort("_id", 1):
        s = subjects[t["subjectId"]]
        if subject and s["name"].lower() != subject.lower():
            continue
        if topic and topic.lower() not in t["name"].lower():
            continue
        task = TopicTask(topic_id=t["_id"], subject_id=s["_id"], subject=s["name"], name=t["name"],
                         subtopics=subtopics.get((s["code"], t["name"]), []))
        for q in db.questions.find({"topicId": t["_id"]}, {"stem": 1, "sourceChunkIds": 1}):
            task.existing += 1
            task.seen_stems.add(normalise(q.get("stem", "")))
            task.used_chunks.update(str(c) for c in q.get("sourceChunkIds", []))
        tasks.append(task)
    return tasks


def find_passages(search: Callable[..., list[Any]], task: TopicTask, max_passages: int = MAX_PASSAGES) -> list[Passage]:
    """Textbook passages for a topic: the best hits for the topic name and for each subtopic, taken in
    turns so the questions cover the whole unit, not only its first subtopic."""
    queries = [task.name] + [f"{task.name}: {s}" for s in task.subtopics]
    results = [search(q, HITS_PER_QUERY, task.subject_id) for q in queries]
    passages: list[Passage] = []
    seen: set[str] = set(task.used_chunks)
    for rank in range(HITS_PER_QUERY):
        for hits in results:
            if rank >= len(hits) or len(passages) >= max_passages:
                continue
            hit = hits[rank]
            key = str(hit.chunk_id)
            if key in seen or hit.source_type != "textbook" or drop_reason(" ".join(hit.text.split())):
                continue
            seen.add(key)
            passages.append(Passage(chunk_id=hit.chunk_id, text=hit.text))
    return passages


def generate_for_topic(task: TopicTask, passages: list[Passage], ask: Ask, check: Ask, target: int,
                       rng: random.Random, rejected: Counter) -> list[dict[str, Any]]:
    """New question documents for one topic, until it holds `target` questions or the passages run out."""
    docs: list[dict[str, Any]] = []
    for passage in passages:
        need = target - task.existing - len(docs)
        if need <= 0:
            break
        text = trim(passage.text)
        for item in parse_questions(ask(generate_messages(task.subject, task.name, text, min(PER_PASSAGE, need)), MCQ_SCHEMA)):
            reason = problem(item, text)
            key = normalise(clean(item.get("question", "")))
            if reason is None and key in task.seen_stems:
                reason = "repeated question"
            options = [clean(o) for o in item.get("options", [])] if reason is None else []
            if reason is None and parse_check(check(check_messages(text, clean(item["question"]), options), CHECK_SCHEMA)) != item["answer"]:
                reason = "failed the answer check"
            if reason:
                rejected[reason] += 1
                continue
            options, answer_key = shuffled(options, item["answer"], rng)
            now = datetime.now(timezone.utc)
            docs.append({"topicId": task.topic_id, "sourceChunkIds": [passage.chunk_id], "stem": clean(item["question"]),
                         "options": options, "answerKey": answer_key, "explanation": clean(item["explanation"]),
                         "aiGenerated": True, "createdAt": now, "updatedAt": now})
            task.seen_stems.add(key)
            if task.existing + len(docs) >= target:
                break
    return docs


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m questions.generate", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--per-topic", type=int, default=DEFAULT_PER_TOPIC, help="questions each topic should have")
    parser.add_argument("--subject", choices=["biology", "chemistry", "physics"])
    parser.add_argument("--topic", help="only topics whose name contains this text, e.g. Enzymes")
    parser.add_argument("--model", default=GENERATOR, help=f"Ollama model (default {GENERATOR})")
    parser.add_argument("--dry-run", action="store_true", help="print the questions, save nothing")
    args = parser.parse_args(argv)

    # Heavy imports here, so `--help` and the unit tests stay fast
    import retrieval
    from config import load_settings
    from finetune.common import chat
    from ingestion.embedding import load_embedder
    from ingestion.store import connect

    settings = load_settings()
    client, db = connect(settings.mongodb_uri)
    try:
        tasks = load_tasks(db, load_subtopics(), args.subject, args.topic)
        if not tasks:
            print("No syllabus topics found. Run `npm run db:seed-topics` in backend/ first (or check --subject/--topic).")
            return 1
        todo = [t for t in tasks if t.existing < args.per_topic]
        print(f"{len(tasks)} topics; {len(todo)} need questions (target {args.per_topic} each). Model: {args.model}")
        print("Loading the embedding model ...")
        embedder = load_embedder(settings)

        def search(query: str, limit: int, subject_id: ObjectId) -> list[Any]:
            return retrieval.search(db.chunks, embedder, settings, query, limit=limit, subject_id=subject_id)

        def ask(messages: list[dict[str, str]], schema: dict[str, Any]) -> str:
            return chat(args.model, messages, json_schema=schema, temperature=0.4, max_tokens=900)[0]

        def check(messages: list[dict[str, str]], schema: dict[str, Any]) -> str:
            return chat(args.model, messages, json_schema=schema, temperature=0.0, max_tokens=50)[0]

        rng = random.Random(SEED)
        rejected: Counter = Counter()
        saved = 0
        started = time.perf_counter()
        for i, task in enumerate(todo, 1):
            passages = find_passages(search, task)
            docs = generate_for_topic(task, passages, ask, check, args.per_topic, rng, rejected)
            if args.dry_run:
                for d in docs:
                    print(f"  Q: {d['stem']}")
                    for j, o in enumerate(d["options"]):
                        print(f"     {'*' if j == d['answerKey'] else ' '} {'ABCD'[j]}. {o}")
                    print(f"     why: {d['explanation']}")
            elif docs:
                db.questions.insert_many(docs)
            saved += len(docs)
            minutes = (time.perf_counter() - started) / 60
            print(f"[{i}/{len(todo)}] {task.subject} / {task.name}: +{len(docs)} "
                  f"(now {task.existing + len(docs)}, {len(passages)} passages)  {minutes:.0f} min", flush=True)
        verb = "would be saved" if args.dry_run else "saved"
        print(f"\nDone: {saved} questions {verb}.")
        if rejected:
            print("Thrown away: " + ", ".join(f"{n} {reason}" for reason, n in rejected.most_common()))
        if not args.dry_run:
            below = [f"{t.name} ({n})" for t in todo
                     if (n := db.questions.count_documents({"topicId": t.topic_id})) < args.per_topic]
            if below:
                print(f"Below target (run again to top up; some topics have few textbook passages): {', '.join(below)}")
        return 0
    finally:
        client.close()


if __name__ == "__main__":
    raise SystemExit(main())
