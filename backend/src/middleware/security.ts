import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler, Response } from 'express';
import { createLogger, pathOnly } from '../utils/logger.js';
import { extractTokenFromHeader, verifyPersonalAccessToken } from '../utils/jwt-helper.js';
import { config } from '../config.js';

const logger = createLogger({ service: 'Security' });

/**
 * Whether the general API rate limiter is active.
 *
 * Fail-safe in production: rate limiting is ALWAYS on when NODE_ENV=production,
 * so a missing/typo'd `API_RATE_LIMITING` flag can no longer silently disable
 * brute-force/abuse protection on a live deployment. Elsewhere it stays opt-in
 * via the flag, and it is always off under NODE_ENV=test so suites can hammer
 * endpoints freely.
 */
export const isApiRateLimitingEnabled = (): boolean => {
  if (config().NODE_ENV === 'test') return false;
  if (config().NODE_ENV === 'production') return true;
  return config().API_RATE_LIMITING;
};

/**
 * The bucket the general API limiter counts a request in: its
 * personal access token's own (`pat:<jti>`) when it carries one whose signature verifies,
 * else its address. The MCP tools call the API back from 127.0.0.1 with the caller's token,
 * so counted by address every MCP user of the deployment shared one bucket, and one busy
 * agent could lock the others out. Counted by token, a token's /api/mcp calls and the API
 * calls its tools make share its own bucket. Only the signature is checked here (no
 * database read): a revoked token still counts in its own bucket, and authentication then
 * refuses it.
 */
export function apiRateLimitKey(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const token = extractTokenFromHeader(header);
    if (token) {
      try {
        const { jti } = verifyPersonalAccessToken(token);
        if (typeof jti === 'string' && jti) return `pat:${jti}`;
      } catch {
        // Not a token of ours: counted by address, like any other request.
      }
    }
  }
  return `ip:${ipKeyGenerator(req.ip ?? '')}`;
}

/**
 * When a limiter counts requests, decided as it is built:
 * - `always`: everywhere, the tests included;
 * - `outsideTests`: everywhere but under NODE_ENV=test, so the suites can sign in and confirm
 *   their identity as often as they need;
 * - `withApiLimiting`: when the general API limiter does ({@link isApiRateLimitingEnabled}).
 */
export type LimiterCounts = 'always' | 'outsideTests' | 'withApiLimiting';

function limiterCounts(counts: LimiterCounts): boolean {
  if (counts === 'always') return true;
  if (counts === 'outsideTests') return config().NODE_ENV !== 'test';
  return isApiRateLimitingEnabled();
}

export interface RateLimiterOptions {
  counts: LimiterCounts;
  windowMs: number;
  /** The requests one key may make in a window; the next is refused. */
  max: number;
  /** The bucket a request counts in; without one, the client's address (express-rate-limit's: an IPv6 one by its subnet). */
  key?: (req: Request) => string;
  /** The 429's body: JSON, or text sent as it is. */
  body: Readonly<Record<string, unknown>> | string;
  /** Logs a refused request, on the site's own logger; nothing is logged without it. */
  logRefusal?: (req: Request) => void;
  /** Count only failed sign-ins: answers of 400 and above, but none marked {@link markNotAFailedSignIn}. */
  countFailedSignInsOnly?: boolean;
  /**
   * The headers a counted answer carries: the standard RateLimit-* ones (IETF draft 6), or the
   * older X-RateLimit-* ones. A refusal has Retry-After too, either way.
   */
  headers?: 'standard' | 'legacy';
  /** Called once, as the limiter is built, with whether it counts: for a startup log line. */
  onBuild?: (counting: boolean) => void;
}

const passThrough: RequestHandler = (_req, _res, next) => next();

/**
 * A rate limiter: `max` requests per `windowMs` for each key, then 429 with `body` until the
 * window ends. Counted in memory, per process (express-rate-limit's default store). When it
 * doesn't count ({@link LimiterCounts}), a middleware that passes every request on.
 */
export function rateLimiter(options: RateLimiterOptions): RequestHandler {
  const { counts, windowMs, max, key, body, logRefusal, countFailedSignInsOnly = false, headers = 'standard', onBuild } = options;
  const counting = limiterCounts(counts);
  onBuild?.(counting);
  if (!counting) return passThrough;
  return rateLimit({
    windowMs,
    max,
    standardHeaders: headers === 'standard',
    legacyHeaders: headers === 'legacy',
    ...(key ? { keyGenerator: key } : {}),
    ...(countFailedSignInsOnly
      ? {
          skipSuccessfulRequests: true,
          requestWasSuccessful: (_req: Request, res: Response) => res.statusCode < 400 || res.locals.notAFailedSignIn === true,
        }
      : {}),
    handler: (req: Request, res: Response) => {
      logRefusal?.(req);
      if (typeof body === 'string') res.status(429).send(body);
      else res.status(429).json(body);
    },
  });
}

/** What the general API limiter answers a request over its limit, as do the limiters built like it. */
const tooManyRequests = (windowMs: number) => ({
  error: 'Too many requests, please try again later.',
  retryAfter: Math.ceil(windowMs / 1000),
});

const logRateLimited = (req: Request): void => {
  logger.warn({ ip: req.ip, url: pathOnly(req.originalUrl), method: req.method }, 'Rate limit exceeded');
};

/**
 * A limiter that counts while the general API limiter does, and answers as it does: `max`
 * requests per `windowMs` for each address.
 */
export const createRateLimiter = (windowMs: number = 15 * 60 * 1000, max: number = 100) =>
  rateLimiter({
    counts: 'withApiLimiting',
    windowMs,
    max,
    body: tooManyRequests(windowMs),
    logRefusal: logRateLimited,
    onBuild: (counting) => {
      if (counting) logger.info({ windowMs, max }, 'Rate limiting enabled');
      else logger.debug('Rate limiting disabled');
    },
  });

/**
 * The general API limiter: RATE_LIMIT_MAX_REQUESTS (default 500) requests
 * per RATE_LIMIT_WINDOW_MS (default 15 minutes), counted per personal access token for a
 * token's requests and per address for the rest (apiRateLimitKey). A no-op unless enabled.
 */
export const createApiRateLimiter = (counts: LimiterCounts = 'withApiLimiting') => {
  const windowMs = config().RATE_LIMIT_WINDOW_MS;
  const max = config().RATE_LIMIT_MAX_REQUESTS;
  return rateLimiter({
    counts,
    windowMs,
    max,
    key: apiRateLimitKey,
    body: tooManyRequests(windowMs),
    logRefusal: logRateLimited,
    onBuild: (counting) => {
      if (counting) logger.info({ windowMs, max }, 'Rate limiting enabled');
    },
  });
};

export const apiRateLimiter = createApiRateLimiter();

/**
 * Always-on per-IP limiters for signing in, one bucket each.
 *
 * Unlike the general API limiter, these are NOT gated on API_RATE_LIMITING:
 * credential-stuffing/brute-force protection should not be optional on a financial
 * app. RATE_LIMIT_AUTH_MAX (default 10) per RATE_LIMIT_AUTH_WINDOW_MS (default 15 min).
 * Each is a separate instance, so password sign-in, passkey sign-in and first-run setup
 * don't use up each other's budget, and the sign-in ones count only failed attempts, so
 * a household behind one address doesn't lock itself out by signing in. Passkey
 * ceremony starts are all counted (they always succeed), against a larger budget
 * (RATE_LIMIT_PASSKEY_OPTIONS_MAX, default 30): each one stores a challenge.
 *
 * Keyed by req.ip, which is the client's address only when TRUST_PROXY matches the
 * proxies in front of the app (utils/trustProxy.ts). Password sign-in is also
 * throttled per account (services/LoginThrottleService.ts). Bypassed under
 * NODE_ENV=test, read when the module loads, so the test suite can authenticate
 * repeatedly.
 */
interface AuthLimiterOptions {
  name: string;
  max: number;
  /** Count only answers of 400 and above. */
  countFailuresOnly: boolean;
  error: string;
}

/**
 * Tell the sign-in limiters this refusal isn't a failed attempt from the caller's address
 * (a sign-in the per-account throttle refused without checking the password), so it
 * doesn't count against the address's failures.
 */
export function markNotAFailedSignIn(res: Response): void {
  res.locals.notAFailedSignIn = true;
}

export function buildAuthRateLimiter({ name, max, countFailuresOnly, error }: AuthLimiterOptions) {
  const windowMs = config().RATE_LIMIT_AUTH_WINDOW_MS;
  return rateLimiter({
    counts: 'outsideTests',
    windowMs,
    max,
    countFailedSignInsOnly: countFailuresOnly,
    body: { error, code: 'RATE_LIMITED', retryAfter: Math.ceil(windowMs / 1000) },
    logRefusal: (req) => {
      logger.warn({ limiter: name, ip: req.ip, url: pathOnly(req.originalUrl) }, 'Sign-in rate limit exceeded');
    },
    onBuild: (counting) => {
      if (counting) logger.info({ limiter: name, windowMs, max, countFailuresOnly }, 'Sign-in rate limiter enabled (always on)');
    },
  });
}

const authMax = () => config().RATE_LIMIT_AUTH_MAX;

export const loginRateLimiter = buildAuthRateLimiter({
  name: 'password-login',
  max: authMax(),
  countFailuresOnly: true,
  error: 'Too many failed sign-in attempts from this address, please try again later.',
});
export const passkeyOptionsRateLimiter = buildAuthRateLimiter({
  name: 'passkey-options',
  max: config().RATE_LIMIT_PASSKEY_OPTIONS_MAX,
  countFailuresOnly: false,
  error: 'Too many passkey sign-in attempts from this address, please try again later.',
});
export const passkeyLoginRateLimiter = buildAuthRateLimiter({
  name: 'passkey-login',
  max: authMax(),
  countFailuresOnly: true,
  error: 'Too many failed passkey sign-in attempts from this address, please try again later.',
});
// First-run setup gets its own bucket: a run of wrong setup tokens shouldn't lock
// everyone behind the same IP out of signing in.
export const setupRateLimiter = buildAuthRateLimiter({
  name: 'setup',
  max: authMax(),
  countFailuresOnly: false,
  error: 'Too many setup attempts from this address, please try again later.',
});

// Always-on limiter for re-authenticating in a signed-in session (password or passkey).
// Same settings as the login limiter, but counted per user rather than per IP, so
// a stolen session can't guess the password from many addresses. Mount after
// authenticateToken. Bypassed under NODE_ENV=test, like the login limiter.
const reauthWindowMs = config().RATE_LIMIT_AUTH_WINDOW_MS;
export const reauthRateLimiter = rateLimiter({
  counts: 'outsideTests',
  windowMs: reauthWindowMs,
  max: authMax(),
  key: (req: Request) => `reauth:user:${req.user?.userId ?? 'none'}`,
  body: {
    error: 'Too many attempts to confirm your identity, please try again later.',
    code: 'RATE_LIMITED',
    retryAfter: Math.ceil(reauthWindowMs / 1000),
  },
  logRefusal: (req) => {
    logger.warn({ url: pathOnly(req.originalUrl) }, 'Re-authentication rate limit exceeded');
  },
});
