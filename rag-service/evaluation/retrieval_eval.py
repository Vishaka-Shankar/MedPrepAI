"""REQ-EVL-2: how well does search find the right textbook passage? Dense search vs a BM25 keyword baseline.

    python -m evaluation.retrieval_eval              # all test questions (about 90)
    python -m evaluation.retrieval_eval --limit 30   # quicker

For each test question we know the passage it was written from (evaluation.common.load_testset). Both
methods search ALL textbook chunks (no subject filter) and return a ranked list of 10:
- dense: the tutor's own vector search (retrieval.search on Atlas, the configured embedding model)
- BM25:  classic keyword ranking (rank-bm25) over the same chunks' text
Recall@k = share of questions whose passage is in the top k; MRR = mean of 1/rank (0 if not in the top 10).
Writes data/evaluation/retrieval_eval.md.
"""

from __future__ import annotations

import argparse
import re
from typing import Callable, Optional, Sequence

from finetune.common import STOPWORDS

TOP = 10
TOKEN = re.compile(r"[a-z0-9]+")


def tokenize(text: str) -> list[str]:
    """Lowercase words without stopwords; numbers are kept (units and values matter in physics)."""
    return [w for w in TOKEN.findall(text.lower()) if w not in STOPWORDS]


class Bm25Search:
    """BM25 over a fixed list of (chunk id, text)."""

    def __init__(self, chunks: Sequence[tuple[str, str]]) -> None:
        from rank_bm25 import BM25Okapi

        self.ids = [cid for cid, _ in chunks]
        self.bm25 = BM25Okapi([tokenize(text) for _, text in chunks])

    def __call__(self, question: str, k: int = TOP) -> list[str]:
        scores = self.bm25.get_scores(tokenize(question))
        best = sorted(range(len(scores)), key=lambda i: (-scores[i], i))[:k]
        return [self.ids[i] for i in best]


def rank_of(target: str, ranked: list[str]) -> Optional[int]:
    """1-based position of the target passage, or None when it is not in the list."""
    return ranked.index(target) + 1 if target in ranked else None


def recall_at(ranks: list[Optional[int]], k: int) -> float:
    return sum(1 for r in ranks if r is not None and r <= k) / len(ranks) if ranks else 0.0


def mrr(ranks: list[Optional[int]]) -> float:
    return sum(1 / r for r in ranks if r is not None) / len(ranks) if ranks else 0.0


def evaluate(questions: list[dict[str, str]], methods: dict[str, Callable[[str], list[str]]]) -> dict[str, dict[str, float]]:
    results = {}
    for name, search in methods.items():
        ranks = [rank_of(q["chunkId"], search(q["question"])) for q in questions]
        results[name] = {"recall@3": recall_at(ranks, 3), "recall@5": recall_at(ranks, 5), "mrr": mrr(ranks)}
    return results


def report(results: dict[str, dict[str, float]], count: int, model: str) -> str:
    lines = ["# Retrieval: dense search vs BM25 (SRS REQ-EVL-2)", "",
             f"{count} test questions; each method searches all textbook chunks and returns its top {TOP}.", "",
             "| Method | Recall@3 | Recall@5 | MRR |", "|---|---|---|---|"]
    for name, r in results.items():
        lines.append(f"| {name} | {r['recall@3']:.2f} | {r['recall@5']:.2f} | {r['mrr']:.2f} |")
    lines += ["", f"Dense = the tutor's vector search ({model}). Target: Recall@5 of at least 0.80 (REQ-EVL-7).",
              "The 'right' passage is the one the test question was written from; another passage that also answers "
              "it counts as a miss, so these numbers are a lower bound."]
    return "\n".join(lines) + "\n"


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m evaluation.retrieval_eval", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, help="use only this many test questions")
    args = parser.parse_args(argv)

    import retrieval
    from config import load_settings
    from evaluation.common import load_testset, save_report
    from ingestion.embedding import load_embedder
    from ingestion.store import connect

    questions = load_testset(limit=args.limit)
    settings = load_settings()
    client, db = connect(settings.mongodb_uri)
    try:
        textbook = [d["_id"] for d in db.source_documents.find({"type": "textbook"}, {"_id": 1})]
        chunks = [(str(c["_id"]), c["text"]) for c in db.chunks.find({"docId": {"$in": textbook}, "isSample": {"$ne": True}},
                                                                      {"text": 1})]
        print(f"{len(questions)} questions, {len(chunks)} textbook chunks. Building BM25 and loading {settings.embed_model_name} ...")
        bm25 = Bm25Search(chunks)
        embedder = load_embedder(settings)

        def dense(question: str) -> list[str]:
            hits = retrieval.search(db.chunks, embedder, settings, question, limit=TOP)
            return [str(h.chunk_id) for h in hits]

        results = evaluate(questions, {f"Dense ({settings.embed_model_name})": dense, "BM25 (keywords)": bm25})
    finally:
        client.close()
    text = report(results, len(questions), settings.embed_model_name)
    print(text)
    print(f"Saved {save_report('retrieval_eval.md', text)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
