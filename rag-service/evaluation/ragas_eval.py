"""REQ-EVL-3: RAGAs faithfulness and answer relevancy of the live tutor, plus 30 answers for the team to review.

    python -m evaluation.ragas_eval                    # 40 test questions, judge llama3.1:8b
    python -m evaluation.ragas_eval --limit 10         # quicker trial
    python -m evaluation.ragas_eval --judge llama3.1:8b

1. Each test question goes through the real tutor pipeline (app.answer: search, relevance check, the tutor
   model in OLLAMA_MODEL), exactly as in the chat.
2. RAGAs scores every answered question, using a local judge model in Ollama (nothing leaves the laptop):
   - faithfulness: share of the answer's claims supported by the passages the tutor was given
   - answer relevancy: how directly the answer addresses the question (judge + embedding model)
3. 30 of the answers go to data/evaluation/manual_review.csv with empty columns for the team's verdicts.
Writes data/evaluation/ragas_eval.md. The judge should NOT be the tutor model itself.
"""

from __future__ import annotations

import argparse
import os
import random
from statistics import mean
from typing import Any, Callable, Optional

# No usage statistics sent to the RAGAs authors (set before ragas is first imported)
os.environ.setdefault("RAGAS_DO_NOT_TRACK", "true")

JUDGE = "llama3.1:8b"
DEFAULT_LIMIT = 40
REVIEW_COUNT = 30
REVIEW_COLUMNS = ["question", "answer", "citations", "reference", "correct (y/n)", "supported by citations (y/n)", "notes"]


def answer_all(questions: list[dict[str, str]], retrieve: Callable[..., Any], get_llm: Callable[[], Any]) -> list[dict[str, Any]]:
    """Run the tutor on each question; keep the passages it was shown (RAGAs judges against those)."""
    from app.answer import CONTEXT_CHARS, MAX_CONTEXT_CHUNKS, answer_question, trim

    rows = []
    for i, q in enumerate(questions, 1):
        seen: dict[str, Any] = {}

        def spy(question: str, **kwargs: Any) -> Any:
            seen["found"] = retrieve(question, **kwargs)
            return seen["found"]

        result = answer_question(q["question"], spy, get_llm)
        found = seen.get("found")
        context = [h for h in (found.chunks if found else []) if h.source_type == "textbook"][:MAX_CONTEXT_CHUNKS]
        rows.append({**q, "status": result["status"], "answer": result["answer"],
                     "citations": "; ".join(f"[{c['n']}] {c['source']} p.{c['page']}" for c in result.get("citations", [])),
                     "contexts": [trim(h.text, CONTEXT_CHARS) for h in context]})
        print(f"  [{i}/{len(questions)}] {result['status']}", flush=True)
    return rows


def ragas_dataset(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """RAGAs only judges answered questions (an "out of scope" reply has no claims to check)."""
    return [{"user_input": r["question"], "response": r["answer"], "retrieved_contexts": r["contexts"], "reference": r["reference"]}
            for r in rows if r["status"] == "ok" and r["contexts"]]


def score(samples: list[dict[str, Any]], llm: Any, embeddings: Any) -> list[dict[str, Any]]:
    """RAGAs faithfulness + answer relevancy for each sample (ragas 0.4 API)."""
    import warnings

    warnings.filterwarnings("ignore", category=DeprecationWarning)
    from ragas import EvaluationDataset, evaluate
    from ragas.metrics import Faithfulness, ResponseRelevancy
    from ragas.run_config import RunConfig

    result = evaluate(EvaluationDataset.from_list(samples), metrics=[Faithfulness(), ResponseRelevancy()], llm=llm,
                      embeddings=embeddings, run_config=RunConfig(max_workers=1, timeout=600), show_progress=True)
    return result.to_pandas().to_dict("records")


def summary(scored: list[dict[str, Any]], answered: int, total: int, judge: str, tutor: str) -> str:
    def avg(key: str) -> str:
        values = [r[key] for r in scored if isinstance(r.get(key), (int, float)) and r[key] == r[key]]  # skip NaN
        return f"{mean(values):.2f} (n={len(values)})" if values else "n/a"

    return "\n".join([
        "# RAGAs: faithfulness and answer relevancy (SRS REQ-EVL-3)", "",
        f"{total} test questions through the live tutor ({tutor}); {answered} answered, {total - answered} out of scope.",
        f"Judge model: {judge} (local, Ollama).", "",
        "| Metric | Mean |", "|---|---|",
        f"| Faithfulness | {avg('faithfulness')} |",
        f"| Answer relevancy | {avg('answer_relevancy')} |", "",
        "Target: faithfulness of at least 0.85 (REQ-EVL-7). A small local judge is stricter and noisier than a large "
        "hosted one, so check the manual review (manual_review.csv) alongside these numbers.",
    ]) + "\n"


def ragas_embeddings(embedder: Any) -> Any:
    """Gives RAGAs the project's own embedding model (bge-small), so no extra model is downloaded."""
    from ragas.embeddings.base import BaseRagasEmbeddings

    class ProjectEmbeddings(BaseRagasEmbeddings):
        def embed_query(self, text: str) -> list[float]:
            return embedder.get_query_embedding(text)

        def embed_documents(self, texts: list[str]) -> list[list[float]]:
            return [embedder.get_text_embedding(t) for t in texts]

        async def aembed_query(self, text: str) -> list[float]:
            return self.embed_query(text)

        async def aembed_documents(self, texts: list[str]) -> list[list[float]]:
            return self.embed_documents(texts)

    return ProjectEmbeddings()


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m evaluation.ragas_eval", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    parser.add_argument("--judge", default=JUDGE, help=f"Ollama model that judges the answers (default {JUDGE})")
    args = parser.parse_args(argv)

    from langchain_ollama import ChatOllama
    from ragas.llms import LangchainLLMWrapper

    from app.main import default_services
    from evaluation.common import OUT_DIR, load_testset, save_report, write_csv

    services = default_services()
    questions = load_testset(limit=args.limit)
    print(f"Answering {len(questions)} test questions with the tutor ({services.qa.ollama_model}) ...")
    rows = answer_all(questions, services.retriever, services.llm)
    review = random.Random(3).sample(rows, min(REVIEW_COUNT, len(rows)))
    write_csv(OUT_DIR / "manual_review.csv", review, REVIEW_COLUMNS)

    samples = ragas_dataset(rows)
    print(f"Scoring {len(samples)} answers with RAGAs (judge {args.judge}); this is slow on a laptop ...")
    llm = LangchainLLMWrapper(ChatOllama(model=args.judge, temperature=0, base_url=services.qa.ollama_base_url))
    scored = score(samples, llm, ragas_embeddings(services.embedder()))
    text = summary(scored, len(samples), len(rows), args.judge, services.qa.ollama_model)
    print(text)
    print(f"Saved {save_report('ragas_eval.md', text)} and {OUT_DIR / 'manual_review.csv'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
