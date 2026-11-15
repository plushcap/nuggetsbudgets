import { regexRuleProblem } from '@nuggets/shared';

/**
 * A regex someone typed never runs on the page's own thread: a pattern that backtracks without
 * end would freeze the tab. Each pattern runs in a worker (userRegex.worker.ts) with a time
 * limit; one that runs past it is ended with its worker and reported as not tried, as is a
 * pattern the rule form would refuse today (`regexRuleProblem`) or one that doesn't compile.
 * The server does the same for its own matching (its utils/userRegex.ts).
 */

/** Whether a pattern matched; null when it wasn't tried (refused, invalid, too slow, or no worker). */
export type RegexVerdict = boolean | null;

/** How long one pattern may run. */
const PATTERN_LIMIT_MS = 250;
/** How long the worker's script may take to load. */
const START_LIMIT_MS = 5000;

type WorkerAnswer = { ready: true } | { matches: RegexVerdict };

const startWorker = (): Worker => new Worker(new URL('./userRegex.worker.ts', import.meta.url), { type: 'module' });

/** The worker's next message, or 'late' when none comes within `limitMs` (or it fails). */
const nextAnswer = (worker: Worker, limitMs: number): Promise<WorkerAnswer | 'late'> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve('late'), limitMs);
    worker.onmessage = (event: MessageEvent<WorkerAnswer>) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.onerror = () => {
      clearTimeout(timer);
      resolve('late');
    };
  });

/**
 * Whether each of `patterns` matches `text` (ignoring case), in order. `start` makes the worker
 * (tests pass their own).
 */
export async function matchUserPatterns(
  patterns: readonly string[],
  text: string,
  { limitMs = PATTERN_LIMIT_MS, start = startWorker }: { limitMs?: number; start?: () => Worker } = {},
): Promise<RegexVerdict[]> {
  const verdicts: RegexVerdict[] = patterns.map(() => null);
  if (typeof Worker === 'undefined' && start === startWorker) return verdicts;
  let worker: Worker | null = null;
  try {
    for (const [index, pattern] of patterns.entries()) {
      if (regexRuleProblem(pattern)) continue;
      if (!worker) {
        worker = start();
        const loaded = await nextAnswer(worker, START_LIMIT_MS);
        if (loaded === 'late') {
          worker.terminate();
          return verdicts;
        }
      }
      const answer = nextAnswer(worker, limitMs);
      worker.postMessage({ pattern, text });
      const result = await answer;
      if (result === 'late') {
        // Still running: the only way to stop it is to end its worker. The next pattern gets a new one.
        worker.terminate();
        worker = null;
      } else if ('matches' in result) {
        verdicts[index] = result.matches;
      }
    }
  } finally {
    worker?.terminate();
  }
  return verdicts;
}

/** A rule as the test panels have it: only a `regex` rule's text is a pattern. */
interface TextRule {
  id: number;
  method: string;
  matching_text?: string | null | undefined;
}

/** No verdicts: every regex rule counts as not tried. */
export const NO_REGEX_VERDICTS: ReadonlyMap<number, RegexVerdict> = new Map();

/** Each regex rule's verdict on `text`, by rule id. */
export async function regexRuleVerdicts(rules: readonly TextRule[], text: string): Promise<Map<number, RegexVerdict>> {
  const regexRules = rules.filter((rule) => rule.method === 'regex');
  const verdicts = await matchUserPatterns(
    regexRules.map((rule) => rule.matching_text ?? ''),
    text,
  );
  return new Map(regexRules.map((rule, index) => [rule.id, verdicts[index] ?? null]));
}
