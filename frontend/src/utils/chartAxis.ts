/**
 * About `room` of a chart's keys to label along its bottom: one in every so many, counted back
 * from the last, so the latest (this year, the newest paycheck) always has its label.
 */
export function axisTicks<T>(keys: readonly T[], room: number): T[] {
  const every = Math.max(1, Math.ceil(keys.length / room));
  return keys.filter((_, at) => (keys.length - 1 - at) % every === 0);
}

/** Every year from `first` to `last`, both included, oldest first. */
export const everyYear = (first: number, last: number): number[] => Array.from({ length: Math.max(0, last - first + 1) }, (_, at) => first + at);

const MONTH = /^(\d{4})-(\d{2})$/;

/**
 * Every period from `first` to `last`, both included, oldest first: months ("2025-11" to "2026-02")
 * or years ("2024" to "2026"), worked out from the keys, never through a Date.
 */
export function everyPeriod(first: string, last: string): string[] {
  const from = MONTH.exec(first);
  const to = MONTH.exec(last);
  if (!from || !to) return everyYear(Number(first), Number(last)).map(String);
  const monthIndex = (key: RegExpExecArray) => Number(key[1]) * 12 + Number(key[2]) - 1;
  const start = monthIndex(from);
  return Array.from({ length: Math.max(0, monthIndex(to) - start + 1) }, (_, at) => {
    const index = start + at;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
  });
}
