/**
 * The market simulation, off the page's thread (useRetirementProjection.ts starts this): each
 * message is a plan's model, answered with simulateRetirement over it (its paths and seed from
 * the plan's settings). Zod's settings come first, as on the page.
 */
import '../../zodConfig';
import { simulateRetirement } from '@nuggets/shared';
import { answerRequests } from './workerReply';

self.onmessage = answerRequests((model) => simulateRetirement(model));
