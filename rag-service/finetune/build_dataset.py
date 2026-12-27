"""Step 3: turn the generated Q&A into training conversations in EXACTLY the format the tutor
sees when a student asks a question: the same system rules (app.answer.SYSTEM_PROMPT) and the
same numbered passages (app.answer.build_prompt). So the model learns the job it will do:

- answer from the passages, citing the right one as [n] after every sentence;
- ignore the other passages (1 to 3 unrelated ones are mixed in, like real search results);
- when no passage answers the question, reply exactly with app.answer.NO_ANSWER (those examples
  only get passages from other subjects, so none of them can answer by accident).

    python -m finetune.build_dataset

The split is by CHUNK (80% train, 10% validation, 10% test): test questions come from textbook
passages the model never saw in training, so the evaluation is fair.
"""

from __future__ import annotations

import argparse
import random
import re
from collections import Counter, defaultdict
from typing import Any, Optional

from bson import ObjectId

from app.answer import CITATION, NO_ANSWER, SYSTEM_PROMPT, build_prompt
from finetune.common import CHUNKS_FILE, QA_FILE, TEST_FILE, TRAIN_FILE, VAL_FILE, read_jsonl, write_jsonl
from retrieval import SearchHit

SEED = 42
SPLIT = (0.8, 0.1, 0.1)
NO_ANSWER_SHARE = 0.15  # about 1 in 7 examples teaches "the material does not cover this"
SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9(])")


def split_chunks(chunk_ids: list[str], seed: int = SEED) -> dict[str, str]:
    """chunk id -> "train" / "val" / "test". Seeded, so the split is the same every run."""
    ids = sorted(chunk_ids)
    random.Random(seed).shuffle(ids)
    n_train = round(len(ids) * SPLIT[0])
    n_val = round(len(ids) * SPLIT[1])
    return {cid: ("train" if i < n_train else "val" if i < n_train + n_val else "test") for i, cid in enumerate(ids)}


def cite(answer: str, n: int) -> str:
    """Put [n] at the end of every sentence, before its full stop:
    "Osmosis is the movement of water. It needs a membrane." ->
    "Osmosis is the movement of water [2]. It needs a membrane [2]."
    Any [k] the generator wrote is removed first, so only correct citations are learned."""
    text = " ".join(CITATION.sub("", answer).split())
    sentences = SENTENCE_END.split(text)
    cited = []
    for sentence in sentences:
        sentence = sentence.strip()
        if not sentence:
            continue
        if sentence[-1] in ".!?":
            cited.append(f"{sentence[:-1].rstrip()} [{n}]{sentence[-1]}")
        else:
            cited.append(f"{sentence} [{n}].")
    return " ".join(cited)


def hit(chunk: dict[str, Any]) -> SearchHit:
    """A chunk in the shape build_prompt expects (the score is not shown to the model)."""
    return SearchHit(chunk_id=ObjectId(chunk["id"]), doc_id=ObjectId(), subject_id=ObjectId(), page=chunk.get("page"),
                     text=chunk["text"], score=0.0, source=chunk["source"], source_type="textbook")


FAR_PAGES = 15  # without topic tags, pages of the same book this far apart are taken to be on other topics


def unrelated(target: dict[str, Any], other: dict[str, Any]) -> bool:
    """Is `other` safe as a passage that does NOT answer the target's question? Different topic when
    both are tagged; otherwise a different book, or the same book at least FAR_PAGES pages away."""
    if other["id"] == target["id"]:
        return False
    if target.get("topicId") and other.get("topicId"):
        return other["topicId"] != target["topicId"]
    if other.get("source") != target.get("source"):
        return True
    if target.get("page") is None or other.get("page") is None:
        return False
    return abs(other["page"] - target["page"]) >= FAR_PAGES


def distractors(target: dict[str, Any], pool: list[dict[str, Any]], count: int, rng: random.Random,
                other_subject: bool = False) -> list[dict[str, Any]]:
    """Passages that do not answer the question. Normally from the same subject (like real search
    results), else from any subject; with `other_subject` only from other subjects, for the
    "not covered" examples, where an answering passage slipping in would teach the wrong reply."""
    same_subject = [c for c in pool if c["subject"] == target["subject"] and unrelated(target, c)]
    others = [c for c in pool if c["subject"] != target["subject"] and unrelated(target, c)]
    use_same = not (other_subject and others)  # one-subject data (tests) has no other subject to use
    chosen = rng.sample(same_subject, min(count, len(same_subject))) if use_same else []
    if len(chosen) < count:
        chosen += rng.sample(others, min(count - len(chosen), len(others)))
    return chosen


def conversation(question: str, context: list[dict[str, Any]], reply: str) -> list[dict[str, str]]:
    return [{"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_prompt(question, [hit(c) for c in context])},
            {"role": "assistant", "content": reply}]


def make_example(question: str, answer: str, target: dict[str, Any], pool: list[dict[str, Any]],
                 rng: random.Random, no_answer: bool) -> dict[str, Any]:
    """One training conversation. `meta` is for evaluate.py (the trainer ignores it)."""
    if no_answer:
        context = distractors(target, pool, rng.randint(2, 4), rng, other_subject=True)
        return {"messages": conversation(question, context, NO_ANSWER),
                "meta": {"kind": "no_answer", "chunkId": target["id"], "passages": len(context),
                         "target": None, "reference": NO_ANSWER}}
    context = distractors(target, pool, rng.randint(1, 3), rng)
    position = rng.randint(0, len(context))
    context.insert(position, target)
    n = position + 1
    return {"messages": conversation(question, context, cite(answer, n)),
            "meta": {"kind": "answer", "chunkId": target["id"], "passages": len(context), "target": n,
                     "reference": answer}}


def build(chunks: list[dict[str, Any]], qa_rows: list[dict[str, Any]], seed: int = SEED) -> dict[str, list[dict[str, Any]]]:
    by_id = {c["id"]: c for c in chunks}
    rows = [r for r in qa_rows if r["chunkId"] in by_id and r["pairs"]]
    split = split_chunks([r["chunkId"] for r in rows], seed)
    # Distractors for each split come only from that split's chunks plus chunks never used for Q&A,
    # so no test passage ever appears in a training example
    used = set(split)
    spare = [c for c in chunks if c["id"] not in used]
    pools: dict[str, list[dict[str, Any]]] = defaultdict(lambda: list(spare))
    for cid, part in split.items():
        pools[part].append(by_id[cid])
    rng = random.Random(seed)
    out: dict[str, list[dict[str, Any]]] = {"train": [], "val": [], "test": []}
    for row in rows:
        part = split[row["chunkId"]]
        for pair in row["pairs"]:
            no_answer = rng.random() < NO_ANSWER_SHARE
            out[part].append(make_example(pair["question"], pair["answer"], by_id[row["chunkId"]], pools[part], rng,
                                          no_answer))
    for examples in out.values():
        rng.shuffle(examples)
    return out


def summary(parts: dict[str, list[dict[str, Any]]]) -> str:
    lines = []
    for name, examples in parts.items():
        kinds = Counter(e["meta"]["kind"] for e in examples)
        lines.append(f"  {name}: {len(examples)} examples ({kinds['answer']} answer, {kinds['no_answer']} not-in-material)")
    return "\n".join(lines)


def main(argv: Optional[list[str]] = None) -> None:
    argparse.ArgumentParser(prog="python -m finetune.build_dataset", description=__doc__,
                            formatter_class=argparse.RawDescriptionHelpFormatter).parse_args(argv)
    for path, step in ((CHUNKS_FILE, "export_chunks"), (QA_FILE, "generate_qa")):
        if not path.exists():
            raise SystemExit(f"{path} not found. Run `python -m finetune.{step}` first.")
    parts = build(list(read_jsonl(CHUNKS_FILE)), list(read_jsonl(QA_FILE)))
    for name, path in (("train", TRAIN_FILE), ("val", VAL_FILE), ("test", TEST_FILE)):
        write_jsonl(path, parts[name])
    print(f"Saved to {TRAIN_FILE.parent}:\n{summary(parts)}")
    print("Next: upload train.jsonl and val.jsonl to the Colab notebook (finetune/MedPrep_finetune_colab.ipynb).")


if __name__ == "__main__":
    main()
