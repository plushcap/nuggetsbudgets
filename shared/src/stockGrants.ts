import { z } from 'zod';
import { attachmentResponseSchema } from './attachments.js';
import { calendarDay, decimalInput, isNonNegativeDecimal, isPositiveDecimal, optionalText } from './primitives.js';
import { PAYROLL_TAX } from './retirementTax.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, nullableResponseDecimal, responseAmount, responseCount, responseDecimal } from './responses.js';
import { SUPPLEMENTAL_WITHHOLDING } from './taxEstimate.js';

/**
 * Stock grants (RSUs): the shares an employer grants a household person, and the days they vest
 * (/api/stock-grants, /api/stock-vests). Shares that haven't vested aren't the household's yet: no
 * balance, holding or net worth counts them, and every figure of them here is an estimate at
 * today's price.
 *
 * A vest is `forfeited` once the job has ended before its day, else `vested` once its day has
 * come, else `upcoming`; the server works it out, and it is never sent. What happened on the day
 * (the price, the shares withheld for tax, the paycheck it was on, the investment event that
 * brought its shares in) is filled in after it.
 */

export const STOCK_VEST_STATUSES = ['upcoming', 'vested', 'forfeited'] as const;
export const stockVestStatus = z.enum(STOCK_VEST_STATUSES);
export type StockVestStatus = z.infer<typeof stockVestStatus>;

/** The most vests a grant has here (monthly for ten years). */
export const STOCK_VESTS_MAX = 120;

/**
 * What an employer withholds from a vest when none of the person's has said: federal
 * supplemental wages' flat 22%, and Medicare's 1.45%. Withholding, not the tax owed.
 */
export const STOCK_VEST_FLAT_WITHHOLDING = SUPPLEMENTAL_WITHHOLDING.rate + PAYROLL_TAX.medicare_percent / 100;

/** The days of closes a grant's typical price is read from. */
export const STOCK_PRICE_DAYS = 365;
/** A year has about 250 trading days; a stock with this many closes in one needs no history fetched. */
export const STOCK_PRICE_ENOUGH_CLOSES = 200;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const shareCount = (what: string) =>
  decimalInput(6, `${what} must be a number with at most 6 decimals.`).refine(isPositiveDecimal, `${what} must be more than 0.`);
const sharesWithheld = decimalInput(6, 'Shares withheld must be a number with at most 6 decimals.').refine(isNonNegativeDecimal, 'Shares withheld can’t be negative.');
const pricePerShare = decimalInput(4, 'The price per share must be a number with at most 4 decimals.', { precision: 12 }).refine(isPositiveDecimal, 'The price per share must be more than 0.');

/** What happened when a vest's day came: only once it has. Null takes one off. */
const vestFacts = {
  price_per_share: pricePerShare.nullable().optional(),
  shares_withheld: sharesWithheld.nullable().optional(),
  /** The paycheck it was paid on: the grant's person's, from its employer. */
  paycheck_uuid: z.uuid().nullable().optional(),
  /** The investment event that brought its shares in: one of the grant's stock. */
  holding_event_uuid: z.uuid().nullable().optional(),
};

/**
 * A vest in a grant's write. One with its `uuid` is changed in place, so its documents and links
 * stay, and what is left out stays as it was; one without is new.
 */
export const stockVestInputSchema = z.object({ uuid: z.uuid().optional(), vest_date: calendarDay, shares: shareCount('A vest’s shares'), ...vestFacts });

/**
 * POST /api/stock-grants, PUT /api/stock-grants/:uuid: a grant with its vests, whose shares add up
 * to the grant's at most. A PUT replaces the whole grant; a vest left out is deleted (its documents
 * stay in the library).
 */
export const stockGrantBodySchema = z.object({
  person_uuid: z.uuid(),
  employer_uuid: z.uuid(),
  security_uuid: z.uuid(),
  grant_date: calendarDay,
  /** The employer's own number for it, once per person and employer. */
  grant_number: optionalText(60, 'A grant number must be 60 characters or fewer.').nullable().optional(),
  shares: shareCount('The shares granted'),
  notes: optionalText(1000, 'Notes must be 1000 characters or fewer.').nullable().optional(),
  vests: z
    .array(stockVestInputSchema)
    .max(STOCK_VESTS_MAX, `A grant has at most ${STOCK_VESTS_MAX} vests here.`)
    .refine((vests) => new Set(vests.map((vest) => vest.vest_date)).size === vests.length, 'Two vests are on the same day. Add their shares together.')
    .default([]),
});
export type StockGrantBody = z.infer<typeof stockGrantBodySchema>;
export type StockGrantInput = z.input<typeof stockGrantBodySchema>;

/** PATCH /api/stock-vests/:uuid: what happened when it vested. */
export const stockVestUpdateSchema = z.object(vestFacts).refine((body) => Object.values(body).some((value) => value !== undefined), 'Send the price, the shares withheld, the paycheck or the investment event.');
export type StockVestUpdateBody = z.infer<typeof stockVestUpdateSchema>;
export type StockVestUpdateInput = z.input<typeof stockVestUpdateSchema>;

/**
 * POST /api/stock-grants/last-day: a person's last day at an employer, from which every vest after
 * it is forfeited (kept, for the history); null when they work there after all.
 */
export const stockGrantLastDaySchema = z.object({ person_uuid: z.uuid(), employer_uuid: z.uuid(), last_day: calendarDay.nullable() });
export type StockGrantLastDayInput = z.input<typeof stockGrantLastDaySchema>;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const named = z.object({ uuid: z.uuid(), name: z.string() });

export const stockVestSchema = z.object({
  uuid: z.uuid(),
  vest_date: dayText,
  shares: responseDecimal,
  status: stockVestStatus,
  price_per_share: nullableResponseDecimal,
  shares_withheld: nullableResponseDecimal,
  /** The last day worked, when it was forfeited. */
  forfeited_on: nullableDayText,
  /**
   * What it is worth: an upcoming vest's shares at today's price (an estimate), a vested one's at the
   * price recorded; null without a price, and for a forfeited one.
   */
  value: nullableResponseAmount,
  /** `value` less the withholding: estimated for an upcoming vest, the shares withheld for a vested one (null until recorded). */
  value_after_withholding: nullableResponseAmount,
  paycheck: z.object({ uuid: z.uuid(), pay_date: dayText }).nullable(),
  holding_event: z.object({ uuid: z.uuid(), event_date: dayText, shares: nullableResponseDecimal, account: named }).nullable(),
  attachment_count: responseCount,
});
export type StockVest = z.infer<typeof stockVestSchema>;

/** A grant without its vests: what a vest's own answer names it by. */
const grantHeadSchema = z.object({
  uuid: z.uuid(),
  person: named,
  employer: named,
  security: z.object({ uuid: z.uuid(), ticker: z.string(), name: z.string() }),
  grant_date: dayText,
  grant_number: z.string().nullable(),
  shares: responseDecimal,
});

export const stockGrantSchema = grantHeadSchema.extend({
  vested_shares: responseDecimal,
  upcoming_shares: responseDecimal,
  forfeited_shares: responseDecimal,
  /** Shares granted that no vest covers yet. */
  unscheduled_shares: responseDecimal,
  notes: z.string().nullable(),
  attachment_count: responseCount,
  /** By day, the first first. */
  vests: z.array(stockVestSchema),
  created_at: instant,
  updated_at: instant,
});
export type StockGrant = z.infer<typeof stockGrantSchema>;

/**
 * A stock's price over the last STOCK_PRICE_DAYS days, from the closes kept (security_prices), as
 * they are after any split since. Null with none.
 */
export const stockPriceSchema = z.object({
  security: z.object({ uuid: z.uuid(), ticker: z.string(), name: z.string() }),
  latest: responseDecimal,
  latest_date: dayText,
  median: responseDecimal,
  average: responseDecimal,
  /** How many days have a close, and the first of them: few closes make a poor typical price. */
  closes: responseCount,
  since: dayText,
});
export type StockPrice = z.infer<typeof stockPriceSchema>;

/** The share an upcoming vest is estimated to lose to withholding: the person's own past vests' at that employer, else the flat rate. */
export const stockWithholdingSchema = z.object({ person_uuid: z.uuid(), employer_uuid: z.uuid(), rate: responseDecimal, from_past_vests: z.boolean() });
export type StockWithholding = z.infer<typeof stockWithholdingSchema>;

/** GET /api/stock-grants: every grant, the newest first. */
export const stockGrantListResponseSchema = z.object({
  today: dayText,
  grants: z.array(stockGrantSchema),
  /** The granted stocks with a price. */
  prices: z.array(stockPriceSchema),
  withholding: z.array(stockWithholdingSchema),
});
export type StockGrantList = z.infer<typeof stockGrantListResponseSchema>;

/** One grant, with its documents, newest first (what a write answers too). */
export const stockGrantDetailSchema = z.object({
  today: dayText,
  grant: stockGrantSchema.extend({ attachments: z.array(attachmentResponseSchema) }),
  price: stockPriceSchema.nullable(),
  withholding: stockWithholdingSchema,
});
export type StockGrantDetail = z.infer<typeof stockGrantDetailSchema>;

/** GET /api/stock-vests/:uuid: one vest, its grant and its documents (what a PATCH answers too). */
export const stockVestDetailSchema = z.object({
  today: dayText,
  vest: stockVestSchema.extend({ attachments: z.array(attachmentResponseSchema) }),
  grant: grantHeadSchema,
  /** The paychecks and the investment events near its day that may be its own: what the pickers offer. */
  nearby_paychecks: z.array(z.object({ uuid: z.uuid(), pay_date: dayText, gross_pay: responseAmount, net_pay: responseAmount })),
  nearby_holding_events: z.array(z.object({ uuid: z.uuid(), event_date: dayText, event_type: z.string(), shares: nullableResponseDecimal, account: named })),
});
export type StockVestDetail = z.infer<typeof stockVestDetailSchema>;

/** POST /api/stock-grants/last-day: how many vests are forfeited by it now. */
export const stockGrantLastDayResponseSchema = z.object({ forfeited: z.number().int() });

/** POST /api/stock-grants/prices: closes of the last year fetched for the granted stocks that lacked them. */
export const stockPriceFillResponseSchema = z.object({ securities: z.number().int(), closes: z.number().int(), failed: z.number().int() });
export type StockPriceFill = z.infer<typeof stockPriceFillResponseSchema>;

export const stockGrantDeletedResponseSchema = z.object({ deleted: z.literal(true), uuid: z.uuid() });

/** Refusal codes of the stock grant routes, and of the employer, person and security deletes for a grant's. */
export const STOCK_GRANT_ERROR_CODES = [
  'STOCK_GRANT_NOT_FOUND',
  'STOCK_VEST_NOT_FOUND',
  'GRANT_NUMBER_TAKEN',
  'VESTS_EXCEED_GRANT',
  'VEST_NOT_DUE',
  'VEST_FORFEITED',
  'VEST_RECORDED',
  'WITHHELD_EXCEEDS_VEST',
  'INVALID_REFERENCE',
  'VALIDATION_ERROR',
  'RECORD_BUSY',
  'EMPLOYER_HAS_STOCK_GRANTS',
  'PERSON_HAS_STOCK_GRANTS',
] as const;
