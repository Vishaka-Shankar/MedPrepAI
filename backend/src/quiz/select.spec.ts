import { seededRandom } from '../diagnostics/mastery';
import { bookTitle, shuffle, unseenFirst } from './select';

describe('quiz helpers', () => {
  it('shuffle keeps every item exactly once and does not change the input', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    const out = shuffle(items, seededRandom(5));
    expect([...out].sort()).toEqual(items);
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('unseenFirst: never-answered questions first, then the ones answered longest ago', () => {
    const last = new Map([
      ['q1', new Date('2026-12-20')],
      ['q2', new Date('2026-12-01')],
    ]);
    const order = unseenFirst(['q1', 'q2', 'q3', 'q4'], last, seededRandom(9));
    expect(order.slice(0, 2).sort()).toEqual(['q3', 'q4']);
    expect(order.slice(2)).toEqual(['q2', 'q1']);
  });

  it('bookTitle turns the stored file name into a readable book name', () => {
    expect(bookTitle('STBB_Biology_XI.pdf')).toBe('Biology XI');
    expect(bookTitle('STBB_Chemistry_IX.pdf')).toBe('Chemistry IX');
    expect(bookTitle('MDCAT_Syllabus_2025.pdf')).toBe('MDCAT Syllabus 2025');
    expect(bookTitle(undefined)).toBe('Textbook');
  });
});
