import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { ACTIVITY_KINDS, ACTIVITY_KIND_INFO, type ActivityTypes, type TransactionActivity } from '@nuggets/shared';
import { mockApi } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { ActivityBadge, ActivityFact, TransactionActivityField, activityShort, activitySourceText } from '../TransactionActivityField';

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
afterEach(() => vi.unstubAllGlobals());

const UUID = uuidFor(150, 1);
const OWN = uuidFor(150, 2);
const PUT = 'PUT /transactions/:uuid/activity';
const types: ActivityTypes = {
  kinds: ACTIVITY_KINDS.map((kind) => ({ kind, group: ACTIVITY_KIND_INFO[kind].group, name: ACTIVITY_KIND_INFO[kind].label, renamed: false, types: kind === 'plan_fee' ? [{ uuid: OWN, name: 'Loan fee', transactions: 0 }] : [] })),
};
const none: TransactionActivity = { kind: null, type_uuid: null, name: null, group: null, set_by: null, amount: 50, sign_unusual: false, takes_source: false, details: [] };
const found: TransactionActivity = { ...none, kind: 'contribution', name: 'Contribution', group: 'money_in', set_by: 'found', takes_source: true };
const detail = (over: Partial<TransactionActivity['details'][number]> = {}) => ({ uuid: uuidFor(150, 3), source: null, investment: null, shares: null, amount: null, ...over });

const show = (activity: TransactionActivity | null, amount = 50) => {
  const api = mockApi({ [PUT]: { activity: activity ?? null }, 'GET /activity-types': types });
  renderWithProviders(
    <Theme>
      <TransactionActivityField transaction={{ uuid: UUID, amount, activity }} />
    </Theme>,
  );
  return api;
};
const choose = async (box: string, option: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: box }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

describe('TransactionActivityField', () => {
  it('says what Nuggets worked out, and saves the ledger’s own type under its kind', async () => {
    const api = show(found);
    expect(screen.getByRole('combobox', { name: 'Activity type' })).toHaveTextContent('Automatic: Contribution');
    await waitFor(() => expect(api.calls('GET /activity-types')).toHaveLength(1));
    await choose('Activity type', 'Loan fee');
    await waitFor(() => expect(api.calls(PUT).map((call) => call.body)).toEqual([{ kind: 'plan_fee', type_uuid: OWN, same_wording: false }]));
  });

  it('saves a source with the type it has, and offers none where the account has none', async () => {
    const api = show(found);
    await choose('Source', 'Employer match');
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ kind: 'contribution', type_uuid: null, source: 'employer_match' }));
  });

  it('uses an answer for every row that says the same, and takes that back', async () => {
    const api = show({ ...found, set_by: 'person' });
    await userEvent.click(screen.getByRole('button', { name: 'Use for every row that says the same' }));
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ kind: 'contribution', type_uuid: null, same_wording: true }));
  });

  it('takes back an answer given for a wording by going back to automatic', async () => {
    const api = show({ ...found, set_by: 'wording' });
    expect(screen.queryByRole('button', { name: 'Use for every row that says the same' })).toBeNull();
    await choose('Activity type', 'Automatic');
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ kind: null, same_wording: true }));
  });

  it('offers to count a wrong sign the other way, and to go back to the bank’s amount', async () => {
    const api = show({ ...found, amount: -50.1, sign_unusual: true }, -50.1);
    await userEvent.click(screen.getByRole('button', { name: 'Count it as $50.10' }));
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ kind: 'contribution', type_uuid: null, amount: 50.1 }));
  });

  it('says what the reports count when it isn’t the bank’s amount', async () => {
    const api = show({ ...found, set_by: 'person', amount: 50, details: [detail({ amount: 50 })] }, -50);
    expect(screen.getByText(/The activity report counts \$50\.00/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Count the bank’s amount' }));
    await waitFor(() => expect(api.calls(PUT)[0]?.body).toEqual({ kind: 'contribution', type_uuid: null, amount: null }));
  });

  it('leaves the sources of a row of several parts to the import, and is not there outside an investment account', () => {
    show({ ...found, details: [detail({ source: 'pre_tax', amount: 30 }), detail({ source: 'employer_match', amount: 20 })] });
    expect(screen.queryByRole('combobox', { name: 'Source' })).toBeNull();
    const { container } = renderWithProviders(<TransactionActivityField transaction={{ uuid: UUID, amount: 1, activity: null }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('puts each case in words', () => {
    const match = { ...found, name: 'Employer match', details: [detail({ source: 'employer_match' })] };
    expect(activityShort(match)).toBe('Employer match');
    expect(activityShort({ ...found, details: [detail({ source: 'roth' }), detail({ source: 'roth' })] })).toBe('Contribution · Roth');
    expect(activityShort(none)).toBeNull();
    expect(activitySourceText(none)).toContain('doesn’t say');
    const badge = (activity: TransactionActivity) => {
      const { container, unmount } = renderWithProviders(<ActivityBadge transaction={{ activity }} />);
      const { textContent } = container;
      unmount();
      return textContent;
    };
    expect(badge(match)).toBe('Employer match');
    expect(badge(none)).toBe('');
    // The tax type's own mark says a dividend already, unless something about it needs a look.
    expect(badge({ ...found, kind: 'dividend', name: 'Dividend' })).toBe('');
    expect(badge({ ...found, kind: 'dividend', name: 'Dividend', sign_unusual: true })).toBe('Dividend');
    renderWithProviders(<ActivityFact transaction={{ activity: { ...match, details: [detail({ source: 'pre_tax', amount: 30 }), detail({ source: 'employer_match', amount: 20 })] } }} />);
    expect(screen.getByText('2 parts: Pre-tax $30.00, Employer match $20.00')).toBeInTheDocument();
  });
});
