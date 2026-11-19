/**
 * The Overview's earliest ages that hold and, when the plan doesn't hold, the ways to get there,
 * off the page's thread (useRetirementProjection.ts starts this): each message is a plan's model,
 * answered with retirementWays over it (the plan's seed, paths and target). Several seconds for a
 * plan that doesn't hold, so it has a worker of its own. Zod's settings come first, as on the page.
 */
import '../../zodConfig';
import { retirementWays } from '@nuggets/shared';
import { answerRequests } from './workerReply';

self.onmessage = answerRequests((model) => retirementWays(model));
