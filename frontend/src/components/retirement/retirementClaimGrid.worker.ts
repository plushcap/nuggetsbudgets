/**
 * The Social Security tab's "Plan holds, by claim ages", off the page's thread
 * (useRetirementProjection.ts starts this): each message is a plan's model, answered with
 * claimAgeGrid over it (each pair of claim ages on the plan's market paths). Zod's settings come
 * first, as on the page.
 */
import '../../zodConfig';
import { claimAgeGrid } from '@nuggets/shared';
import { answerRequests } from './workerReply';

self.onmessage = answerRequests((model) => claimAgeGrid(model));
