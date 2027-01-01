"""Evaluation tools (SRS 4.7). Each one is a command; results go to data/evaluation/ (git-ignored).

    python -m evaluation.retrieval_eval      # REQ-EVL-2  Recall@3/@5 and MRR: dense search vs BM25
    python -m evaluation.ragas_eval          # REQ-EVL-3  RAGAs faithfulness + answer relevancy; 30 answers to review
    python -m evaluation.mcq_accuracy        # REQ-EVL-4  MCQ accuracy with and without retrieval
    python -m evaluation.mcq_review export   # REQ-EVL-5  50 generated MCQs for the team to review (then: score FILE)

REQ-EVL-6 (simulated students through the diagnostic engine) is in the backend: npm run eval:diagnostics.
"""
