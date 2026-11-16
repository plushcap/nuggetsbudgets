/**
 * What a dialog sends for a plan's row. The base plan's row takes the whole form; a scenario's takes
 * only the fields that differ from what the dialog opened with, since a scenario stores only the
 * fields it is sent (its row's overridden_fields) and every other field keeps following the base.
 */
export function bodyToSend<T extends object>(body: T, opened: T, isScenario: boolean): Partial<T> {
  if (!isScenario) return body;
  const out: Partial<T> = {};
  for (const key of Object.keys(body) as (keyof T)[]) {
    if (JSON.stringify(body[key]) !== JSON.stringify(opened[key])) out[key] = body[key];
  }
  return out;
}
