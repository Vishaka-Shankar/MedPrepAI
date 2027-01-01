"""Practice-question generation (questions/): the MCQ rules, passage choice, the generation loop and the
database bookkeeping. No model and no Ollama: the LLM and the search are fakes."""

from __future__ import annotations

import json
import random
from collections import Counter
from dataclasses import dataclass
from typing import Any

import pytest
from bson import ObjectId

from questions.generate import Passage, TopicTask, find_passages, generate_for_topic, load_subtopics, load_tasks
from questions.mcq import normalise, option_grounded, parse_check, parse_questions, problem, shuffled, trim

PASSAGE = (
    "Enzymes are biological catalysts made of protein. They speed up chemical reactions in cells without being "
    "used up. Each enzyme has an active site where the substrate binds, forming an enzyme-substrate complex. "
    "Enzyme activity is affected by temperature and pH. High temperatures denature the enzyme, so its active "
    "site loses its shape and the substrate can no longer bind. Competitive inhibitors bind to the active site."
)

GOOD = {
    "question": "What happens to an enzyme at a very high temperature?",
    "options": ["It is denatured and its active site loses its shape", "It works faster for ever", "It turns into a lipid", "It becomes a substrate"],
    "answer": 0,
    "explanation": "High temperatures denature the enzyme, so its active site loses its shape and the substrate can no longer bind.",
}


SECOND = {
    "question": "Where does the substrate bind on an enzyme?",
    "options": ["At the active site", "In the nucleus", "On the cell wall", "In the ribosome"],
    "answer": 0,
    "explanation": "Each enzyme has an active site where the substrate binds.",
}


def with_(**change: Any) -> dict[str, Any]:
    return {**GOOD, **change}


class TestRules:
    def test_a_good_mcq_passes(self) -> None:
        assert problem(GOOD, PASSAGE) is None

    @pytest.mark.parametrize("item,reason", [
        (with_(question="Why?"), "question too short or too long"),
        (with_(options=["a", "b", "c"]), "not exactly 4 options"),
        (with_(options=["Denatured", "denatured.", "Faster", "Lipid"]), "repeated option"),
        (with_(options=["", "b", "c", "d"]), "empty or very long option"),
        (with_(answer=4), "no valid answer index"),
        (with_(answer=True), "no valid answer index"),
        (with_(answer="0"), "no valid answer index"),
        (with_(options=["It is denatured and its active site loses its shape", "All of the above", "Lipid", "Substrate"]),
         "'all/none of the above' style option"),
        (with_(question="According to the passage, what happens to an enzyme when heated?"), "mentions the passage"),
        (with_(explanation="$E = mc^2$ explains denaturing of the active site shape."), "Markdown or LaTeX"),
        (with_(explanation="Short."), "explanation too short or too long"),
        (with_(answer=1), "answer not in the passage"),
        (with_(explanation="Proteins unfold because hydrogen bonds snap under thermal agitation everywhere."),
         "explanation not from the passage"),
    ])
    def test_each_rule(self, item: dict[str, Any], reason: str) -> None:
        assert problem(item, PASSAGE) == reason

    def test_short_answers_are_checked_as_text(self) -> None:
        assert option_grounded("pH", PASSAGE)
        assert not option_grounded("ATP", PASSAGE)

    def test_shuffle_keeps_the_right_option_marked(self) -> None:
        for seed in range(20):
            options, key = shuffled(GOOD["options"], 0, random.Random(seed))
            assert sorted(options) == sorted(GOOD["options"])
            assert options[key] == GOOD["options"][0]

    def test_shuffle_spreads_the_key_over_all_positions(self) -> None:
        rng = random.Random(1)
        keys = Counter(shuffled(GOOD["options"], 0, rng)[1] for _ in range(400))
        assert set(keys) == {0, 1, 2, 3} and min(keys.values()) > 60

    def test_parsing_never_crashes_on_bad_replies(self) -> None:
        assert parse_questions("not json") == []
        assert parse_questions('{"questions": "x"}') == []
        assert parse_questions('{"questions": [1, {"question": "q"}]}') == [{"question": "q"}]
        assert parse_check('{"answer": 2}') == 2
        assert parse_check('{"answer": true}') is None
        assert parse_check("oops") is None

    def test_normalise_and_trim(self) -> None:
        assert normalise("What is  OSMOSIS?") == normalise("what is osmosis")
        long = "Sentence one is here. " * 200
        assert len(trim(long)) <= 1600 and trim(long).endswith(".")


@dataclass
class Hit:
    chunk_id: ObjectId
    text: str
    source_type: str = "textbook"


def task(**extra: Any) -> TopicTask:
    return TopicTask(topic_id=ObjectId(), subject_id=ObjectId(), subject="Biology", name="Enzymes",
                     subtopics=["Mode of enzyme action", "Inhibitors"], **extra)


class TestPassages:
    def test_takes_turns_over_the_topic_and_its_subtopics_and_skips_unusable_chunks(self) -> None:
        a, b, c, used, exercise, syllabus = (ObjectId() for _ in range(6))
        hits = {
            "Enzymes": [Hit(a, PASSAGE), Hit(syllabus, PASSAGE, "syllabus")],
            "Enzymes: Mode of enzyme action": [Hit(b, PASSAGE + " Lock and key."), Hit(a, PASSAGE)],
            "Enzymes: Inhibitors": [Hit(used, PASSAGE), Hit(exercise, "EXERCISE 1. Encircle the correct choice. " + PASSAGE), Hit(c, PASSAGE)],
        }
        calls: list[tuple[str, int]] = []

        def search(query: str, limit: int, subject_id: ObjectId) -> list[Hit]:
            calls.append((query, limit))
            return hits[query]

        t = task(used_chunks={str(used)})
        found = find_passages(search, t)
        assert [p.chunk_id for p in found] == [a, b, c]
        assert [q for q, _ in calls] == list(hits)


def fake_llm(items: list[dict[str, Any]]):
    def ask(messages: list[dict[str, str]], schema: dict[str, Any]) -> str:
        assert "Syllabus topic: Enzymes" in messages[1]["content"]
        return json.dumps({"questions": items})
    return ask


def answers(index: int):
    return lambda messages, schema: json.dumps({"answer": index})


class TestGeneration:
    def test_keeps_good_questions_with_topic_source_and_shuffled_key(self) -> None:
        bad = with_(question="According to the passage, what is an enzyme made of?")
        rejected: Counter = Counter()
        t = task()
        passage = Passage(ObjectId(), PASSAGE)
        docs = generate_for_topic(t, [passage], fake_llm([GOOD, bad]), answers(0), 10, random.Random(3), rejected)
        assert len(docs) == 1
        d = docs[0]
        assert d["topicId"] == t.topic_id and d["sourceChunkIds"] == [passage.chunk_id] and d["aiGenerated"] is True
        assert d["options"][d["answerKey"]] == GOOD["options"][0]
        assert d["explanation"] == GOOD["explanation"]
        assert rejected == Counter({"mentions the passage": 1})

    def test_the_answer_check_throws_away_questions_the_model_answers_differently(self) -> None:
        rejected: Counter = Counter()
        docs = generate_for_topic(task(), [Passage(ObjectId(), PASSAGE)], fake_llm([GOOD]), answers(2), 10, random.Random(0), rejected)
        assert docs == [] and rejected == Counter({"failed the answer check": 1})

    def test_no_repeats_and_stops_at_the_target(self) -> None:
        second = SECOND
        t = task(existing=8, seen_stems={normalise(GOOD["question"])})
        rejected: Counter = Counter()
        passages = [Passage(ObjectId(), PASSAGE) for _ in range(5)]
        calls = []

        def ask(messages, schema):
            calls.append(messages)
            return json.dumps({"questions": [GOOD, second, second]})

        docs = generate_for_topic(t, passages, ask, answers(0), 10, random.Random(0), rejected)
        assert [d["stem"] for d in docs] == [second["question"]]  # GOOD was already in the bank; target 10 not reached yet
        assert rejected["repeated question"] >= 2
        # 8 existing + 1 new after the first passage; the second passage only repeats, and so on until passages run out
        assert len(calls) == 5

    def test_asks_for_fewer_questions_and_stops_when_the_topic_is_full(self) -> None:
        seen: list[str] = []

        def ask(messages, schema):
            seen.append(messages[0]["content"])
            return json.dumps({"questions": [GOOD, SECOND]})  # the model ignores "up to 1"

        passages = [Passage(ObjectId(), PASSAGE), Passage(ObjectId(), PASSAGE)]
        docs = generate_for_topic(task(existing=9), passages, ask, answers(0), 10, random.Random(0), Counter())
        assert "Write up to 1 MCQs" in seen[0]
        assert len(docs) == 1 and len(seen) == 1  # full after one question: the second passage is not used


def test_subtopics_come_from_the_syllabus_file() -> None:
    sub = load_subtopics()
    assert len(sub) == 52
    assert "Inhibitors" in sub[("BIO", "Enzymes")]
    assert "Bernoulli's equation" in sub[("PHY", "Fluid Dynamics")]


def test_load_tasks_counts_what_the_bank_already_has(test_db) -> None:
    bio, phy = ObjectId(), ObjectId()
    test_db.subjects.insert_many([{"_id": bio, "code": "BIO", "name": "Biology"}, {"_id": phy, "code": "PHY", "name": "Physics"}])
    enz, evo, waves, retired = ObjectId(), ObjectId(), ObjectId(), ObjectId()
    test_db.topics.insert_many([
        {"_id": enz, "subjectId": bio, "name": "Enzymes", "weightage": 0.03},
        {"_id": evo, "subjectId": bio, "name": "Evolution", "weightage": 0.03},
        {"_id": waves, "subjectId": phy, "name": "Waves", "weightage": 0.01},
        {"_id": retired, "subjectId": bio, "name": "Old topic", "weightage": 0},
    ])
    used = ObjectId()
    test_db.questions.insert_many([
        {"topicId": enz, "stem": "What are enzymes?", "sourceChunkIds": [used]},
        {"topicId": enz, "stem": "Name an inhibitor type.", "sourceChunkIds": []},
    ])
    subtopics = {("BIO", "Enzymes"): ["Inhibitors"]}

    tasks = load_tasks(test_db, subtopics)
    assert [t.name for t in tasks] == ["Enzymes", "Evolution", "Waves"]  # weightage 0 = not in the syllabus
    enzymes = tasks[0]
    assert enzymes.existing == 2 and enzymes.used_chunks == {str(used)} and enzymes.subtopics == ["Inhibitors"]
    assert normalise("what are enzymes") in enzymes.seen_stems
    assert [t.name for t in load_tasks(test_db, subtopics, subject="physics")] == ["Waves"]
    assert [t.name for t in load_tasks(test_db, subtopics, topic="evol")] == ["Evolution"]
