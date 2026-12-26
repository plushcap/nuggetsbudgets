/**
 * How many markets a model holds in, off the page's thread (useRetirementProjection.ts starts
 * this). Zod's settings come first, as on the page.
 */
import '../../zodConfig';
import { successRate } from '@nuggets/shared';
import { answerRequests } from './workerReply';

self.onmessage = answerRequests((model) => successRate(model));
