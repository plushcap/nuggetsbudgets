import { useMemo } from 'react';
import {
  earliestRetirement,
  maxSustainableSpending,
  projectRetirement,
  type EarliestRetirement,
  type RetirementModel,
  type RetirementProjection,
  type SustainableSpending,
} from '@nuggets/shared';

/**
 * The engine runs in the browser, over the plan's model (GET …/model): pure, so the same model
 * gives the same answer. Each save invalidates the model's query, and the hooks here work the
 * answer out again only when the model they are given changes.
 */

/** The solvers' answers: the earliest retirement for each working person, and the spending the plan supports. */
export interface RetirementSolved {
  earliest: EarliestRetirement[];
  sustainable: SustainableSpending;
}

export function solveRetirement(model: RetirementModel): RetirementSolved {
  return { earliest: earliestRetirement(model), sustainable: maxSustainableSpending(model) };
}

/** The projection as planned; null until there is a model. */
export function useRetirementProjection(model: RetirementModel | undefined): RetirementProjection | null {
  return useMemo(() => (model ? projectRetirement(model) : null), [model]);
}

/** The solvers (up to a projection for each month from a working person's age to 75, a few hundred milliseconds at worst); null until there is a model. */
export function useRetirementSolved(model: RetirementModel | undefined): RetirementSolved | null {
  return useMemo(() => (model ? solveRetirement(model) : null), [model]);
}
