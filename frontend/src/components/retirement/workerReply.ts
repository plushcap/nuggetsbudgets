import type { RetirementModel } from '@nuggets/shared';
import type { RetirementWorkerReply, RetirementWorkerRequest } from './useRetirementProjection';

/**
 * A retirement worker's message loop: each request is answered with `work` over its model, or,
 * should the engine throw, with `failed` for that request alone (the page says so and offers a
 * retry; the worker stays for the requests after it). The error's text stays in the worker: a
 * model's figures are no one's log line.
 */
export function answerRequests<A>(work: (model: RetirementModel) => A, post: (reply: RetirementWorkerReply<A>) => void = (reply) => self.postMessage(reply)) {
  return (event: MessageEvent<RetirementWorkerRequest>) => {
    const { id, model } = event.data;
    let answer: A;
    try {
      answer = work(model);
    } catch {
      post({ id, failed: true });
      return;
    }
    post({ id, answer });
  };
}
