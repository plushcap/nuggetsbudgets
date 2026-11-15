import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { setFormatMoneyDefaults } from '@nuggets/shared';
import { LEDGER_NEGATIVE_STYLE, Money, ledgerMoney, ledgerMoneyFormat } from '../LedgerMoneyFormat';

/** Intl separates a currency from its number with a no-break space in some locales. */
const plain = (text: string | null) => (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

afterEach(() => setFormatMoneyDefaults({}));

describe('ledgerMoney', () => {
  it('shows an amount below zero in parentheses, the accounting way', () => {
    expect(LEDGER_NEGATIVE_STYLE).toBe('parentheses');
    expect(ledgerMoney(-12.5)).toBe('($12.50)');
    expect(ledgerMoney('-1234.56')).toBe('($1,234.56)');
    expect(ledgerMoney(1234.56)).toBe('$1,234.56');
    expect(ledgerMoney(0)).toBe('$0.00');
  });

  it('never shows a negative zero, in parentheses or otherwise', () => {
    expect(ledgerMoney(-0.004)).toBe('$0.00');
    expect(ledgerMoney(-0)).toBe('$0.00');
  });

  it('shows a missing amount as a dash, never as zero', () => {
    expect(ledgerMoney(null)).toBe('—');
    expect(ledgerMoney(undefined)).toBe('—');
    expect(ledgerMoney('')).toBe('—');
    expect(ledgerMoney(null, { fallback: 'Unavailable' })).toBe('Unavailable');
  });

  it("takes formatMoney's options, a sign in place of the parentheses included", () => {
    expect(ledgerMoney(42, { plusSign: true })).toBe('+$42.00');
    expect(ledgerMoney(-42, { plusSign: true })).toBe('($42.00)');
    expect(ledgerMoney(1234.56, { wholeUnits: true })).toBe('$1,235');
    expect(ledgerMoney(-5, { negative: 'sign' })).toBe('-$5.00');
  });

  it("follows the ledger's currency and locale", () => {
    setFormatMoneyDefaults({ currency: 'EUR', locale: 'de-DE' });
    expect(plain(ledgerMoney(-1234.5))).toBe('(1.234,50 €)');
    expect(plain(ledgerMoney(1234.5))).toBe('1.234,50 €');
  });
});

describe('ledgerMoneyFormat', () => {
  const setting = (setting_key: string, setting_value: string | null) => ({ setting_key, setting_value, setting_type: 'string', description: '' });

  it("reads the ledger's currency and locale from its general settings", () => {
    expect(ledgerMoneyFormat([setting('application_currency', 'GBP'), setting('application_locale', 'en-GB')] as never)).toEqual({ currency: 'GBP', locale: 'en-GB' });
  });

  it('gives null for one that is unset, empty or not sent', () => {
    expect(ledgerMoneyFormat([setting('application_currency', ''), setting('application_timezone', 'UTC')] as never)).toEqual({ currency: null, locale: null });
    expect(ledgerMoneyFormat([])).toEqual({ currency: null, locale: null });
  });
});

describe('Money', () => {
  it('shows an amount in tabular figures that never break across lines', () => {
    render(<Money amount={1234.5} />);
    const amount = screen.getByText('$1,234.50');
    expect(amount.tagName).toBe('SPAN');
    expect(amount).toHaveClass('tabular-nums', 'whitespace-nowrap');
  });

  it('shows a negative amount in parentheses, in the text\'s own colour unless told to colour it', () => {
    render(<Money amount="-12.50" />);
    const amount = screen.getByText('($12.50)');
    expect(amount.className).not.toMatch(/red|green/);
  });

  it('with tone="negative" is red below zero and uncoloured above', () => {
    render(
      <>
        <Money amount={-12.5} tone="negative" />
        <Money amount={30} tone="negative" />
      </>,
    );
    expect(screen.getByText('($12.50)')).toHaveClass('text-[var(--red-11)]');
    expect(screen.getByText('$30.00').className).not.toMatch(/red|green/);
  });

  it('with tone="signed" is red below zero, green above, and neither at zero', () => {
    render(
      <>
        <Money amount={-7} tone="signed" />
        <Money amount={7} tone="signed" plusSign />
        <Money amount={0} tone="signed" />
        <Money amount={-0.004} tone="signed" />
      </>,
    );
    expect(screen.getByText('($7.00)')).toHaveClass('text-[var(--red-11)]');
    expect(screen.getByText('+$7.00')).toHaveClass('text-[var(--green-11)]');
    for (const zero of screen.getAllByText('$0.00')) expect(zero.className).not.toMatch(/red|green/);
  });

  it('shows the fallback, uncoloured, for an amount that is missing', () => {
    render(
      <>
        <Money amount={null} tone="signed" />
        <Money amount="" tone="negative" fallback="Unavailable" />
      </>,
    );
    expect(screen.getByText('—').className).not.toMatch(/red|green/);
    expect(screen.getByText('Unavailable').className).not.toMatch(/red|green/);
  });

  it('adds the classes it is given and passes on the format options', () => {
    render(<Money amount={1999.99} wholeUnits className="figure-2" />);
    expect(screen.getByText('$2,000')).toHaveClass('figure-2', 'tabular-nums');
  });
});
