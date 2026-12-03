import { z } from 'zod';
import { DECIMAL_TEXT, DECIMAL_TEXT_MAX_LENGTH } from '@nuggets/shared';

/**
 * A boolean that also takes "true"/"false", as models sometimes send one. Not
 * z.coerce.boolean(), which reads any non-empty string, "false" included, as true.
 */
export const booleanInput = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

const DECIMAL_ARG_MESSAGE = 'must be a number, or a decimal number as text';

/**
 * An amount, price, share count, hours, rate, percent or weight the backend stores: a number, or
 * decimal text ("12.34", "-5", ".5") sent on unchanged. The backend reads either exactly, at its
 * column's scale, and refuses what the column can't hold as written; z.coerce.number() made a
 * model's "12.3400000000000001" 12.34 (and "1e2" 100) before the backend saw it. Text that
 * isn't a decimal at all is refused here. Trimmed, as the backend's moneyInput and decimalInput
 * trim (" 12.3" reads as 12.3), and capped at its length. Ids and pages keep z.coerce.number(),
 * and so do the what-if figures the reports read from a query string.
 */
export const decimalArg = () => z.union([z.number(), z.string().trim().max(DECIMAL_TEXT_MAX_LENGTH, DECIMAL_ARG_MESSAGE).regex(DECIMAL_TEXT, DECIMAL_ARG_MESSAGE)]);
