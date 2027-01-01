"""REQ-EVL-5: the team reviews 50 generated MCQs: correct key, exactly one correct option, syllabus relevance.

    python -m evaluation.mcq_review export            # data/evaluation/mcq_review.csv (50 random AI-generated MCQs)
    python -m evaluation.mcq_review score FILE.csv    # after both reviewers filled their columns

Each reviewer (r1 = Sonia, r2 = Vishaka, or anyone) fills y or n in their three columns. An MCQ is
"acceptable" for a reviewer when all three are y. Open the CSV in Excel or Google Sheets, fill it, save as CSV.
"""

from __future__ import annotations

import argparse
import random
from pathlib import Path
from typing import Any, Optional

DEFAULT_COUNT = 50
CHECKS = ["key_correct", "one_correct_option", "syllabus_relevant"]
REVIEWERS = ["r1", "r2"]
COLUMNS = (["id", "subject", "topic", "question", "A", "B", "C", "D", "key", "explanation", "source_passage"]
           + [f"{r}_{c}" for r in REVIEWERS for c in CHECKS] + ["notes"])


def to_row(q: dict[str, Any], topic: str, subject: str, passage: str) -> dict[str, Any]:
    row = {"id": str(q["_id"]), "subject": subject, "topic": topic, "question": q["stem"], "key": "ABCD"[q["answerKey"]],
           "explanation": q.get("explanation", ""), "source_passage": " ".join(passage.split())[:1200]}
    row.update({"ABCD"[i]: o for i, o in enumerate(q["options"][:4])})
    return row


def yes(value: Optional[str]) -> Optional[bool]:
    v = (value or "").strip().lower()
    return True if v in {"y", "yes", "1", "true"} else False if v in {"n", "no", "0", "false"} else None


def score_rows(rows: list[dict[str, str]]) -> dict[str, Any]:
    """Acceptance rate per reviewer (rows the reviewer fully filled) and for both together, plus agreement."""
    result: dict[str, Any] = {}
    verdicts: dict[str, dict[int, bool]] = {}
    for r in REVIEWERS:
        verdicts[r] = {}
        for i, row in enumerate(rows):
            marks = [yes(row.get(f"{r}_{c}")) for c in CHECKS]
            if all(m is not None for m in marks):
                verdicts[r][i] = all(marks)
        done = verdicts[r]
        result[r] = {"reviewed": len(done), "acceptable": sum(done.values()) / len(done) if done else None}
    both = [i for i in verdicts[REVIEWERS[0]] if i in verdicts[REVIEWERS[1]]]
    result["both"] = {
        "reviewed": len(both),
        "acceptable": sum(verdicts["r1"][i] and verdicts["r2"][i] for i in both) / len(both) if both else None,
        "agreement": sum(verdicts["r1"][i] == verdicts["r2"][i] for i in both) / len(both) if both else None,
    }
    return result


def report(result: dict[str, Any]) -> str:
    pct = lambda v: "n/a" if v is None else f"{v:.0%}"  # noqa: E731
    lines = ["# Generated MCQ review (SRS REQ-EVL-5)", "", "| Reviewer | MCQs reviewed | Acceptable |", "|---|---|---|"]
    for r in REVIEWERS:
        lines.append(f"| {r} | {result[r]['reviewed']} | {pct(result[r]['acceptable'])} |")
    b = result["both"]
    lines.append(f"| both (acceptable to both) | {b['reviewed']} | {pct(b['acceptable'])} |")
    lines += ["", f"Agreement between reviewers: {pct(b['agreement'])}. Target: at least 80% acceptable (REQ-EVL-7).",
              "Acceptable = key correct, exactly one correct option, and relevant to the MDCAT syllabus."]
    return "\n".join(lines) + "\n"


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m evaluation.mcq_review", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("export", help="write the review sheet")
    export.add_argument("--count", type=int, default=DEFAULT_COUNT)
    scorer = sub.add_parser("score", help="score a filled review sheet")
    scorer.add_argument("file", type=Path)
    args = parser.parse_args(argv)

    from evaluation.common import OUT_DIR, read_csv, save_report, write_csv

    if args.command == "score":
        text = report(score_rows(read_csv(args.file)))
        print(text)
        print(f"Saved {save_report('mcq_review.md', text)}")
        return 0

    from config import load_settings
    from ingestion.store import connect

    client, db = connect(load_settings().mongodb_uri)
    try:
        bank = list(db.questions.find({"aiGenerated": True}))
        if not bank:
            print("No AI-generated questions yet. Run `python -m questions.generate` first.")
            return 1
        picked = random.Random(5).sample(bank, min(args.count, len(bank)))
        topics = {t["_id"]: t for t in db.topics.find({"_id": {"$in": [q["topicId"] for q in picked]}})}
        subjects = {s["_id"]: s["name"] for s in db.subjects.find()}
        chunk_ids = [q["sourceChunkIds"][0] for q in picked if q.get("sourceChunkIds")]
        texts = {c["_id"]: c["text"] for c in db.chunks.find({"_id": {"$in": chunk_ids}}, {"text": 1})}
        rows = []
        for q in picked:
            t = topics.get(q["topicId"], {})
            passage = texts.get(q["sourceChunkIds"][0], "") if q.get("sourceChunkIds") else ""
            rows.append(to_row(q, t.get("name", "?"), subjects.get(t.get("subjectId"), "?"), passage))
    finally:
        client.close()
    path = OUT_DIR / "mcq_review.csv"
    write_csv(path, rows, COLUMNS)
    print(f"Saved {len(rows)} MCQs to {path}. Each reviewer fills y/n in their columns; then run: "
          f"python -m evaluation.mcq_review score {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
