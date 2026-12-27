import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { TransactionTaxTypeResponse } from '@nuggets/shared';
import { mockApi } from '../../../test/apiServer';
import { security, uuidFor } from '../../../test/fixtures';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { TaxTypeBadge, TransactionTaxTypeField, taxTypeShort, taxTypeSourceText } from '../TransactionTaxTypeField';

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const UUID = uuidFor(141, 1);
const FUND = uuidFor(141, 2);
const none: TransactionTaxTypeResponse = { tax_type: null, tax_type_source: null, tax_type_unsure: false, dividend_pair_uuid: null, dividend_ticker: null, dividend_security_uuid: null, tax_type_options: ['dividend', 'interest', 'none'] };
const found: TransactionTaxTypeResponse = { ...none, tax_type: 'dividend', tax_type_source: 'found', dividend_ticker: 'AAA', dividend_security_uuid: FUND, dividend_pair_uuid: uuidFor(141, 3) };
const PUT = 'PUT /transactions/:uuid/tax-type';

const show = (fields: TransactionTaxTypeResponse & { import_description?: string }, answer: TransactionTaxTypeResponse = found) => {
  const api = mockApi({ [PUT]: answer, 'GET /investments/securities': [security({ id: 1, uuid: FUND, ticker: 'AAA', name: 'Made-up ETF' })] });
  renderWithProviders(
    <Theme>
      <TransactionTaxTypeField transaction={{ uuid: UUID, ...fields }} />
    </Theme>,
  );
  return api;
};

describe('TransactionTaxTypeField', () => {
  it('says what Nuggets found, and saves another choice as it is made', async () => {
    const api = show(found, { ...none, tax_type: 'none', tax_type_source: 'manual' });
    expect(screen.getByRole('combobox', { name: 'Tax type' })).toHaveTextContent('Automatic: Dividend from AAA');
    expect(screen.getByText(/^Nuggets found it\. Choose another to correct it\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /Paid by/ })).toHaveTextContent('AAA · Made-up ETF'));
    await userEvent.click(screen.getByRole('combobox', { name: 'Tax type' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Not for taxes' }));
    await waitFor(() => expect(api.calls(PUT).map((call) => call.body)).toEqual([{ tax_type: 'none' }]));
  });

  it('asks for no fund where the bank’s text is any fund’s', () => {
    show({ ...found, dividend_ticker: null, dividend_security_uuid: null, import_description: 'Dividend Received' });
    expect(screen.getByRole('combobox', { name: 'Tax type' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Paid by/ })).toBeNull();
  });

  it('goes back to automatic, and names who paid', async () => {
    const api = show({ ...found, tax_type_source: 'manual', dividend_ticker: null, dividend_security_uuid: null, import_description: 'SOME OTHER FUND' });
    await userEvent.click(screen.getByRole('button', { name: /Paid by/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'AAA · Made-up ETF' }));
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ tax_type: 'dividend', security_uuid: FUND }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Tax type' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Automatic' }));
    await waitFor(() => expect(api.calls(PUT)[1]?.body).toEqual({ tax_type: null }));
  });

  it('is not there for a transaction that takes none', () => {
    const api = show({ ...none, tax_type_options: [] });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(api.calls('GET /investments/securities')).toEqual([]);
  });

  it('offers the types its account and direction take, and one given before so that it can be cleared', async () => {
    const api = show({ ...none, tax_type: 'charitable_gift', tax_type_source: 'manual', tax_type_options: [] });
    await userEvent.click(screen.getByRole('combobox', { name: 'Tax type' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Automatic', 'Charitable gift']);
    await userEvent.click(screen.getByRole('option', { name: 'Automatic' }));
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ tax_type: null }));
  });

  it('puts each case in words', () => {
    const cases = [
      [found, 'Dividend from AAA', 'Dividend'],
      [{ ...none, dividend_pair_uuid: UUID, dividend_ticker: 'AAA' }, 'Reinvested dividend from AAA', 'Reinvested'],
      [{ ...none, tax_type: 'none' as const, tax_type_source: 'manual' as const }, 'Not for taxes', ''],
      [{ ...none, tax_type_unsure: true }, 'May be a dividend', 'Dividend?'],
      [none, null, ''],
    ] as const;
    for (const [fields, short, badge] of cases) {
      expect(taxTypeShort(fields)).toBe(short);
      const { container, unmount } = renderWithProviders(<TaxTypeBadge transaction={fields} />);
      expect(container.textContent).toBe(badge);
      unmount();
    }
    expect(taxTypeSourceText({ ...none, tax_type_unsure: true })).toContain('isn’t counted until you say so');
    expect(taxTypeSourceText({ ...none, tax_type_source: 'manual' })).toContain('by hand');
    expect(taxTypeSourceText(none)).toContain('nothing to count');
  });
});
