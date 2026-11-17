/**
 * The market simulation, off the page's thread (useRetirementProjection.ts starts this): each
 * message is a plan's model, answered with simulateRetirement over it (its paths and seed from
 * the plan's settings). Zod's settings come first, as on the page.
 */
import '../../zodConfig';
import { simulateRetirement } from '@nuggets/shared';
import type { RetirementWorkerRequest } from './useRetirementProjection';

self.onmessage = (event: MessageEvent<RetirementWorkerRequest>) => {
  const { id, model } = event.data;
  self.postMessage({ id, answer: simulateRetirement(model) });
};
