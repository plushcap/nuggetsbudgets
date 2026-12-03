import React, { Fragment } from 'react';
import { formatMoney, formatMoneyDefaults, setFormatMoneyDefaults, type FormatMoneyOptions } from '@nuggets/shared';
import { useGeneralSettingsQuery } from '../hooks/queries/settings';
import type { SystemSetting } from '../services/api';
import PageLoader from './PageLoader';
import LoadError from './LoadError';
import { TONE_TEXT, classes } from './displayTones';
import { toCents } from '../utils/currency';

/** The ledger's currency and locale among its general settings; unset (or not sent) is the default's. */
export function ledgerMoneyFormat(settings: readonly SystemSetting[]): { currency: string | null; locale: string | null } {
  const value = (key: string) => settings.find((setting) => setting.setting_key === key)?.setting_value || null;
  return { currency: value('application_currency'), locale: value('application_locale') };
}

/**
 * How the app shows an amount below zero: in parentheses, the accounting way, ($12.50). A ledger
 * has no setting for it (General Settings keeps its currency and locale only), so this is the
 * one place that says so: `ledgerMoney` and `<Money>` read it, and a setting would be read here.
 */
export const LEDGER_NEGATIVE_STYLE: NonNullable<FormatMoneyOptions['negative']> = 'parentheses';

/** `ledgerMoney`'s options: formatMoney's, with the ledger's negative style unless one is named. */
export type LedgerMoneyOptions = FormatMoneyOptions;

/**
 * An amount as the ledger shows it: its currency and locale (formatMoney's defaults, which
 * LedgerMoneyFormat sets), a negative one in parentheses. A missing amount is "—", never $0.00.
 */
export const ledgerMoney = (amount: number | string | null | undefined, options: LedgerMoneyOptions = {}): string =>
  formatMoney(amount, { negative: LEDGER_NEGATIVE_STYLE, ...options });

/** Whether an amount is below zero by its cents: -0.004 shows as $0.00 and isn't. */
const belowZero = (amount: number | string | null | undefined): boolean | null => {
  const value = typeof amount === 'number' ? amount : amount == null || amount.trim() === '' ? NaN : Number(amount);
  if (!Number.isFinite(value)) return null;
  const cents = toCents(value);
  return cents === 0 ? null : cents < 0;
};

export interface MoneyProps extends LedgerMoneyOptions {
  /** A number, or the NUMERIC text the API sends ('-12.50'); null or '' shows the fallback. */
  amount: number | string | null | undefined;
  /**
   * Colour by sign. `negative`: an amount below zero is red (a ledger's rows, a liability).
   * `signed`: below zero red, above zero green (a change, a variance). Default `none`: the
   * text's own colour (a statement's "Less:" lines).
   */
  tone?: 'none' | 'negative' | 'signed';
  className?: string;
}

/**
 * An amount of money on a page: the ledger's format, tabular figures that line up in a column,
 * a negative one in parentheses, never broken across lines.
 *
 *   <Money amount={row.amount} tone="negative" />        ($12.50) in red
 *   <Money amount={change} tone="signed" plusSign />     +$4,210.90 in green
 */
export const Money: React.FC<MoneyProps> = ({ amount, tone = 'none', className, ...options }) => {
  const negative = tone === 'none' ? null : belowZero(amount);
  const colour = negative === true ? TONE_TEXT.red : negative === false && tone === 'signed' ? TONE_TEXT.green : undefined;
  return <span className={classes('tabular-nums whitespace-nowrap', colour, className)}>{ledgerMoney(amount, options)}</span>;
};

/**
 * Shows the active ledger's money in its own currency and locale (General Settings), as
 * utils/timezone.ts keeps its time zone: it makes them formatMoney's defaults
 * (setFormatMoneyDefaults), so every amount a page shows with formatMoney, and an amount
 * box's sign and grouping (CurrencyInput), follows the ledger. A ledger that hasn't set them
 * shows USD in en-US.
 *
 * Its pages render once its settings have loaded, never before: until then (the first load, or
 * a ledger switch, which empties them, resetLedgerData) a loader stands in for them, and the
 * defaults are USD in en-US, so no amount of one ledger shows in another's format, nor in a
 * format the ledger doesn't use. If they don't load, it says so and offers to try again, rather
 * than guess a currency.
 *
 * The pages read the defaults as they render, so when they change (an admin saving new ones)
 * the pages under this are drawn again from scratch (`key`).
 */
const LedgerMoneyFormat: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { data, isError, error, refetch, isFetching } = useGeneralSettingsQuery();
  if (data) {
    // Set before the pages below render, in this same pass. The same answer sets the same
    // values, and keeps the key.
    setFormatMoneyDefaults(ledgerMoneyFormat(data));
    const { currency, locale } = formatMoneyDefaults();
    return <Fragment key={`${currency}|${locale}`}>{children}</Fragment>;
  }
  setFormatMoneyDefaults({});
  if (isError) {
    return (
      <LoadError
        title="This ledger didn't load"
        message="Its settings, which say what currency its amounts are in, didn't load, so its pages can't open yet."
        error={error}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return <PageLoader label="Loading…" />;
};

export default LedgerMoneyFormat;
