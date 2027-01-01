"""Evaluation tools (evaluation/): metrics, BM25, the RAGAs wiring, MCQ accuracy and the review sheet.
No model, no Ollama, no Atlas: the tutor, the judge and the search are fakes."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pytest

from app.llm import MockLLMProvider
from app.relevance import apply_relevance
from evaluation.common import load_testset, read_csv, write_csv
from evaluation.mcq_accuracy import mcq_messages, run, table
from evaluation.mcq_review import COLUMNS, report, score_rows, to_row
from evaluation.ragas_eval import answer_all, ragas_dataset, summary
from evaluation.retrieval_eval import Bm25Search, evaluate, mrr, rank_of, recall_at, tokenize
from tests.qa_helpers import hit


def test_load_testset_reads_question_reference_and_source_chunk(tmp_path: Path) -> None:
    def row(kind: str, q: str, chunk: str) -> dict[str, Any]:
        user = f"Textbook passages:\n[1] ...\n\nStudent's question: {q}\n\nAnswer (cite with [n]):"
        return {"messages": [{"role": "system", "content": "rules"}, {"role": "user", "content": user}],
                "meta": {"kind": kind, "chunkId": chunk, "reference": f"ref {q}"}}
    path = tmp_path / "test.jsonl"
    path.write_text("\n".join(json.dumps(r) for r in [row("answer", "What is osmosis?", "c1"),
                                                       row("no_answer", "Who won?", "c2"),
                                                       row("answer", "Define  momentum.", "c3")]))
    rows = load_testset(path)
    assert rows == [{"question": "What is osmosis?", "reference": "ref What is osmosis?", "chunkId": "c1"},
                    {"question": "Define momentum.", "reference": "ref Define  momentum.", "chunkId": "c3"}]
    assert len(load_testset(path, limit=1)) == 1


class TestRetrievalMetrics:
    def test_recall_and_mrr(self) -> None:
        ranks = [1, 3, None, 6]
        assert recall_at(ranks, 3) == 0.5
        assert recall_at(ranks, 5) == 0.5
        assert mrr(ranks) == pytest.approx((1 + 1 / 3 + 1 / 6) / 4)
        assert rank_of("b", ["a", "b"]) == 2 and rank_of("z", ["a"]) is None

    def test_bm25_ranks_the_passage_with_the_question_words_first(self) -> None:
        bm25 = Bm25Search([
            ("osmosis", "Osmosis is the movement of water molecules across a semi permeable membrane."),
            ("newton", "Newton's second law: force equals mass times acceleration."),
            ("enzyme", "Enzymes are proteins that speed up reactions; the substrate binds the active site."),
        ])
        assert bm25("What is the movement of water across a membrane called?")[0] == "osmosis"
        assert bm25("force mass acceleration", k=1) == ["newton"]
        assert "the" not in tokenize("The force of 9.8 N") and "9" in tokenize("The force of 9.8 N")

    def test_evaluate_runs_every_method_on_every_question(self) -> None:
        questions = [{"question": "q1", "chunkId": "a"}, {"question": "q2", "chunkId": "b"}]
        results = evaluate(questions, {"perfect": lambda q: ["a", "b"] if q == "q1" else ["b"], "blind": lambda q: ["x"]})
        assert results["perfect"] == {"recall@3": 1.0, "recall@5": 1.0, "mrr": 1.0}
        assert results["blind"] == {"recall@3": 0.0, "recall@5": 0.0, "mrr": 0.0}


class TestRagas:
    def test_answer_all_keeps_the_passages_the_tutor_was_shown(self) -> None:
        good = [hit(0.9, page=10), hit(0.89, text="A syllabus line about enzymes and catalysts.", source_type="syllabus")]

        def retrieve(question: str, **kwargs: Any):
            return apply_relevance(good if "enzyme" in question else [hit(0.5)], 0.8, 0.05)

        llm = MockLLMProvider("Enzymes lower the activation energy [1].")
        rows = answer_all([{"question": "What does an enzyme do?", "reference": "r", "chunkId": "c"},
                           {"question": "Who won the cricket match?", "reference": "r", "chunkId": "d"}], retrieve, lambda: llm)
        assert rows[0]["status"] == "ok" and rows[0]["contexts"] and len(rows[0]["contexts"]) == 1  # textbook only
        assert rows[0]["citations"] == "[1] STBB_Biology_XI.pdf p.10"
        assert rows[1]["status"] == "out_of_scope" and rows[1]["contexts"] == []
        samples = ragas_dataset(rows)
        assert [s["user_input"] for s in samples] == ["What does an enzyme do?"]
        assert set(samples[0]) == {"user_input", "response", "retrieved_contexts", "reference"}

    def test_summary_skips_failed_scores(self) -> None:
        text = summary([{"faithfulness": 1.0, "answer_relevancy": 0.8}, {"faithfulness": math.nan, "answer_relevancy": 0.6}],
                       2, 3, "llama3.1:8b", "medprep-tutor")
        assert "| Faithfulness | 1.00 (n=1) |" in text and "| Answer relevancy | 0.70 (n=2) |" in text
        assert "2 answered, 1 out of scope" in text

    def test_the_real_ragas_metrics_run_with_a_local_judge(self) -> None:
        """Wiring check of ragas itself (the installed version), with a fake judge that gives canned verdicts."""
        pytest.importorskip("ragas")
        from langchain_core.outputs import Generation, LLMResult
        from ragas.llms.base import BaseRagasLLM

        from evaluation.ragas_eval import ragas_embeddings, score

        class Judge(BaseRagasLLM):
            def _reply(self, prompt: str) -> str:
                if "verdict" in prompt:
                    return json.dumps({"statements": [
                        {"statement": "Enzymes lower activation energy.", "reason": "stated", "verdict": 1},
                        {"statement": "Enzymes are made of fat.", "reason": "not stated", "verdict": 0}]})
                if "noncommittal" in prompt:
                    return json.dumps({"question": "What does an enzyme do?", "noncommittal": 0})
                return json.dumps({"statements": ["Enzymes lower activation energy.", "Enzymes are made of fat."]})

            def generate_text(self, prompt, n=1, temperature=0.01, stop=None, callbacks=None):
                return LLMResult(generations=[[Generation(text=self._reply(prompt.to_string())) for _ in range(n)]])

            async def agenerate_text(self, prompt, n=1, temperature=0.01, stop=None, callbacks=None):
                return self.generate_text(prompt, n, temperature, stop, callbacks)

            def is_finished(self, response) -> bool:
                return True

        class Embedder:
            def get_query_embedding(self, text: str) -> list[float]:
                return [1.0, 0.5, 0.25]

            def get_text_embedding(self, text: str) -> list[float]:
                return [1.0, 0.5, 0.25]

        samples = [{"user_input": "What does an enzyme do?", "response": "It lowers activation energy [1]. It is fat [1].",
                    "retrieved_contexts": ["Enzymes lower the activation energy of reactions."], "reference": "r"}]
        scored = score(samples, Judge(), ragas_embeddings(Embedder()))
        assert scored[0]["faithfulness"] == pytest.approx(0.5)
        assert scored[0]["answer_relevancy"] == pytest.approx(1.0)


class TestMcqAccuracy:
    def test_asks_twice_and_counts_right_answers(self) -> None:
        questions = [{"stem": "Q1?", "options": ["a", "b", "c", "d"], "answerKey": 1, "aiGenerated": True},
                     {"stem": "Q2?", "options": ["a", "b", "c", "d"], "answerKey": 2, "aiGenerated": False}]

        def ask(messages: list[dict[str, str]]) -> str:
            with_passages = "Textbook passages" in messages[1]["content"]
            return json.dumps({"answer": 1 if with_passages or "Q1" in messages[1]["content"] else 0})

        rows = run(questions, ask, lambda q: ["Some passage."])
        assert rows == [{"aiGenerated": True, "plain": True, "rag": True}, {"aiGenerated": False, "plain": False, "rag": False}]
        text = table(rows, "medprep-tutor")
        assert "| Past papers | 1 | 0% | 0% |" in text and "| AI-generated | 1 | 100% | 100% |" in text

    def test_messages_include_passages_only_with_retrieval(self) -> None:
        assert "Textbook passages" not in mcq_messages("Q?", ["a", "b"])[1]["content"]
        assert "[1] P one" in mcq_messages("Q?", ["a", "b"], ["P one"])[1]["content"]


class TestMcqReview:
    def test_review_sheet_round_trip_and_scores(self, tmp_path: Path) -> None:
        q = {"_id": "abc", "stem": "Q?", "options": ["w", "x", "y", "z"], "answerKey": 2, "explanation": "because"}
        row = to_row(q, "Enzymes", "Biology", "The passage text.")
        assert row["key"] == "C" and row["C"] == "y"
        filled = [
            {**row, "r1_key_correct": "y", "r1_one_correct_option": "y", "r1_syllabus_relevant": "y",
             "r2_key_correct": "Y", "r2_one_correct_option": "yes", "r2_syllabus_relevant": "y"},
            {**row, "r1_key_correct": "y", "r1_one_correct_option": "n", "r1_syllabus_relevant": "y",
             "r2_key_correct": "y", "r2_one_correct_option": "y", "r2_syllabus_relevant": "y"},
            {**row, "r1_key_correct": "y", "r1_one_correct_option": "y", "r1_syllabus_relevant": "y"},  # r2 not done
        ]
        path = tmp_path / "review.csv"
        write_csv(path, filled, COLUMNS)
        path.write_bytes(b"\xef\xbb\xbf" + path.read_bytes())  # as Excel saves it
        result = score_rows(read_csv(path))
        assert result["r1"] == {"reviewed": 3, "acceptable": pytest.approx(2 / 3)}
        assert result["r2"] == {"reviewed": 2, "acceptable": 1.0}
        assert result["both"] == {"reviewed": 2, "acceptable": 0.5, "agreement": 0.5}
        assert "| both (acceptable to both) | 2 | 50% |" in report(result)
