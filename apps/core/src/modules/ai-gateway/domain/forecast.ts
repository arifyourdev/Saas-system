export interface Goal {
  name: string;
  dueDate: string | null;
  open: number;
}
export interface Forecast {
  /** The day on which it would be done at the present pace. null if nothing was finished lately. */
  expected: string | null;
  daysLate: number | null;
}

const dayMs = 86_400_000;
const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / dayMs;

/**
 * When each milestone would be done if the project goes on as in the last weeks, and works on them one after
 * another. Counted here and not by the model, which is good at words and not at sums.
 */
export function forecast(
  goals: readonly Goal[],
  { today, donePerWeek }: { today: string; donePerWeek: readonly number[] },
): Forecast[] {
  const pace = donePerWeek.reduce((sum, n) => sum + n, 0) / Math.max(donePerWeek.length, 1);
  let before = 0;
  return goals.map(({ dueDate, open }) => {
    before += open;
    if (open === 0) return { expected: today, daysLate: lateness(dueDate, today) };
    if (pace === 0) return { expected: null, daysLate: null };
    const days = Math.min(Math.ceil((before / pace) * 7), 3_650);
    const expected = new Date(Date.parse(today) + days * dayMs).toISOString().slice(0, 10);
    return { expected, daysLate: lateness(dueDate, expected) };
  });
}

const lateness = (dueDate: string | null, expected: string): number | null =>
  dueDate === null ? null : Math.max(0, daysBetween(dueDate, expected));
