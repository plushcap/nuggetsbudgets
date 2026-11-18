import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { labelledLine, mockApi } from '../../../test/apiServer';
import TaxSourceCard from '../TaxSourceCard';
import { ACCOUNT_UUID, TRANSACTION_UUID, basisEntry, transactionBasis } from '../../accounts/__tests__/rothBasisFixtures';

/** The Tax source card of a retirement account's transaction. Made-up figures. */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const route = `/retirement-basis/transactions/${TRANSACTION_UUID}`;
const renderCard = (answer: ReturnType<typeof transactionBasis>) => {
  const api = mockApi({ [`GET ${route}`]: answer, [`PUT ${route}`]: answer });
  renderWithProviders(
    <Theme>
      <TaxSourceCard transactionUuid={TRANSACTION_UUID} />
    </Theme>,
  );
  return api;
};

afterEach(() => vi.unstubAllGlobals());

describe('TaxSourceCard', () => {
  it('shows nothing for an account that isn’t a retirement one', async () => {
    const api = renderCard(transactionBasis({ eligible: false, ineligible_reason: 'This account isn’t a retirement account.' }));
    await vi.waitFor(() => expect(api.calls(`GET ${route}`)).toHaveLength(1));
    expect(screen.queryByText('Tax source')).not.toBeInTheDocument();
  });

  it('shows a deposit partly split with its remainder, and saves it as said', async () => {
    const api = renderCard(
      transactionBasis({
        entries: [
          basisEntry({ transaction_uuid: TRANSACTION_UUID, source: 'pre_tax', tax_year: 2026, amount: '500.00' }),
          basisEntry({ uuid: '0193a1b2-0000-7000-8000-0000000000c3', transaction_uuid: TRANSACTION_UUID, source: 'employer', tax_year: 2026, amount: '100.00' }),
        ],
      }),
    );
    expect(await screen.findByText('Tax source')).toBeInTheDocument();
    expect(screen.getByText(/You can save with a remainder/)).toBeInTheDocument();
    expect(labelledLine(screen.getByText('Remainder'))).toMatch(/\$100\.00/);
    expect(labelledLine(screen.getByText('Split'))).toMatch(/\$600\.00 of \$700\.00/);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save tax source' }));
    await vi.waitFor(() => expect(api.calls(`PUT ${route}`)).toHaveLength(1));
    expect(api.calls(`PUT ${route}`)[0]?.body).toEqual({
      entries: [
        { kind: 'contribution', source: 'pre_tax', tax_year: 2026, amount: '500.00' },
        { kind: 'contribution', source: 'employer', tax_year: 2026, amount: '100.00' },
      ],
    });
  });

  it('shows and keeps a conversion’s partial taxable part', async () => {
    const api = renderCard(
      transactionBasis({
        workplace: false,
        amount: '1000.00',
        entries: [basisEntry({ transaction_uuid: TRANSACTION_UUID, kind: 'conversion', tax_year: 2026, amount: '1000.00', taxable_amount: '300.00' })],
      }),
    );
    expect(await screen.findByLabelText('Taxable when converted')).toHaveValue('300.00');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save tax source' }));
    await vi.waitFor(() => expect(api.calls(`PUT ${route}`)).toHaveLength(1));
    expect(api.calls(`PUT ${route}`)[0]?.body).toEqual({ entries: [{ kind: 'conversion', source: 'roth', tax_year: 2026, amount: '1000.00', taxable_amount: '300.00' }] });
  });

  it('says when a rule filled it in, and what a whole conversion counts as', async () => {
    renderCard(
      transactionBasis({
        workplace: false,
        account_name: 'Test Roth',
        amount: '900.00',
        entries: [basisEntry({ transaction_uuid: TRANSACTION_UUID, kind: 'conversion', tax_year: 2026, amount: '900.00', origin: 'rule', rule_uuid: '0193a1b2-0000-7000-8000-0000000000e1', rule_name: 'Conversions' })],
        rule: {
          uuid: '0193a1b2-0000-7000-8000-0000000000e1',
          account_uuid: ACCOUNT_UUID,
          name: 'Conversions',
          priority: 0,
          is_active: true,
          direction: 'in',
          counterpart_account_uuid: '0193a1b2-0000-7000-8000-0000000000f1',
          counterpart_account_name: 'Test Traditional IRA',
          match_method: null,
          match_text: null,
          result_kind: 'conversion',
          result_source: 'roth',
          tax_year_rule: 'date_year',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      }),
    );
    expect(await screen.findByText('Filled in by a rule: a transfer from Test Traditional IRA is a conversion.')).toBeInTheDocument();
    expect(screen.getByText('Counts toward the Roth basis as a 2026 conversion, free of the 10% from Jan 1, 2031.')).toBeInTheDocument();
  });
});
