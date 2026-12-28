import type { S3Status } from '@nuggets/shared';

/** How long before the certificate ends the pages start saying so. */
const ENDS_SOON_MS = 90 * 24 * 60 * 60 * 1000;

/** Whether this server's certificate for AWS has ended by `now`, or ends soon. */
export function certificateState(certificate: S3Status['certificate'], now: number): { ended: boolean; endsSoon: boolean } {
  if (!certificate) return { ended: false, endsSoon: false };
  const left = Date.parse(certificate.expiresAt) - now;
  return { ended: left <= 0, endsSoon: left > 0 && left < ENDS_SOON_MS };
}
