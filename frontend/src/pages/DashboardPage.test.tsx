import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { authApi } from '../api/auth';
import { dashboardApi } from '../api/dashboard';
import { tokenStorage } from '../api/client';
import { App } from '../App';
import { AuthProvider } from '../auth/AuthContext';
import { MOCK_DASHBOARD } from '../mocks/dashboard';
import { DashboardData } from '../types/dashboard';
import { greeting } from './DashboardPage';

vi.mock('../api/auth', () => ({ authApi: { login: vi.fn(), register: vi.fn(), me: vi.fn() } }));
vi.mock('../api/chat', () => ({ USE_MOCK: false, chatApi: { history: vi.fn(), ask: vi.fn() } }));
vi.mock('../api/dashboard', () => ({ dashboardApi: { load: vi.fn() } }));

/** The mock data stands in for GET /dashboard. */
async function serve(data: DashboardData = MOCK_DASHBOARD) {
  vi.mocked(dashboardApi.load).mockResolvedValue(data);
}

async function openDashboard(data: DashboardData = MOCK_DASHBOARD) {
  await serve(data);
  tokenStorage.set('saved-token');
  vi.mocked(authApi.me).mockResolvedValue({ id: '1', name: 'Ayesha Khan', email: 'a@x.com', role: 'student' });
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: /Ayesha Khan/ });
}

describe('Dashboard page', () => {
  it('loads GET /dashboard and greets the user by name (no "Sample data" label with real data)', async () => {
    await openDashboard();
    expect(dashboardApi.load).toHaveBeenCalled();
    expect(screen.queryByText('Sample data')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Good (morning|afternoon|evening), Ayesha Khan$/);
  });

  it('shows the summary cards: accuracy, topics practised, weak topics, strongest topic', async () => {
    await openDashboard();
    const card = (name: string) => screen.getByRole('region', { name });
    expect(card('Accuracy')).toHaveTextContent('64%');
    expect(card('Accuracy')).toHaveTextContent('82 of 128 answers correct');
    expect(card('Topics practised')).toHaveTextContent('12');
    expect(card('Topics practised')).toHaveTextContent('across 3 subjects');
    expect(card('Weak topics')).toHaveTextContent('4'); // Cell biology, Equilibrium, Thermochemistry, Electrostatics
    expect(card('Strongest topic')).toHaveTextContent('80%Atomic structure');
  });

  it('puts the top priority in the Next up card', async () => {
    await openDashboard();
    const next = screen.getByRole('region', { name: 'Next up' });
    expect(within(next).getByRole('heading', { name: 'Cell biology' })).toBeInTheDocument();
    expect(next).toHaveTextContent('Heavily tested in MDCAT, and your mastery is 40%.');
    expect(within(next).getByRole('link', { name: 'Practise this topic' })).toHaveAttribute('href', '/quiz?topic=mock-cell-biology');
    expect(screen.getByRole('link', { name: 'Practise weakest topics' })).toHaveAttribute('href', '/quiz?mode=adaptive');
  });

  it('ranks topics in the priorities table with score, reason and mastery in words', async () => {
    await openDashboard();
    const table = within(screen.getByRole('region', { name: 'Study priorities' }));
    const rows = table.getAllByRole('row').slice(1); // without the header row
    expect(rows).toHaveLength(6);
    expect(rows[0]).toHaveTextContent('1Cell biologyBiology · Heavily tested, mastery low40%, Weak180.018');
    expect(rows[1]).toHaveTextContent('Equilibrium');
    expect(rows[2]).toHaveTextContent('Electrostatics');
    expect(table.getByText('Genetics and Optics need 5+ attempts before they are ranked. 1 topic not practised yet.')).toBeInTheDocument();

    await userEvent.click(table.getByRole('button', { name: 'Show all 10 topics' }));
    expect(table.getAllByRole('row')).toHaveLength(11);
    expect(table.getByRole('button', { name: 'Show fewer' })).toBeInTheDocument();
  });

  it('shows average mastery, answers and accuracy per subject', async () => {
    await openDashboard();
    const subjects = screen.getByRole('region', { name: 'By subject' });
    expect(subjects).toHaveTextContent('Biology56% average mastery41 answers · 63% correct'); // Genetics (2 attempts) left out
    expect(subjects).toHaveTextContent('Chemistry56% average mastery43 answers · 63% correct');
    expect(subjects).toHaveTextContent('Physics60% average mastery44 answers · 66% correct'); // Optics (3 attempts) left out
  });

  it('a new student: no ranked topics yet, and the way to the first quiz', async () => {
    await openDashboard({
      summary: { correct: 0, attempts: 0, topicsPractised: 0, subjectsPractised: 0 },
      subjects: [
        { subject: 'Biology', attempts: 0, correct: 0 },
        { subject: 'Chemistry', attempts: 0, correct: 0 },
        { subject: 'Physics', attempts: 0, correct: 0 },
      ],
      topics: MOCK_DASHBOARD.topics.map((t) => ({ ...t, mastery: 0.5, attempts: 0 })),
    });
    expect(screen.getByRole('region', { name: 'Accuracy' })).toHaveTextContent('0%');
    const table = screen.getByRole('region', { name: 'Study priorities' });
    expect(table).toHaveTextContent('No topic has 5+ answers yet. Take a quiz to see your study priorities.');
    expect(table).toHaveTextContent('13 topics not practised yet.');
    const next = screen.getByRole('region', { name: 'Next up' });
    expect(within(next).getByRole('heading', { name: 'Find your priorities' })).toBeInTheDocument();
    expect(within(next).getByRole('link', { name: 'Start a quiz' })).toHaveAttribute('href', '/quiz');
    expect(screen.queryByRole('region', { name: 'By subject' })).not.toBeInTheDocument();
  });

  it('says so when the dashboard cannot be loaded, with Try again', async () => {
    vi.mocked(authApi.me).mockResolvedValue({ id: '1', name: 'Ayesha Khan', email: 'a@x.com', role: 'student' });
    vi.mocked(dashboardApi.load).mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(MOCK_DASHBOARD);
    tokenStorage.set('saved-token');
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: "Couldn't load your dashboard" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: /Ayesha Khan/ })).toBeInTheDocument();
  });

  it('greets by time of day', () => {
    expect(greeting(9)).toBe('Good morning');
    expect(greeting(14)).toBe('Good afternoon');
    expect(greeting(20)).toBe('Good evening');
  });
});
