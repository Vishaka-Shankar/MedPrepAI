import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { quizApi } from '../api/quiz';
import { AnswerResult, CatalogSubject, QuizSession } from '../types/quiz';
import { formatTime, QuizPage } from './QuizPage';

vi.mock('../api/quiz', () => ({ quizApi: { catalog: vi.fn(), start: vi.fn(), answer: vi.fn(), finish: vi.fn() } }));
const api = vi.mocked(quizApi);

const CATALOG: CatalogSubject[] = [
  {
    key: 'biology',
    name: 'Biology',
    topics: [
      { id: 't-enz', name: 'Enzymes', questionCount: 12 },
      { id: 't-evo', name: 'Evolution', questionCount: 0 },
    ],
  },
  { key: 'chemistry', name: 'Chemistry', topics: [{ id: 't-gas', name: 'Gases', questionCount: 4 }] },
  { key: 'physics', name: 'Physics', topics: [{ id: 't-wav', name: 'Waves', questionCount: 0 }] },
];

const question = (n: number) => ({
  id: `q${n}`,
  stem: `Question number ${n}?`,
  options: [`opt ${n}A`, `opt ${n}B`, `opt ${n}C`, `opt ${n}D`],
  subject: 'Biology',
  topic: 'Enzymes',
  aiGenerated: true,
  year: null,
});

const SESSION: QuizSession = {
  sessionId: 's1',
  mode: 'adaptive',
  title: 'Weakest topics first · All subjects',
  timeLimit: 180,
  questions: [question(1), question(2), question(3)],
};

/** The backend's reply: the key is always B (index 1) in these tests. */
function reply(selected: number): AnswerResult {
  const correct = selected === 1;
  return {
    correct,
    answerKey: 1,
    explanation: 'High temperatures denature the enzyme.',
    source: { book: 'Biology XI', page: 112 },
    topic: { name: 'Enzymes', masteryBefore: 0.5, mastery: correct ? 0.65 : 0.35, attempts: 1 },
  };
}

const options = () => within(screen.getByRole('list', { name: 'Answer options' }));
const httpError = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } });

function openQuiz(url = '/quiz') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <QuizPage />
    </MemoryRouter>,
  );
}

async function startAdaptive() {
  openQuiz();
  await userEvent.click(await screen.findByRole('button', { name: 'Start quiz' }));
  await screen.findByRole('heading', { name: 'Question number 1?' });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.catalog.mockResolvedValue(CATALOG);
  api.start.mockResolvedValue(SESSION);
  api.answer.mockImplementation((_s, _q, selected) => Promise.resolve(reply(selected)));
  api.finish.mockResolvedValue({ score: 2, answered: 3, total: 3 });
});

describe('Quiz setup', () => {
  it('starts with "Weakest topics first" over all subjects, 10 questions', async () => {
    openQuiz();
    expect(await screen.findByRole('heading', { name: 'Start a practice quiz' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Weakest topics first' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: 'Subject' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Questions' })).toHaveValue('10');
    expect(screen.queryByText('Sample data')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Start quiz' }));
    expect(api.start).toHaveBeenCalledWith({ mode: 'adaptive', subject: null, count: 10 });
    expect(await screen.findByRole('heading', { name: 'Question number 1?' })).toBeInTheDocument();
  });

  it('one topic: pick a subject, then a topic (topics without questions cannot be picked), then start', async () => {
    openQuiz();
    await userEvent.click(await screen.findByRole('button', { name: 'One topic' }));
    const start = screen.getByRole('button', { name: 'Start quiz' });
    expect(start).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Topic' })).toBeDisabled();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Subject' }), 'biology');
    const topic = screen.getByRole('combobox', { name: 'Topic' });
    expect(within(topic).getByRole('option', { name: 'Evolution (no questions yet)' })).toBeDisabled();
    await userEvent.selectOptions(topic, 't-enz');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Questions' }), '5');
    await userEvent.click(start);
    expect(api.start).toHaveBeenCalledWith({ mode: 'topic', topicId: 't-enz', count: 5 });
  });

  it('/quiz?topic=<id> (from the dashboard) opens on that topic and its subject', async () => {
    openQuiz('/quiz?topic=t-gas');
    await screen.findByRole('heading', { name: 'Start a practice quiz' });
    expect(screen.getByRole('button', { name: 'One topic' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Subject' })).toHaveValue('chemistry'));
    expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveValue('t-gas');
  });

  it('says so when the question bank is empty', async () => {
    api.catalog.mockResolvedValue(CATALOG.map((s) => ({ ...s, topics: s.topics.map((t) => ({ ...t, questionCount: 0 })) })));
    openQuiz();
    expect(await screen.findByRole('heading', { name: 'No practice questions yet' })).toBeInTheDocument();
  });

  it("shows the backend's reason when a quiz can't start", async () => {
    api.start.mockRejectedValue(httpError(409, { code: 'NO_QUESTIONS', message: 'There are no practice questions yet.' }));
    openQuiz();
    await userEvent.click(await screen.findByRole('button', { name: 'Start quiz' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There are no practice questions yet.');
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeEnabled();
  });
});

describe('Taking a quiz', () => {
  it('shows the title, timer (one minute per question), progress, topic and the AI-generated label', async () => {
    await startAdaptive();
    expect(screen.getByText('Weakest topics first · All subjects')).toBeInTheDocument();
    expect(screen.getByRole('timer', { name: 'Time left 3:00' })).toBeInTheDocument();
    expect(screen.getByText('Question 1 of 3 · Biology · Enzymes')).toBeInTheDocument();
    expect(screen.getByText('AI-generated')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next question' })).toBeDisabled();
  });

  it('a wrong answer: the backend checks it; both options are marked; explanation, citation and mastery change', async () => {
    await startAdaptive();
    await userEvent.click(options().getByRole('button', { name: /opt 1D/ }));
    expect(api.answer).toHaveBeenCalledWith('s1', 'q1', 3);

    expect(await options().findByRole('button', { name: /Your answer \(incorrect\)/ })).toHaveTextContent('opt 1D');
    expect(options().getByRole('button', { name: /Correct answer/ })).toHaveTextContent('opt 1B');
    expect(options().getAllByRole('button').every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    const why = screen.getByRole('region', { name: 'Not quite: B is correct' });
    expect(why).toHaveTextContent('High temperatures denature the enzyme.');
    expect(why).toHaveTextContent('Source: Biology XI · page 112');
    expect(within(why).getByLabelText('Topic mastery')).toHaveTextContent('Enzymes mastery50% → 35%1 answer in this topic');
  });

  it('a right answer says "Correct!"', async () => {
    await startAdaptive();
    await userEvent.click(options().getByRole('button', { name: /opt 1B/ }));
    expect(await screen.findByRole('region', { name: 'Correct!' })).toHaveTextContent('50% → 65%');
    expect(options().getByRole('button', { name: /Correct answer \(your answer\)/ })).toBeInTheDocument();
  });

  it('if saving the answer fails, says why and lets the student answer again', async () => {
    api.answer.mockRejectedValueOnce(httpError(503, { message: 'Service unavailable' }));
    await startAdaptive();
    await userEvent.click(options().getByRole('button', { name: /opt 1A/ }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(options().getByRole('button', { name: /opt 1B/ })).toBeEnabled();
    await userEvent.click(options().getByRole('button', { name: /opt 1B/ }));
    expect(await screen.findByRole('region', { name: 'Correct!' })).toBeInTheDocument();
  });

  it('keyboard: a letter answers, Enter goes on', async () => {
    await startAdaptive();
    await userEvent.keyboard('b');
    expect(await screen.findByRole('region', { name: 'Correct!' })).toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('heading', { name: 'Question number 2?' })).toBeInTheDocument();
  });

  it('two key presses at the same moment send the answer only once', async () => {
    await startAdaptive();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
    });
    expect(await screen.findByRole('region', { name: 'Correct!' })).toBeInTheDocument();
    expect(api.answer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('answering every question finishes the quiz and shows the score from the backend', async () => {
    await startAdaptive();
    for (let n = 1; n <= 3; n += 1) {
      await userEvent.click(options().getByRole('button', { name: new RegExp(`opt ${n}B`) }));
      await screen.findByRole('region', { name: 'Correct!' });
      await userEvent.click(screen.getByRole('button', { name: n === 3 ? 'See results' : 'Next question' }));
    }
    const result = await screen.findByRole('region', { name: 'Quiz result' });
    expect(api.finish).toHaveBeenCalledWith('s1');
    expect(within(result).getByRole('heading', { name: 'You scored 2 of 3' })).toBeInTheDocument();
    expect(within(result).getByRole('link', { name: 'See your dashboard' })).toHaveAttribute('href', '/dashboard');

    await userEvent.click(within(result).getByRole('button', { name: 'New quiz' }));
    expect(await screen.findByRole('heading', { name: 'Start a practice quiz' })).toBeInTheDocument();
  });

  it('skipped questions: offered again before finishing; finishing without them is allowed', async () => {
    api.finish.mockResolvedValue({ score: 1, answered: 1, total: 3 });
    await startAdaptive();
    await userEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await userEvent.click(options().getByRole('button', { name: /opt 2B/ }));
    await screen.findByRole('region', { name: 'Correct!' });
    await userEvent.click(screen.getByRole('button', { name: 'Next question' }));
    await userEvent.keyboard('s'); // skip the last one

    const review = screen.getByRole('region', { name: 'Before you finish' });
    expect(within(review).getByRole('heading', { name: 'You have 2 unanswered questions' })).toBeInTheDocument();
    await userEvent.click(within(review).getByRole('button', { name: 'Answer skipped questions' }));
    expect(screen.getByRole('heading', { name: 'Question number 1?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Question 1, skipped' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Question 3, skipped' }));
    await userEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await userEvent.click(screen.getByRole('button', { name: 'Finish quiz' }));
    expect(await screen.findByRole('heading', { name: 'You scored 1 of 3' })).toBeInTheDocument();
    expect(screen.getByText(/2 not answered/)).toBeInTheDocument();
  });

  it('when the time runs out the quiz is finished', async () => {
    api.start.mockResolvedValue({ ...SESSION, timeLimit: 1 });
    await startAdaptive();
    expect(await screen.findByRole('heading', { name: 'You scored 2 of 3' }, { timeout: 3000 })).toBeInTheDocument();
    expect(api.finish).toHaveBeenCalledTimes(1);
  });

  it('formats the timer as minutes:seconds', () => {
    expect(formatTime(760)).toBe('12:40');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(-3)).toBe('0:00');
  });
});
