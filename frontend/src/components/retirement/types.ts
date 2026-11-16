import type { RetirementModelAnswer, RetirementPlan, RetirementProjection } from '@nuggets/shared';

/** The retirement page's tabs, as the address names them (`?tab=`). */
export type RetirementTab = 'overview' | 'people' | 'spending' | 'events' | 'accounts' | 'assumptions';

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
  /** The household's today. */
  today: string;
  /** Moves to another tab. */
  openTab: (tab: RetirementTab) => void;
}
