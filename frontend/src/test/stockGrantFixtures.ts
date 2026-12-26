/**
 * Stock grant fixtures for page tests, as the API sends them, each checked against its
 * `@nuggets/shared` schema where it is built, as ./w2Fixtures.ts does. The figures are made up.
 */
import type { z } from 'zod';
import { answerProblem, stockGrantDetailSchema, stockGrantListResponseSchema, stockGrantSchema, stockPriceSchema, stockVestDetailSchema, stockVestSchema } from '@nuggets/shared';
import { uuidFor } from './fixtures';
import { employer, person } from './paycheckFixtures';

const STAMP = '2026-02-01T12:00:00.000Z';
/** The household's day in every answer. */
export const GRANTS_TODAY = '2026-11-17';

function checked<S extends z.ZodType>(schema: S, name: string, value: z.input<S>): z.input<S> {
  const problem = answerProblem(schema, value);
  if (problem) throw new Error(`Fixture ${name} breaks the API contract: ${problem}`);
  return value;
}

export type StockGrantWire = z.input<typeof stockGrantSchema>;
export type StockVestWire = z.input<typeof stockVestSchema>;
type PriceWire = z.input<typeof stockPriceSchema>;

export const robin = person(1, 'Robin');
export const sam = person(2, 'Sam');
export const acme = employer(1, 'Acme Corp');
export const globex = employer(2, 'Globex');
export const ACME_STOCK = { uuid: uuidFor(7, 1), ticker: 'ACME', name: 'Acme Corp stock' };
export const GLBX_STOCK = { uuid: uuidFor(7, 2), ticker: 'GLBX', name: 'Globex stock' };

const named = (of: { uuid: unknown; name: string }) => ({ uuid: String(of.uuid), name: of.name });

export const vest = (n: number, vest_date: string, shares: string, overrides: Partial<StockVestWire> = {}): StockVestWire =>
  checked(stockVestSchema, 'stock vest', {
    uuid: uuidFor(121, n),
    vest_date,
    shares,
    status: 'upcoming',
    price_per_share: null,
    shares_withheld: null,
    forfeited_on: null,
    value: null,
    value_after_withholding: null,
    paycheck: null,
    holding_event: null,
    attachment_count: 0,
    ...overrides,
  });

/** Robin's ACME grant from Acme, unless told otherwise; its share counts follow its vests. */
export function grant(n: number, vests: StockVestWire[], overrides: Partial<StockGrantWire> = {}): StockGrantWire {
  const sum = (status?: string) => String(vests.filter((v) => status === undefined || v.status === status).reduce((total, v) => total + Number(v.shares), 0));
  const shares = String(overrides.shares ?? sum());
  return checked(stockGrantSchema, 'stock grant', {
    uuid: uuidFor(120, n),
    person: named(robin),
    employer: named(acme),
    security: ACME_STOCK,
    grant_date: '2025-05-15',
    grant_number: null,
    shares,
    vested_shares: sum('vested'),
    upcoming_shares: sum('upcoming'),
    forfeited_shares: sum('forfeited'),
    unscheduled_shares: String(Number(shares) - Number(sum())),
    notes: null,
    attachment_count: 0,
    vests,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  });
}

export const price = (security = ACME_STOCK, overrides: Partial<PriceWire> = {}): PriceWire =>
  checked(stockPriceSchema, 'stock price', { security, latest: '120.00', latest_date: '2026-11-16', median: '110.00', average: '112.50', closes: 250, since: '2025-11-17', ...overrides });

const flat = (of: StockGrantWire) => ({ person_uuid: of.person.uuid, employer_uuid: of.employer.uuid, rate: '0.2345', from_past_vests: false });

export const grantList = (grants: StockGrantWire[], prices: PriceWire[] = [price()], fromPastVests = false) =>
  checked(stockGrantListResponseSchema, 'stock grants', {
    today: GRANTS_TODAY,
    grants,
    prices,
    withholding: grants.map((g) => ({ ...flat(g), from_past_vests: fromPastVests })),
  });

export const grantDetail = (of: StockGrantWire, itsPrice: PriceWire | null = price()) =>
  checked(stockGrantDetailSchema, 'stock grant detail', { today: GRANTS_TODAY, grant: { ...of, attachments: [] }, price: itsPrice, withholding: flat(of) });

export const vestDetail = (of: StockGrantWire, its: StockVestWire, nearby: Partial<Pick<z.input<typeof stockVestDetailSchema>, 'nearby_paychecks' | 'nearby_holding_events'>> = {}) =>
  checked(stockVestDetailSchema, 'stock vest detail', {
    today: GRANTS_TODAY,
    vest: { ...its, attachments: [] },
    grant: { uuid: of.uuid, person: of.person, employer: of.employer, security: of.security, grant_date: of.grant_date, grant_number: of.grant_number, shares: of.shares },
    nearby_paychecks: [],
    nearby_holding_events: [],
    ...nearby,
  });
