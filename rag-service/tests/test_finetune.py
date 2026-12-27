"""The fine-tuning scripts' logic, with no Ollama and no database: chunk export, choosing chunks per
syllabus topic, checking generated Q&A, building training conversations, and the evaluation scores."""

from __future__ import annotations

import json
from collections import Counter
from typing import Any

import httpx
import pytest
from bson import ObjectId

from app.answer import NO_ANSWER, SYSTEM_PROMPT, trim
from finetune import build_dataset, evaluate, export_chunks, generate_qa
from finetune.common import chat, content_words, grounding, read_jsonl, write_jsonl

OSMOSIS = ("Osmosis is the movement of water molecules from a region of higher water concentration to a region of "
           "lower water concentration through a selectively permeable membrane. It is a special type of diffusion. "
           "Osmosis helps plant roots absorb water from the soil and keeps animal cells in shape. " * 2)


def chunk(i: int, subject: str = "Biology", topic: str | None = "t1", text: str = OSMOSIS) -> dict[str, Any]:
    return {"id": str(ObjectId()), "source": f"STBB_{subject}_IX.pdf", "page": i, "subject": subject,
            "topicId": topic, "topic": f"Topic {topic}" if topic else None, "text": f"Part {subject} {i}. {text}"}


# ---------- common ----------

def test_grounding_is_the_share_of_answer_words_found_in_the_passage() -> None:
    assert grounding("Osmosis is the movement of water through a membrane.", OSMOSIS) == 1.0
    assert grounding("Osmosis moves water through a membrane.", OSMOSIS) == 0.75  # whole words: "moves" is not "movement"
    assert grounding("Osmosis requires ATP from mitochondria.", OSMOSIS) == pytest.approx(1 / 4)
    assert grounding("", OSMOSIS) == 0.0
    assert content_words("The cell is a unit of life") == ["cell", "unit", "life"]  # stopwords and short words dropped


def test_jsonl_round_trip(tmp_path: Any) -> None:
    path = tmp_path / "x" / "rows.jsonl"
    assert write_jsonl(path, [{"a": 1}, {"b": "Zo\u00eb"}]) == 2
    assert list(read_jsonl(path)) == [{"a": 1}, {"b": "Zo\u00eb"}]


def test_chat_sends_the_schema_and_explains_a_missing_model() -> None:
    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if json.loads(request.content)["model"] == "missing":
            return httpx.Response(404, json={"error": "not found"})
        return httpx.Response(200, json={"message": {"content": '{"pairs": []}'}})

    client = httpx.Client(transport=httpx.MockTransport(handle))
    reply, seconds = chat("llama3.1:8b", [{"role": "user", "content": "hi"}], json_schema={"type": "object"}, client=client)
    body = json.loads(seen[0].content)
    assert reply == '{"pairs": []}' and seconds >= 0
    assert body["format"] == {"type": "object"} and body["stream"] is False and body["options"]["num_ctx"] == 4096
    with pytest.raises(RuntimeError, match="ollama pull missing"):
        chat("missing", [], client=client)


def test_chat_explains_when_ollama_is_not_running() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(RuntimeError, match="Start the Ollama app"):
        chat("m", [], client=httpx.Client(transport=httpx.MockTransport(refuse)))


# ---------- step 1: export ----------

def test_export_keeps_long_textbook_chunks_as_plain_json() -> None:
    topic = ObjectId()
    rows = [
        {"_id": ObjectId(), "page": 12, "text": "  Osmosis\n is " + "x" * 400, "topicId": topic,
         "source": "STBB_Biology_IX.pdf", "subject": "Biology", "topic": "Transport"},
        {"_id": ObjectId(), "page": 13, "text": "Figure 2.1", "topicId": None, "source": "b.pdf", "subject": "Biology"},
    ]
    records = export_chunks.export(rows)
    assert len(records) == 1  # the 10-character caption is dropped
    record = records[0]
    assert record["text"].startswith("Osmosis is x") and record["topicId"] == str(topic) and record["topic"] == "Transport"
    json.dumps(record)  # every field is plain JSON


def test_export_pipeline_reads_only_real_textbook_chunks() -> None:
    stages = json.dumps(export_chunks.PIPELINE, default=str)
    assert '"isSample": {"$ne": true}' in stages and '"doc.type": "textbook"' in stages


@pytest.mark.parametrize("text,reason", [
    (OSMOSIS, None),
    ("Osmosis " * 20, "too short"),
    ("EXERCISE 1. Encircle the correct choice. (i) Glucose is: (a) vitamin (b) protein (c) carbohydrate (d) lipid "
     + OSMOSIS, "exercise page"),
    ("Section (B): CRQs (Short Answered Questions): 1. Explain the concept of periodic motion. " + OSMOSIS, "exercise page"),
    ("1. The springs in brakes are used a) to restore b) to measure c) to absorb d) none 2. Waves of maximum energy "
     "(a) radio (b) light (c) gamma (d) sound " + OSMOSIS, "exercise page"),
    ("Muscles need oxygen during exercise, and the heart beats faster to deliver it. " + OSMOSIS, None),
    ("As shown in figure 14.3 (a) and (b), rubbing amber with silk charges it. " + OSMOSIS, None),
    ("my) + M22 = MV) + Mev2 = ae Ee myVv; - M)U; = M2u2 - M2Vv2 (3.9) arte) ferme) ....(3.11) " * 8, "unreadable OCR"),
])
def test_drop_reason_leaves_out_exercises_and_ocr_noise(text: str, reason: str | None) -> None:
    assert export_chunks.drop_reason(" ".join(text.split())) == reason


def test_export_counts_what_it_leaves_out() -> None:
    rows = [{"_id": ObjectId(), "page": 1, "text": OSMOSIS, "source": "a.pdf", "subject": "Biology"},
            {"_id": ObjectId(), "page": 2, "text": "SECTION- A: MULTIPLE CHOICE QUESTIONS " + OSMOSIS,
             "source": "a.pdf", "subject": "Biology"}]
    dropped: Counter = Counter()
    assert len(export_chunks.export(rows, dropped)) == 1 and dropped == {"exercise page": 1}


# ---------- step 2: generate ----------

def test_pick_chunks_spreads_over_topics_and_is_repeatable() -> None:
    chunks = [chunk(i, topic="big") for i in range(20)] + [chunk(i, topic="small") for i in range(2)]
    picked = generate_qa.pick_chunks(chunks, 6)
    assert Counter(c["topicId"] for c in picked) == {"big": 4, "small": 2}  # the small topic is not crowded out
    assert [c["id"] for c in generate_qa.pick_chunks(chunks, 6)] == [c["id"] for c in picked]
    assert len(generate_qa.pick_chunks(chunks, 100)) == 22  # never more than there are


def test_pick_chunks_spreads_untagged_chunks_over_the_books() -> None:
    def book(subject: str, cls: str, n: int) -> list[dict[str, Any]]:
        return [dict(chunk(i, subject, topic=None), source=f"STBB_{subject}_{cls}.pdf") for i in range(n)]
    chunks = book("Biology", "XI", 40) + book("Biology", "IX", 5) + book("Physics", "XII", 40) + book("Chemistry", "X", 40)
    picked = generate_qa.pick_chunks(chunks, 20)
    assert Counter(c["source"] for c in picked) == {"STBB_Biology_XI.pdf": 5, "STBB_Biology_IX.pdf": 5,
                                                   "STBB_Physics_XII.pdf": 5, "STBB_Chemistry_X.pdf": 5}


@pytest.mark.parametrize("pair,reason", [
    ({"question": "What is osmosis?", "answer": "Osmosis is the movement of water through a selectively permeable membrane."}, None),
    ({"question": "What is osmosis", "answer": "Osmosis is the movement of water through a membrane."}, "question length or no question mark"),
    ({"question": "What is osmosis?", "answer": "Water."}, "answer too short or too long"),
    ({"question": "What does the passage say about osmosis?", "answer": "Osmosis is the movement of water through a membrane."}, "mentions the passage"),
    ({"question": "What is osmosis?", "answer": "According to the text, osmosis moves water through a membrane."}, "mentions the passage"),
    ({"question": "What is osmosis?", "answer": "**Osmosis** is the movement of water through a membrane."}, "Markdown or LaTeX"),
    ({"question": "What is osmosis?", "answer": "Osmosis needs ATP produced by mitochondria and ribosomes in eukaryotes."}, "facts not from the passage"),
])
def test_problem_explains_why_a_pair_is_thrown_away(pair: dict[str, str], reason: str | None) -> None:
    assert generate_qa.problem(pair, OSMOSIS) == reason


def test_parse_pairs_survives_bad_replies() -> None:
    assert generate_qa.parse_pairs('{"pairs": [{"question": "q?", "answer": "a"}, "junk"]}') == [{"question": "q?", "answer": "a"}]
    assert generate_qa.parse_pairs("not json") == [] and generate_qa.parse_pairs('{"pairs": "x"}') == []
    assert generate_qa.parse_pairs("[1, 2]") == []


def test_generate_for_chunk_keeps_good_new_pairs_only() -> None:
    good = {"question": "What is osmosis?", "answer": "Osmosis is the movement of water through a selectively permeable membrane."}
    again = {"question": "what is OSMOSIS?", "answer": "Osmosis is a special type of diffusion of water molecules."}
    invented = {"question": "Where is ATP made?", "answer": "ATP is produced by mitochondria using glucose and oxygen."}
    prompts: list[list[dict[str, str]]] = []

    def ask(messages: list[dict[str, str]]) -> str:
        prompts.append(messages)
        return json.dumps({"pairs": [good, again, invented]})

    seen: set[str] = set()
    kept, rejected = generate_qa.generate_for_chunk(chunk(1, topic="t9"), ask, seen)
    assert [p["question"] for p in kept] == ["What is osmosis?"] and kept[0]["grounding"] == 1.0
    assert rejected == {"repeated question": 1, "facts not from the passage": 1}
    user = prompts[0][1]["content"]
    assert "Syllabus topic: Topic t9" in user and "Subject: Biology" in user
    assert user.endswith(trim(chunk(1)["text"]))  # the generator sees the same trimmed text the tutor sees


def test_generate_for_chunk_drops_pairs_that_fail_the_answer_check() -> None:
    first = {"question": "What is osmosis?", "answer": "Osmosis is the movement of water through a selectively permeable membrane."}
    second = {"question": "What does osmosis help roots do?", "answer": "Osmosis helps plant roots absorb water from the soil."}
    checked: list[str] = []

    def check(messages: list[dict[str, str]]) -> str:
        checked.append(messages[1]["content"])
        return '{"correct": false}' if "Question: What does osmosis help roots" in messages[1]["content"] else '{"correct": true}'

    kept, rejected = generate_qa.generate_for_chunk(chunk(1), lambda m: json.dumps({"pairs": [first, second]}), set(), check)
    assert [p["question"] for p in kept] == ["What is osmosis?"] and rejected == {"failed the answer check": 1}
    assert checked[0].startswith("Passage:\n") and "Question: What is osmosis?" in checked[0]
    assert generate_qa.parse_check("not json") is False and generate_qa.parse_check('{"correct": "yes"}') is False


# ---------- step 3: build ----------

def test_cite_puts_the_number_before_each_full_stop_and_drops_old_citations() -> None:
    assert build_dataset.cite("Osmosis moves water [7]. It needs a membrane", 2) == \
        "Osmosis moves water [2]. It needs a membrane [2]."
    assert build_dataset.cite("Is it diffusion? Yes, a special type.", 1) == "Is it diffusion [1]? Yes, a special type [1]."
    assert build_dataset.cite("The value is 9.8 m/s2.", 3) == "The value is 9.8 m/s2 [3]."


def test_split_is_by_chunk_and_repeatable() -> None:
    ids = [str(ObjectId()) for _ in range(100)]
    split = build_dataset.split_chunks(ids)
    assert Counter(split.values()) == {"train": 80, "val": 10, "test": 10}
    assert build_dataset.split_chunks(list(reversed(ids))) == split


def qa_rows(chunks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"chunkId": c["id"], "pairs": [
        {"question": f"What is osmosis {i}?", "answer": "Osmosis moves water. It is a type of diffusion."},
        {"question": f"Why is osmosis important {i}?", "answer": "It helps roots absorb water."}]}
        for i, c in enumerate(chunks)]


def test_build_makes_answer_and_no_answer_conversations_in_the_live_format() -> None:
    chunks = [chunk(i, topic=f"t{i % 5}") for i in range(40)] + [chunk(i, "Physics", f"p{i % 3}") for i in range(20)]
    parts = build_dataset.build(chunks, qa_rows(chunks))
    examples = [e for part in parts.values() for e in part]
    assert len(examples) == 120
    kinds = Counter(e["meta"]["kind"] for e in examples)
    assert 5 <= kinds["no_answer"] <= 35  # about 15%
    by_id = {c["id"]: c for c in chunks}
    for e in examples:
        system, user, assistant = e["messages"]
        assert system == {"role": "system", "content": SYSTEM_PROMPT}
        assert user["role"] == "user" and user["content"].startswith("Context passages:")
        assert user["content"].endswith("Answer (cite with [n]):")
        assert user["content"].count("\n[") + user["content"].startswith("Context passages:\n\n[") >= e["meta"]["passages"]
        if e["meta"]["kind"] == "no_answer":
            assert assistant["content"] == NO_ANSWER and e["meta"]["target"] is None
            assert by_id[e["meta"]["chunkId"]]["text"][:40] not in user["content"]  # the answering chunk is left out
        else:
            n = e["meta"]["target"]
            assert 1 <= n <= e["meta"]["passages"] <= 4
            assert assistant["content"].endswith(f"[{n}].")
            assert f"[{n}] ({by_id[e['meta']['chunkId']]['source']}, page {by_id[e['meta']['chunkId']]['page']})" in user["content"]


def test_untagged_distractors_come_from_other_books_or_far_pages() -> None:
    target = dict(chunk(50, topic=None), source="STBB_Biology_XI.pdf")
    near = dict(chunk(55, topic=None), source="STBB_Biology_XI.pdf")
    far = dict(chunk(80, topic=None), source="STBB_Biology_XI.pdf")
    other_book = dict(chunk(50, topic=None), source="STBB_Biology_IX.pdf")
    physics = dict(chunk(10, "Physics", topic=None), source="STBB_Physics_XI.pdf")
    assert not build_dataset.unrelated(target, near) and not build_dataset.unrelated(target, target)
    assert build_dataset.unrelated(target, far) and build_dataset.unrelated(target, other_book)
    rng = __import__("random").Random(1)
    pool = [near, far, other_book, physics]
    assert {c["id"] for c in build_dataset.distractors(target, pool, 3, rng)} == {far["id"], other_book["id"], physics["id"]}
    assert build_dataset.distractors(target, pool, 3, rng, other_subject=True) == [physics]  # "not covered": other subjects only


def test_no_test_passage_appears_in_training() -> None:
    chunks = [chunk(i, topic=f"t{i % 6}") for i in range(60)]
    parts = build_dataset.build(chunks, qa_rows(chunks))
    test_ids = {e["meta"]["chunkId"] for e in parts["test"]}
    train_prompts = "\n".join(e["messages"][1]["content"] for e in parts["train"])
    texts = {c["id"]: c["text"] for c in chunks}
    assert test_ids and not any(texts[cid][:40] in train_prompts for cid in test_ids)


def test_build_skips_chunks_without_pairs_or_unknown_chunks() -> None:
    chunks = [chunk(i) for i in range(10)]
    rows = qa_rows(chunks[:3]) + [{"chunkId": chunks[5]["id"], "pairs": []}, {"chunkId": str(ObjectId()), "pairs": [{}]}]
    parts = build_dataset.build(chunks, rows)
    assert sum(len(p) for p in parts.values()) == 6


# ---------- step 6: evaluate ----------

def example(kind: str = "answer", target: int | None = 2, passages: int = 3) -> dict[str, Any]:
    prompt = ("Context passages:\n\n[1] (a.pdf, page 1)\nPhotosynthesis makes glucose.\n\n"
              f"[2] (b.pdf, page 9)\n{OSMOSIS}\n\n[3] (c.pdf, page 4)\nOhm's law: V = IR.\n\n"
              "Student's question: What is osmosis?\n\nAnswer (cite with [n]):")
    reference = "Osmosis moves water through a selectively permeable membrane."
    return {"messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt},
                         {"role": "assistant", "content": f"{reference[:-1]} [2]." if kind == "answer" else NO_ANSWER}],
            "meta": {"kind": kind, "chunkId": "x", "passages": passages, "target": target,
                     "reference": reference if kind == "answer" else NO_ANSWER}}


def test_score_a_good_cited_answer() -> None:
    result = evaluate.score(example(), "Osmosis is the movement of water through a selectively permeable membrane [2].")
    assert result["answered"] and result["cites_target"] and not result["invalid_citation"] and result["plain_text"]
    assert result["f1"] > 0.6 and result["grounded"] == 1.0 and result["correct_refusal"] is None


def test_score_wrong_or_invalid_citations_and_markdown() -> None:
    result = evaluate.score(example(), "**Osmosis** moves water [1][7].")
    assert result["answered"] and not result["cites_target"] and result["invalid_citation"] and not result["plain_text"]


def test_score_refusals() -> None:
    wrongly = evaluate.score(example(), f'"{NO_ANSWER}"')
    assert wrongly["answered"] is False and wrongly["f1"] == 0.0
    rightly = evaluate.score(example("no_answer", None), NO_ANSWER.upper())
    assert rightly["correct_refusal"] is True and rightly["answered"] is None
    assert evaluate.score(example("no_answer", None), "Osmosis moves water [1].")["correct_refusal"] is False


def test_target_passage_is_cut_from_the_prompt() -> None:
    assert evaluate.target_passage(example()) == OSMOSIS
    last = example(target=3)
    assert evaluate.target_passage(last) == "Ohm's law: V = IR."


def test_token_f1() -> None:
    assert evaluate.token_f1("water moves [1]", "Water moves.") == 1.0
    assert evaluate.token_f1("a b", "c d") == 0.0 and evaluate.token_f1("", "x") == 0.0
    assert evaluate.token_f1("water moves fast", "water moves") == pytest.approx(0.8)


def test_evaluate_and_report_compare_models() -> None:
    examples = [example(), example("no_answer", None)]
    replies = {"base": ["**Osmosis** moves water.", "Osmosis moves water [1]."],
               "tuned": ["Osmosis moves water through a selectively permeable membrane [2].", NO_ANSWER]}
    calls: list[tuple[str, int]] = []
    rows: list[dict[str, Any]] = []

    def ask(model: str, messages: list[dict[str, str]]) -> tuple[str, float]:
        assert [m["role"] for m in messages] == ["system", "user"]  # the expected answer is never sent
        calls.append((model, len(calls)))
        return replies[model][sum(1 for m, _ in calls if m == model) - 1], 2.0

    totals = evaluate.evaluate(examples, ["base", "tuned"], ask, rows.append)
    assert [m for m, _ in calls] == ["base", "base", "tuned", "tuned"]  # one model at a time
    assert totals["tuned"].mean("cites_target") == 1.0 and totals["base"].mean("cites_target") == 0.0
    assert totals["tuned"].mean("correct_refusal") == 1.0 and totals["base"].mean("correct_refusal") == 0.0
    text = evaluate.report(totals, 2)
    assert "| Cites the right passage | 0% | 100% |" in text
    assert '| Says "not covered" correctly | 0% | 100% |' in text and "| Seconds per answer | 2.0 | 2.0 |" in text
    assert len(rows) == 4 and rows[0]["model"] == "base" and "expected" in rows[0]
