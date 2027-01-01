"""Shared by the evaluation scripts: the test set, output folder, and small file helpers."""

from __future__ import annotations

import csv
import random
import re
from pathlib import Path
from typing import Any, Iterable, Optional

from config import REPO_ROOT
from finetune.common import TEST_FILE, read_jsonl

OUT_DIR = REPO_ROOT / "data" / "evaluation"
QUESTION_LINE = re.compile(r"Student's question:\s*(.+?)\s*\n\s*\nAnswer", re.S)


def load_testset(path: Path = TEST_FILE, limit: Optional[int] = None, seed: int = 7) -> list[dict[str, Any]]:
    """REQ-EVL-1: the test questions with a reference answer and the source passage they were written from.

    They come from the fine-tuning TEST split (data/finetune/test.jsonl): textbook passages neither model was
    trained on. `chunkId` is the passage the question was written from: the passage retrieval should find.
    Only answerable questions are used (not the "not covered" ones)."""
    rows = []
    for row in read_jsonl(path):
        meta = row.get("meta", {})
        if meta.get("kind") != "answer":
            continue
        user = next((m["content"] for m in row.get("messages", []) if m.get("role") == "user"), "")
        match = QUESTION_LINE.search(user)
        if not match:
            continue
        rows.append({"question": " ".join(match.group(1).split()), "reference": meta.get("reference", ""),
                     "chunkId": meta.get("chunkId", "")})
    if limit is not None and limit < len(rows):
        rows = random.Random(seed).sample(rows, limit)
    return rows


def write_csv(path: Path, rows: Iterable[dict[str, Any]], columns: list[str]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow(row)
            n += 1
    return n


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8-sig") as f:  # -sig: Excel adds a BOM when it saves
        return list(csv.DictReader(f))


def save_report(name: str, text: str) -> Path:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / name
    path.write_text(text, encoding="utf-8")
    return path
