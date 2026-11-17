/**
 * The claiming optimizer's suggestions, off the page's thread (useRetirementProjection.ts starts
 * this): each message is a plan's model, answered with optimizeClaiming over it, within its work
 * budget (a second or so for a couple, a few for the largest plan). Zod's settings come first, as
 * on the page.
 */
import '../../zodConfig';
import { optimizeClaiming } from '@nuggets/shared';
import { answerRequests } from './workerReply';

self.onmessage = answerRequests(optimizeClaiming);
