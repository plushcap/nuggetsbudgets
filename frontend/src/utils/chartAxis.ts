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
