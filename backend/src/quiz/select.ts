/** Small pure helpers for building a quiz, kept apart from the database code so they can be tested. */

/** Fisher-Yates shuffle (returns a new array). `random` returns [0, 1); tests pass a seeded one. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Questions the student has never answered come first (in random order), then the ones answered
 * longest ago. So a repeated quiz on a small topic shows new questions before it repeats any.
 */
export function unseenFirst(questionIds: readonly string[], lastAnswered: ReadonlyMap<string, Date>, random: () => number = Math.random): string[] {
  const unseen = shuffle(questionIds.filter((id) => !lastAnswered.has(id)), random);
  const seen = questionIds
    .filter((id) => lastAnswered.has(id))
    .sort((a, b) => lastAnswered.get(a)!.getTime() - lastAnswered.get(b)!.getTime() || a.localeCompare(b));
  return [...unseen, ...seen];
}

/** "STBB_Biology_XI.pdf" -> "Biology XI": the book name a student recognises, for citations. */
export function bookTitle(file: string | undefined | null): string {
  if (!file) return 'Textbook';
  const name = file.replace(/\.[a-z0-9]+$/i, '').replace(/^STBB[_ -]*/i, '').replace(/[_-]+/g, ' ').trim();
  return name || 'Textbook';
}

/** Seconds allowed for a quiz: one minute per question, the MDCAT pace (180 MCQs in 3 hours). */
export const SECONDS_PER_QUESTION = 60;
