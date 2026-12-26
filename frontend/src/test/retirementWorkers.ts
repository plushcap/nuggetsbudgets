import { claimAgeGrid, optimizeClaiming, retirementConfidence, retirementWays, simulateRetirement, SIMULATION_PATHS_MIN, type ClaimGrid } from '@nuggets/shared';
import { solveRetirement, type RetirementWorkerRequest } from '../components/retirement/useRetirementProjection';
import { shareText } from '../components/retirement/overviewFigures';
import { ageText } from '../components/retirement/retirementText';

/**
 * The retirement page's Web Workers for the tests: each request answered at once on the test's
 * thread, small, and once for each model.
 *
 * jsdom has no `Worker`, and without one the hooks work every answer out on the page at the plan's
 * own size: 1,000 paths a simulation (2 to 3 s each here) and the claiming search's whole work
 * budget (a couple's, about 1 to 3 s). A test that clicks through Try it or opens Social Security spent
 * most of its time there, and timed out under a full suite's load. A test that renders a component
 * running a worker hook (the Overview, Social Security, the scenario comparison) stubs `Worker` with
 * {@link AnsweringWorker} instead.
 */

/** The paths of a simulation, a confidence solve, the ways and the claim-age grid: the engine's least. */
export const TEST_SIMULATION_PATHS = SIMULATION_PATHS_MIN;

/**
 * The claiming search's work budget, 1% of the default. A couple's search stops after some 16 plans
 * (the plan, then each person's claim years, one person at a time: no pairs), 0.1 to 0.2 s, where a
 * whole search tries some 100 to 360; its answer, `complete` false, still has a best, a top and each
 * person's own. One person's search fits in it whole. No test here reads which ages it found (the
 * search has its own tests, in the backend's).
 */
export const TEST_CLAIMING_WORK_BUDGET = 5_000_000;

function workOut({ kind, model }: Pick<RetirementWorkerRequest, 'kind' | 'model'>): unknown {
  const paths = TEST_SIMULATION_PATHS;
  switch (kind) {
    case 'solve':
      return solveRetirement(model);
    case 'simulate':
      return simulateRetirement(model, { paths });
    case 'success':
      return simulateRetirement(model, { paths, solve_spending: false }).success_rate;
    case 'confidence':
      return retirementConfidence(model, { paths });
    case 'ways':
      return retirementWays(model, { paths });
    case 'claimGrid':
      return claimAgeGrid(model, { paths });
    case 'claiming':
      return optimizeClaiming(model, { work_budget: TEST_CLAIMING_WORK_BUDGET });
    default: {
      // A new kind of worker fails here, rather than answer undefined as if it were done.
      const unknown: never = kind;
      throw new Error(`AnsweringWorker can't answer a '${String(unknown)}' request: add it to workOut`);
    }
  }
}

/**
 * Each model's answers, by kind and the model's JSON. The engine is pure (the same model gives the
 * same answer), and a test file renders the same few models again and again: the page tests' 92
 * simulations were of 17 models. A test file's modules are its own, so this lasts one file.
 */
const answers = new Map<string, unknown>();

/**
 * The answer a page's worker gives a request, worked out here the first time its model is asked,
 * and a copy each time, as a worker's answer is (`postMessage` sends a structured clone): no
 * component shares an answer with another test's.
 */
export function workerAnswer(request: Pick<RetirementWorkerRequest, 'kind' | 'model'>): unknown {
  const key = `${request.kind} ${JSON.stringify(request.model)}`;
  if (!answers.has(key)) answers.set(key, workOut(request));
  return structuredClone(answers.get(key));
}

/**
 * The name the Social Security tab's "Plan holds, by claim ages" table gives a cell of a grid's
 * answer: the ages it tries, the share of markets that holds, and the plan's and the best marked.
 */
export function claimCellName(grid: ClaimGrid, row: number, col: number): string {
  const cell = grid.cells[row]?.[col];
  if (!cell) throw new Error(`The grid has no cell ${row}, ${col}`);
  const ages = grid.people.map((_, i) => (i === 0 ? grid.ages[0]?.[row] : grid.ages[1]?.[col]) ?? 0);
  const pair = grid.people.map((p, i) => `${p.name} at ${ageText(ages[i] ?? 0)}`).join(', ');
  const isPlan = ages.every((age, i) => grid.plan[i] === age);
  const isBest = grid.best?.row === row && grid.best.col === col;
  const share = cell.rate === null ? (cell.holds ? 'Holds' : 'Short') : shareText(cell.rate);
  return `Try ${pair}: ${share}${isPlan ? ' · plan' : ''}${isBest ? ' · best' : ''}`;
}

/**
 * A `Worker` that answers each request at once on the test's thread ({@link workerAnswer}), for
 * `vi.stubGlobal('Worker', AnsweringWorker)`. `requests` keeps every request asked, in order: a
 * test clears it before it starts, and reads what was run.
 */
export class AnsweringWorker extends EventTarget {
  static readonly requests: RetirementWorkerRequest[] = [];

  postMessage(request: RetirementWorkerRequest): void {
    AnsweringWorker.requests.push(request);
    this.dispatchEvent(new MessageEvent('message', { data: { id: request.id, answer: workerAnswer(request) } }));
  }

  terminate(): void {}
}
