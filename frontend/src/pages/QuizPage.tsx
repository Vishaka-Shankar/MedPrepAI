import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getErrorMessage } from '../api/client';
import { USE_MOCK } from '../api/mockMode';
import { quizApi } from '../api/quiz';
import { useAsyncData } from '../hooks/useAsyncData';
import { AnswerResult, CatalogSubject, QuizResult, QuizSession, SubjectKey } from '../types/quiz';
import { Button, buttonClass } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { Pill } from '../components/ui/Pill';
import { ProgressSegments } from '../components/ui/ProgressSegments';
import styles from './QuizPage.module.css';

const LETTERS = ['A', 'B', 'C', 'D'];
export const QUESTION_COUNTS = [5, 10, 20];

export function formatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const percent = (m: number) => `${Math.round(m * 100)}%`;

/** What an option shows after answering. The words matter: colour is never the only signal. */
function optionState(index: number, chosen: number | undefined, correct: number | undefined) {
  if (chosen === undefined || correct === undefined) return { tone: '', note: '' };
  if (index === correct)
    return {
      tone: styles.correct,
      note: index === chosen ? 'Correct answer (your answer)' : 'Correct answer',
    };
  if (index === chosen) return { tone: styles.incorrect, note: 'Your answer (incorrect)' };
  return { tone: '', note: '' };
}

/**
 * Quiz page (SRS 4.4): choose a quiz, answer it, see the result.
 * /quiz?mode=adaptive opens the setup on "Weakest topics first"; /quiz?topic=<id> on that topic.
 */
export function QuizPage() {
  const [session, setSession] = useState<QuizSession | null>(null);
  if (session) return <QuizRunner key={session.sessionId} quiz={session} onNewQuiz={() => setSession(null)} />;
  return <QuizSetup onStarted={setSession} />;
}

type SetupMode = 'adaptive' | 'topic';

function QuizSetup({ onStarted }: { onStarted: (session: QuizSession) => void }) {
  const [params] = useSearchParams();
  const { data: catalog, loading, error, reload } = useAsyncData(quizApi.catalog);
  const [mode, setMode] = useState<SetupMode>(params.get('topic') ? 'topic' : 'adaptive');
  const [subject, setSubject] = useState<SubjectKey | ''>('');
  const [topicId, setTopicId] = useState(params.get('topic') ?? '');
  const [count, setCount] = useState(10);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // A topic given in the URL also selects its subject
  useEffect(() => {
    if (!catalog || !topicId || subject) return;
    const owner = catalog.find((s) => s.topics.some((t) => t.id === topicId));
    if (owner) setSubject(owner.key);
  }, [catalog, topicId, subject]);

  if (loading) return <p className={styles.status}>Loading the quiz topics...</p>;
  if (error || !catalog) {
    return (
      <Card className={styles.result}>
        <EmptyState title="Couldn't load the quiz topics" description={error ?? undefined}>
          <Button onClick={reload}>Try again</Button>
        </EmptyState>
      </Card>
    );
  }

  const total = catalog.reduce((sum, s) => sum + s.topics.reduce((n, t) => n + t.questionCount, 0), 0);
  if (total === 0) {
    return (
      <Card className={styles.result}>
        <EmptyState
          title="No practice questions yet"
          description="The question bank is empty. Generate questions with the rag-service (python -m questions.generate), then come back."
        />
      </Card>
    );
  }

  const topics = subject ? (catalog.find((s) => s.key === subject)?.topics ?? []) : [];
  const chosenTopic = topics.find((t) => t.id === topicId);
  const canStart = mode === 'adaptive' || (!!chosenTopic && chosenTopic.questionCount > 0);

  async function start() {
    setStarting(true);
    setStartError(null);
    try {
      const session =
        mode === 'topic'
          ? await quizApi.start({ mode: 'topic', topicId, count })
          : await quizApi.start({
              mode: 'adaptive',
              subject: subject || null,
              count,
            });
      onStarted(session);
    } catch (err) {
      setStartError(getErrorMessage(err));
      setStarting(false);
    }
  }

  return (
    <Card as="section" className={styles.setup} aria-labelledby="setup-title">
      <h1 id="setup-title" className={styles.setupTitle}>
        Start a practice quiz
        {USE_MOCK && <span className={styles.sample}>Sample data</span>}
      </h1>
      <p className={styles.setupIntro}>
        Every answer updates your topic mastery on the dashboard. You get one minute per question, as in the MDCAT.
      </p>

      <fieldset className={styles.field}>
        <legend className={styles.label}>What to practise</legend>
        <div className={styles.choices}>
          <Pill
            variant={mode === 'adaptive' ? 'active' : 'default'}
            pressed={mode === 'adaptive'}
            onClick={() => setMode('adaptive')}
          >
            Weakest topics first
          </Pill>
          <Pill variant={mode === 'topic' ? 'active' : 'default'} pressed={mode === 'topic'} onClick={() => setMode('topic')}>
            One topic
          </Pill>
        </div>
        <p className={styles.hint}>
          {mode === 'adaptive'
            ? 'Questions come mostly from topics that are heavily tested in the MDCAT and where your mastery is low.'
            : 'All questions come from the topic you choose.'}
        </p>
      </fieldset>

      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor="quiz-subject" className={styles.label}>
            Subject
          </label>
          <select
            id="quiz-subject"
            className={styles.select}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value as SubjectKey | '');
              setTopicId('');
            }}
          >
            <option value="">{mode === 'adaptive' ? 'All subjects' : 'Choose a subject'}</option>
            {catalog.map((s: CatalogSubject) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        {mode === 'topic' && (
          <div className={styles.field}>
            <label htmlFor="quiz-topic" className={styles.label}>
              Topic
            </label>
            <select
              id="quiz-topic"
              className={styles.select}
              value={topicId}
              disabled={!subject}
              onChange={(e) => setTopicId(e.target.value)}
            >
              <option value="">{subject ? 'Choose a topic' : 'Choose a subject first'}</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id} disabled={t.questionCount === 0}>
                  {t.name} ({t.questionCount === 0 ? 'no questions yet' : `${t.questionCount} questions`})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className={styles.field}>
          <label htmlFor="quiz-count" className={styles.label}>
            Questions
          </label>
          <select id="quiz-count" className={styles.select} value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {QUESTION_COUNTS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </div>

      {startError && (
        <p className={styles.error} role="alert">
          {startError}
        </p>
      )}
      <div className={styles.setupActions}>
        <Button disabled={!canStart || starting} onClick={() => void start()}>
          {starting ? 'Starting...' : 'Start quiz'}
        </Button>
      </div>
    </Card>
  );
}

interface Given {
  chosen: number;
  result?: AnswerResult; // undefined while the answer is being saved
}

function QuizRunner({ quiz, onNewQuiz }: { quiz: QuizSession; onNewQuiz: () => void }) {
  const { questions } = quiz;
  const [index, setIndex] = useState(0);
  const [given, setGiven] = useState<Record<string, Given>>({});
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(quiz.timeLimit);
  // Questions skipped with "Skip" (and not answered since). They stay open: you can come back to them.
  const [skipped, setSkipped] = useState<Record<string, true>>({});
  const [furthest, setFurthest] = useState(0);
  const [reviewing, setReviewing] = useState(false); // the "you skipped N questions" step before finishing
  const [result, setResult] = useState<QuizResult | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);
  const finishing = useRef(false);
  // Questions whose answer is being saved or was saved. A ref, not state: two key presses in the same
  // moment both see the old `given`, but they see this set change at once, so only one request is sent.
  const sent = useRef(new Set<string>());

  const question = questions[index];
  const mine = given[question.id];
  const answered = !!mine?.result;
  const busy = !!mine && !mine.result;
  const isLast = index === questions.length - 1;
  const results = useMemo(() => Object.values(given).filter((g) => g.result), [given]);
  const correctCount = results.filter((g) => g.result!.correct).length;
  const open = questions.filter((q) => !given[q.id]?.result);
  const skippedCount = questions.filter((q) => skipped[q.id] && !given[q.id]?.result).length;

  const finish = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    setFinishError(null);
    try {
      setResult(await quizApi.finish(quiz.sessionId));
    } catch (err) {
      setFinishError(getErrorMessage(err));
      finishing.current = false;
    }
  }, [quiz.sessionId]);

  // The countdown; at 0:00 the quiz ends, as in the exam
  useEffect(() => {
    if (result) return;
    const timer = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [result]);
  useEffect(() => {
    if (secondsLeft === 0 && !result) void finish();
  }, [secondsLeft, result, finish]);

  const choose = useCallback(
    async (option: number) => {
      if (given[question.id] || sent.current.has(question.id)) return; // already answered (or being saved)
      sent.current.add(question.id);
      setAnswerError(null);
      setGiven((g) => ({ ...g, [question.id]: { chosen: option } }));
      try {
        const res = await quizApi.answer(quiz.sessionId, question.id, option);
        setGiven((g) => ({
          ...g,
          [question.id]: { chosen: option, result: res },
        }));
      } catch (err) {
        sent.current.delete(question.id); // not saved, so the student may try again
        setGiven((g) => {
          const rest = { ...g };
          delete rest[question.id];
          return rest;
        });
        setAnswerError(getErrorMessage(err));
      }
    },
    [given, question.id, quiz.sessionId],
  );

  const goTo = useCallback((i: number) => {
    setIndex(i);
    setFurthest((f) => Math.max(f, i));
    setAnswerError(null);
  }, []);

  /** After the last question: finish at once, or first offer the skipped ones. */
  const atEnd = useCallback(() => {
    if (questions.some((q) => !given[q.id]?.result && q.id !== question.id) || !answered) setReviewing(true);
    else void finish();
  }, [questions, given, question.id, answered, finish]);

  const goNext = useCallback(() => {
    if (!answered) return;
    if (isLast) atEnd();
    else goTo(index + 1);
  }, [answered, isLast, atEnd, goTo, index]);

  const skip = useCallback(() => {
    if (answered || busy) return;
    setSkipped((s) => ({ ...s, [question.id]: true }));
    if (isLast) setReviewing(true);
    else goTo(index + 1);
  }, [answered, busy, isLast, goTo, index, question.id]);

  // Keyboard: A-D choose an answer, S skips, Enter goes to the next question
  useEffect(() => {
    if (result || reviewing) return;
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const letter = LETTERS.indexOf(e.key.toUpperCase());
      if (letter >= 0 && letter < question.options.length && !given[question.id]) {
        e.preventDefault();
        void choose(letter);
        return;
      }
      if (e.key.toUpperCase() === 'S' && !given[question.id]) {
        e.preventDefault();
        skip();
        return;
      }
      // On a focused button or link, Enter already "clicks" it; handling it here too would skip a question
      const onControl = (e.target as HTMLElement | null)?.closest('button, a, input, textarea, select');
      if (e.key === 'Enter' && answered && !onControl) {
        e.preventDefault();
        goNext();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [result, reviewing, answered, given, question, choose, goNext, skip]);

  if (result) {
    return (
      <Card as="section" className={styles.result} aria-label="Quiz result">
        <EmptyState
          title={`You scored ${result.score} of ${result.total}`}
          description={`${result.total - result.answered > 0 ? `${result.total - result.answered} not answered. ` : ''}Your dashboard now shows your updated mastery.`}
        >
          <Link to="/dashboard" className={buttonClass('primary')}>
            See your dashboard
          </Link>
          <Button variant="outline" onClick={onNewQuiz}>
            New quiz
          </Button>
        </EmptyState>
      </Card>
    );
  }

  if (reviewing) {
    const firstOpen = questions.findIndex((q) => !given[q.id]?.result);
    return (
      <Card as="section" className={styles.result} aria-label="Before you finish">
        <EmptyState
          title={`You have ${open.length} unanswered question${open.length === 1 ? '' : 's'}`}
          description="Unanswered questions don't count against your mastery. Answer them now, or finish the quiz."
        >
          <Button
            onClick={() => {
              setReviewing(false);
              goTo(firstOpen);
            }}
          >
            Answer skipped questions
          </Button>
          <Button variant="outline" onClick={() => void finish()}>
            Finish quiz
          </Button>
        </EmptyState>
        {finishError && (
          <p className={styles.error} role="alert">
            {finishError}
          </p>
        )}
      </Card>
    );
  }

  const res = mine?.result;
  return (
    <section className={styles.quiz} aria-labelledby="quiz-question">
      <header className={styles.bar}>
        <div className={styles.barText}>
          <p className={styles.context}>
            {quiz.title}
            {USE_MOCK && <span className={styles.sample}>Sample data</span>}
          </p>
          <p className={styles.counter}>
            Question {index + 1} of {questions.length}
            {quiz.mode === 'adaptive' && ` · ${question.subject} · ${question.topic}`}
          </p>
        </div>
        <span className={styles.timer} role="timer" aria-label={`Time left ${formatTime(secondsLeft)}`}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="13" r="8" />
            <path d="M12 9v4l2 2" />
            <path d="M9 2h6" />
          </svg>
          {formatTime(secondsLeft)}
        </span>
        <div className={styles.progress}>
          <ProgressSegments total={questions.length} current={index + 1} label="Quiz progress" />
        </div>
      </header>

      <div className={styles.columns}>
        <div className={styles.main}>
          <div className={styles.labels}>
            {question.aiGenerated ? (
              <Pill variant="outline">AI-generated</Pill>
            ) : (
              question.year && <Pill>Past paper ({question.year})</Pill>
            )}
          </div>
          <h1 id="quiz-question" className={styles.stem}>
            {question.stem}
          </h1>

          <ul className={styles.options} aria-label="Answer options">
            {question.options.map((option, i) => {
              const { tone, note } = optionState(i, mine?.chosen, res?.answerKey);
              return (
                <li key={`${question.id}-${i}`}>
                  <button
                    type="button"
                    className={`${styles.option} ${tone}`}
                    disabled={!!mine}
                    aria-pressed={mine?.chosen === i}
                    onClick={() => void choose(i)}
                  >
                    <span className={styles.letter}>{LETTERS[i]}</span>
                    <span className={styles.optionText}>{option}</span>
                    {note && <span className={styles.note}>{note}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {busy && <p className={styles.status}>Checking your answer...</p>}
          {answerError && (
            <p className={styles.error} role="alert">
              {answerError}
            </p>
          )}

          {res && (
            <Card as="section" className={styles.why} aria-labelledby="why-title">
              <div className={styles.whyMain}>
                <h2 id="why-title" className={styles.whyTitle}>
                  {res.correct ? 'Correct!' : `Not quite: ${LETTERS[res.answerKey]} is correct`}
                </h2>
                {res.explanation && <p className={styles.whyText}>{res.explanation}</p>}
                {res.source && (
                  <span className={styles.source}>
                    Source: {res.source.book}
                    {res.source.page !== null && ` · page ${res.source.page}`}
                  </span>
                )}
              </div>
              <div className={styles.mastery} aria-label="Topic mastery">
                <p className={styles.masteryLabel}>{res.topic.name} mastery</p>
                <p className={styles.masteryValue}>
                  {percent(res.topic.masteryBefore)} → {percent(res.topic.mastery)}
                </p>
                <p className={styles.masteryMeta}>
                  {res.topic.attempts} answer
                  {res.topic.attempts === 1 ? '' : 's'} in this topic
                </p>
              </div>
            </Card>
          )}

          <div className={styles.footer}>
            <Button variant="outline" disabled={index === 0} onClick={() => goTo(index - 1)}>
              Previous
            </Button>
            <div className={styles.footerRight}>
              <Button variant="outline" disabled={!!mine} onClick={skip}>
                Skip
              </Button>
              <Button disabled={!answered} onClick={goNext}>
                {isLast ? 'See results' : 'Next question'}
              </Button>
            </div>
          </div>
          <p className={styles.keyboardHint}>Keyboard: press A to D to answer, S to skip, Enter for the next question.</p>
        </div>

        <Card as="section" className={styles.navigator} aria-labelledby="navigator-title">
          <div className={styles.navigatorHead}>
            <h2 id="navigator-title" className={styles.navigatorTitle}>
              Progress
            </h2>
            <span className={styles.navigatorScore}>
              {correctCount} of {results.length} correct
              {skippedCount > 0 && ` · ${skippedCount} skipped`}
            </span>
          </div>
          <ol className={styles.steps}>
            {questions.map((q, i) => {
              const r = given[q.id]?.result;
              const state = !r ? (skipped[q.id] ? 'skipped' : 'todo') : r.correct ? 'right' : 'wrong';
              const words = {
                right: 'correct',
                wrong: 'incorrect',
                skipped: 'skipped',
                todo: 'not answered',
              }[state];
              return (
                <li key={q.id}>
                  <button
                    type="button"
                    className={`${styles.step} ${styles[state]} ${i === index ? styles.current : ''}`}
                    aria-label={`Question ${i + 1}, ${words}`}
                    aria-current={i === index ? 'step' : undefined}
                    disabled={i > furthest}
                    onClick={() => goTo(i)}
                  >
                    {i + 1}
                  </button>
                </li>
              );
            })}
          </ol>
          <ul className={styles.key} aria-label="Key">
            <li>
              <span className={`${styles.swatch} ${styles.right}`} aria-hidden="true" />
              Correct
            </li>
            <li>
              <span className={`${styles.swatch} ${styles.wrong}`} aria-hidden="true" />
              Incorrect
            </li>
            <li>
              <span className={`${styles.swatch} ${styles.skipped}`} aria-hidden="true" />
              Skipped
            </li>
            <li>
              <span className={`${styles.swatch} ${styles.todo}`} aria-hidden="true" />
              Not answered
            </li>
          </ul>
        </Card>
      </div>
    </section>
  );
}
