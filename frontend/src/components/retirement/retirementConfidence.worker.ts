/**
 * The headline's earliest retirement at the plan's target confidence, off the page's thread
 * (useRetirementProjection.ts starts this): each message is a plan's model, answered with
 * retirementConfidence over it (the plan's paths, seed and target). It takes a few seconds for
 * a large plan, so it has a worker of its own. Zod's settings come first, as on the page.
 */
import '../../zodConfig';
import { retirementConfidence } from '@nuggets/shared';
import type { RetirementWorkerRequest } from './useRetirementProjection';

self.onmessage = (event: MessageEvent<RetirementWorkerRequest>) => {
  const { id, model } = event.data;
  self.postMessage({ id, answer: retirementConfidence(model) });
};
