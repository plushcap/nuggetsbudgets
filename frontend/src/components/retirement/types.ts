import type { RetirementModelAnswer, RetirementPlan, RetirementProjection, RetirementSimulation, RetirementWays } from '@nuggets/shared';
import type { WorkerAnswer } from './useRetirementProjection';

/** The retirement page's tabs, as the address names them (`?tab=`). */
export type RetirementTab = 'overview' | 'people' | 'social-security' | 'healthcare' | 'spending' | 'events' | 'accounts' | 'work' | 'assumptions';

/** What each tab of the retirement page is given. */
export interface RetirementTabProps {
  /** The plan shown's model: the scenario merged over the base, with each row's source. */
  answer: RetirementModelAnswer;
  /** The plan shown. */
  plan: RetirementPlan;
  base: RetirementPlan;
  scenarios: readonly RetirementPlan[];
  isScenario: boolean;
  /** The projection as planned (the engine, in the browser). */
  projection: RetirementProjection;
  /**
   * The market simulation of the plan as set, and the ways solve (the earliest that holds, and when
   * it doesn't, ways to get there), from their workers: worked out once for the page, read by
   * the Overview, People and Social Security.
   */
  run: WorkerAnswer<RetirementSimulation>;
  ways: WorkerAnswer<RetirementWays>;
  /** The household's today. */
  today: string;
  /** Moves to another tab. */
  openTab: (tab: RetirementTab) => void;
  /** Shows another plan: the base, or a scenario (a new one once it is made). */
  choosePlan: (uuid: string) => void;
  /** A link to a tab of the plan shown (`?tab=`, the plan kept), for a row that leads to its fix. */
  tabHref: (tab: RetirementTab) => string;
}
