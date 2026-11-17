/**
 * The retirement solvers, off the page's thread (useRetirementProjection.ts starts this): each
 * message is a plan's model, answered with the earliest retirements and the spending it supports.
 * Zod's settings come first, as on the page: @nuggets/shared builds its schemas when it loads.
 */
import '../../zodConfig';
import { earliestRetirement, maxSustainableSpending } from '@nuggets/shared';
import { answerRequests } from './workerReply';

self.onmessage = answerRequests((model) => ({ earliest: earliestRetirement(model), sustainable: maxSustainableSpending(model) }));
