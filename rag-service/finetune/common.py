"""Shared by the fine-tuning scripts: file locations, JSON Lines files, and one Ollama chat call."""

from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any, Iterable, Iterator, Optional

import httpx

from config import REPO_ROOT

# data/ is git-ignored, so the generated files never reach GitHub
OUT_DIR = REPO_ROOT / "data" / "finetune"
CHUNKS_FILE = OUT_DIR / "chunks.jsonl"
QA_FILE = OUT_DIR / "qa.jsonl"
TRAIN_FILE = OUT_DIR / "train.jsonl"
VAL_FILE = OUT_DIR / "val.jsonl"
TEST_FILE = OUT_DIR / "test.jsonl"

OLLAMA_URL = "http://localhost:11434"
BASE_MODEL = "llama3.2:3b"  # the model we fine-tune (Ollama's copy of Llama 3.2 3B Instruct)
TUNED_MODEL = "medprep-tutor"  # our fine-tuned model, after `ollama create`

# Short common words, left out when comparing an answer with its passage
STOPWORDS = frozenset("""
a an the and or but if of to in on at by for with from as is are was were be been being this that these those it its
which who whom whose what when where why how than then there their they them we our you your he she his her not no
can could may might must shall should will would do does did has have had also such into onto over under about
between through during each other some any all most more less very only same so too just both either neither
""".split())

WORD = re.compile(r"[a-z0-9]+")


def read_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    """Each line one JSON object; blank lines are skipped."""
    with path.open(encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)


def write_jsonl(path: Path, rows: Iterable[dict[str, Any]]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
            count += 1
    return count


def append_jsonl(path: Path, row: dict[str, Any]) -> None:
    """One line, flushed at once: a stopped run loses at most the line being written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def content_words(text: str) -> list[str]:
    """Lowercase words of 3+ letters that are not stopwords: what an answer is really about."""
    return [w for w in WORD.findall(text.lower()) if len(w) >= 3 and w not in STOPWORDS]


def grounding(answer: str, passage: str) -> float:
    """Share of the answer's content words that also appear in the passage (0..1).
    1.0 = every important word comes from the textbook; low = the model added its own facts."""
    words = content_words(answer)
    if not words:
        return 0.0
    passage_words = set(content_words(passage))
    return sum(1 for w in words if w in passage_words) / len(words)


def chat(model: str, messages: list[dict[str, str]], *, url: str = OLLAMA_URL, json_schema: Optional[dict[str, Any]] = None,
         temperature: float = 0.2, max_tokens: int = 500, timeout: float = 180.0,
         client: Optional[httpx.Client] = None) -> tuple[str, float]:
    """One Ollama /api/chat call. Returns (reply text, seconds taken). Raises RuntimeError with
    a plain explanation when Ollama is not running or the model is missing."""
    body: dict[str, Any] = {"model": model, "stream": False, "keep_alive": "30m", "messages": messages,
                            "options": {"temperature": temperature, "num_predict": max_tokens, "num_ctx": 4096}}
    if json_schema is not None:
        body["format"] = json_schema  # Ollama's structured output: the reply must match this JSON schema
    own_client = client is None
    http = client or httpx.Client(timeout=timeout)
    started = time.perf_counter()
    try:
        response = http.post(f"{url.rstrip('/')}/api/chat", json=body)
    except httpx.TransportError as exc:
        raise RuntimeError(f"Cannot reach Ollama at {url} ({type(exc).__name__}). "
                           "Start the Ollama app (or run `ollama serve`) and try again.") from None
    finally:
        if own_client:
            http.close()
    seconds = time.perf_counter() - started
    if response.status_code == 404:
        raise RuntimeError(f"Ollama has no model {model!r}. Run `ollama pull {model}` "
                           f"(or `ollama create {TUNED_MODEL} -f finetune/Modelfile` for the fine-tuned one).")
    if response.status_code != 200:
        raise RuntimeError(f"Ollama answered HTTP {response.status_code}: {response.text[:200]}")
    return str(response.json()["message"]["content"]), seconds
