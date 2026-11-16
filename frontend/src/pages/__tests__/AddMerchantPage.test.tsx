import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { merchantRuleMatchesResponseSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { merchant, merchantRule, uuidFor } from '../../test/fixtures';
import AddMerchantPage from '../AddMerchantPage';

/**
 * Add merchant: the merchant's fields, and a matching rule suggested from its name, counted by
 * the server as the name is typed. Saving makes the merchant, then the rule, then (when asked)
 * gives it the rule's matches; a rule that fails leaves the merchant, says so, and goes to its rules.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const created = merchant({ id: 7, name: 'Blue Kettle Cafe' });
const COUNT = 'GET /merchants/rule-matches';
const CREATE = 'POST /merchants';
const CREATE_RULE = 'POST /merchants/:uuid/rules';
const APPLY = 'POST /merchants/:uuid/apply-rules';
const TAKE = 'POST /merchants/:uuid/take-rule-matches';

/** A count as the server answers it, for whatever rule was asked. */
const countOf = (req: ApiRequest, overrides: Record<string, unknown> = {}) =>
  merchantRuleMatchesResponseSchema.parse({
    method: req.query.get('method'),
    matching_text: req.query.get('text'),
    since: '2025-11-15',
    unmatchedCount: 3,
    thisMerchantCount: 0,
    autoCreatedCount: 0,
    autoCreatedMerchantCount: 0,
    autoCreatedMerchants: [],
    closedCount: 0,
    otherMerchantCount: 0,
    otherMerchants: [],
    examples: [{ id: 91, uuid: uuidFor(40, 91), bank_text: 'BLUE KETTLE CAFE #3', transaction_date: '2026-11-01', amount: '-4.50' }],
    unmatchedIds: [91, 92, 93],
    matchesToken: 'counted-1',
    ...overrides,
  });

const routes = (count: (req: ApiRequest) => unknown = (req) => countOf(req)) => ({
  [COUNT]: count,
  'GET /tags': [],
  [CREATE]: { status: 201, body: created },
  [CREATE_RULE]: (req: ApiRequest) => ({ status: 201, body: merchantRule({ id: 3, merchant_id: 7, ...(req.body as { matching_text: string }) }) }),
  [APPLY]: { updatedCount: 3, skippedAssignedCount: 0, merchantName: 'Blue Kettle Cafe', message: 'Applied merchant "Blue Kettle Cafe" to 3 transactions' },
});

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/merchants/add" element={<AddMerchantPage />} />
        <Route path="/settings/merchants" element={<p>Merchant list</p>} />
        <Route path="/settings/merchants/:uuid/rules" element={<p>Rules page</p>} />
      </Routes>
    </Theme>,
    { route: '/settings/merchants/add' },
  );

const typeName = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.type(await screen.findByRole('textbox', { name: /^Name/ }), name);
};

describe('AddMerchantPage: a rule suggested from the name', () => {
  it('suggests "contains" the name as a bank writes it, counts it, and ticks it when it only matches unassigned imports', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'The Blue Kettle Cafe, Inc.');
    expect(screen.getByRole('textbox', { name: 'Matching text' })).toHaveValue('Blue Kettle Cafe');
    expect(await screen.findByText('Matches 3 imported transactions without a merchant in the last 12 months.')).toBeInTheDocument();
    expect(screen.getByText('BLUE KETTLE CAFE #3')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).toBeChecked());
    // Debounced: one count for the settled text, not one per key.
    const asked = api.calls(COUNT).map((r) => r.query.get('text'));
    expect(asked[asked.length - 1]).toBe('Blue Kettle Cafe');
    expect(asked.length).toBeLessThan(5);
    expect(api.calls(COUNT)[0].query.get('method')).toBe('contains');
    expect(api.calls(COUNT)[0].query.has('merchant_uuid')).toBe(false);
  });

  it('leaves it unticked when it would also match another merchant’s transactions, and says whose', async () => {
    mockApi(routes((req) => countOf(req, { otherMerchantCount: 2, otherMerchants: [{ uuid: uuidFor(33, 9), name: 'Kettle Corner', count: 2 }] })));
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle');
    expect(await screen.findByRole('note')).toHaveTextContent('Also matches 2 transactions of other merchants');
    expect(screen.getByRole('note')).toHaveTextContent('Kettle Corner (2)');
    expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).not.toBeChecked();
  });

  it('leaves it unticked when it matches nothing', async () => {
    mockApi(routes((req) => countOf(req, { unmatchedCount: 0, examples: [], unmatchedIds: [] })));
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle');
    expect(await screen.findByText('Matches no imported transaction without a merchant in the last 12 months.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).not.toBeChecked();
  });

  it('saves the merchant, then its rule (the text as edited), then gives it the matches, ticked when every match is one it may take', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    const text = screen.getByRole('textbox', { name: 'Matching text' });
    await user.clear(text);
    await user.type(text, 'BLUE KETTLE');
    await waitFor(() => expect(api.calls(COUNT).slice(-1)[0]?.query.get('text')).toBe('BLUE KETTLE'));
    await waitFor(async () => expect(await screen.findByRole('checkbox', { name: /Give it the 3 matches without a merchant/ })).toBeChecked());
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));

    expect(await screen.findByText('Merchant list')).toBeInTheDocument();
    expect(api.calls(CREATE)).toHaveLength(1);
    expect(api.calls(CREATE_RULE)[0].params.uuid).toBe(created.uuid);
    expect(api.calls(CREATE_RULE)[0].body).toEqual({ method: 'contains', matching_text: 'BLUE KETTLE' });
    // Counted again for the new merchant, then applied only to those still without one.
    expect(api.calls(COUNT).filter((r) => r.query.get('merchant_uuid') === created.uuid)).toHaveLength(1);
    expect(api.calls(APPLY)[0].body).toEqual({ transactionIds: [91, 92, 93], onlyWithoutMerchant: true });
    expect(toast.success).toHaveBeenCalledWith('Merchant and rule added. Applied merchant "Blue Kettle Cafe" to 3 transactions');
  });

  it('asks again whether to give the matches once the name changes the rule', async () => {
    mockApi(routes((req) => countOf(req, req.query.get('text') === 'Blue Kettle' ? { unmatchedCount: 250 } : {})));
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    const give = await screen.findByRole('checkbox', { name: /Give it the 3 matches/ });
    await waitFor(() => expect(give).toBeChecked());
    await user.click(give);
    expect(give).not.toBeChecked();
    // The person's "no" was for that rule: the new one starts from its own count.
    const name = screen.getByRole('textbox', { name: /^Name/ });
    await user.clear(name);
    await user.type(name, 'Blue Kettle');
    await waitFor(async () => expect(await screen.findByRole('checkbox', { name: /Give it the 250 matches/ })).toBeChecked());
  });

  it('leaves the matches alone unless asked when the rule also matches another merchant’s transactions', async () => {
    const api = mockApi(routes((req) => countOf(req, { otherMerchantCount: 2, otherMerchants: [{ uuid: uuidFor(33, 9), name: 'Kettle Corner', count: 2 }] })));
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle');
    await screen.findByRole('note');
    await user.click(screen.getByRole('checkbox', { name: 'Also add this rule' }));
    expect(await screen.findByRole('checkbox', { name: /Give it the 3 matches/ })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));
    expect(await screen.findByText('Merchant list')).toBeInTheDocument();
    expect(api.calls(CREATE_RULE)).toHaveLength(1);
    expect(api.calls(APPLY)).toHaveLength(0);
    expect(api.calls(TAKE)).toHaveLength(0);
  });

  describe('with matches under merchants the import created', () => {
    const autoCreated = {
      unmatchedCount: 1,
      unmatchedIds: [91],
      autoCreatedCount: 4,
      autoCreatedMerchantCount: 2,
      autoCreatedMerchants: [
        { uuid: uuidFor(22, 1), name: 'BLUE KETTLE CAFE #3', count: 3, total: 3, closedCount: 0 },
        { uuid: uuidFor(22, 2), name: 'BLUE KETTLE 0193', count: 1, total: 2, closedCount: 0 },
      ],
    };
    const taken = {
      merchantName: 'Blue Kettle Cafe',
      movedCount: 5,
      fromUnassignedCount: 1,
      fromAutoCreatedCount: 4,
      skippedClosedCount: 0,
      mergedMerchants: [{ uuid: uuidFor(22, 1), name: 'BLUE KETTLE CAFE #3' }],
      message: 'Gave "Blue Kettle Cafe" 5 transactions; merged away BLUE KETTLE CAFE #3',
    };

    it('counts them in the live count and in what it offers to give the merchant', async () => {
      mockApi(routes((req) => countOf(req, autoCreated)));
      renderPage();
      const user = userEvent.setup();
      await typeName(user, 'Blue Kettle Cafe');
      expect(
        await screen.findByText(
          '4 matches are under merchants the import created: BLUE KETTLE CAFE #3 (3), BLUE KETTLE 0193 (1). They can move here; a merchant left with none is merged away.',
        ),
      ).toBeInTheDocument();
      await waitFor(async () =>
        expect(await screen.findByRole('checkbox', { name: 'Give it the 5 matches without a merchant or under merchants the import created once it is saved' })).toBeChecked(),
      );
      expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).toBeChecked();
    });

    it('asks before saving, naming what moves and what is merged away, then takes them in one request as counted', async () => {
      const api = mockApi({ ...routes((req) => countOf(req, autoCreated)), [TAKE]: taken });
      renderPage();
      const user = userEvent.setup();
      await typeName(user, 'Blue Kettle Cafe');
      await waitFor(async () => expect(await screen.findByRole('checkbox', { name: /Give it the 5 matches/ })).toBeChecked());
      await user.click(screen.getByRole('button', { name: 'Add merchant' }));
      const ask = await screen.findByRole('alertdialog');
      expect(ask).toHaveTextContent('Move 5 transactions to Blue Kettle Cafe?');
      expect(ask).toHaveTextContent(
        'Of the imported transactions the rule matches, 1 has no merchant and 4 are under 2 merchants the import created. All 5 move to Blue Kettle Cafe. Merged away into Blue Kettle Cafe, as nothing is left under them: BLUE KETTLE CAFE #3. Kept, with the transactions that stay: BLUE KETTLE 0193 (1 stays).',
      );
      expect(api.calls(CREATE)).toHaveLength(0);
      await user.click(within(ask).getByRole('button', { name: 'Add and move' }));

      expect(await screen.findByText('Merchant list')).toBeInTheDocument();
      expect(api.calls(CREATE)).toHaveLength(1);
      expect(api.calls(CREATE_RULE)).toHaveLength(1);
      expect(api.calls(TAKE)).toHaveLength(1);
      expect(api.calls(TAKE)[0].params.uuid).toBe(created.uuid);
      expect(api.calls(TAKE)[0].body).toEqual({ method: 'contains', text: 'Blue Kettle Cafe', matchesToken: 'counted-1' });
      expect(api.calls(APPLY)).toHaveLength(0);
      expect(toast.success).toHaveBeenCalledWith(`Merchant and rule added. ${taken.message}`);
    });

    it('saves nothing when the person cancels', async () => {
      const api = mockApi({ ...routes((req) => countOf(req, autoCreated)), [TAKE]: taken });
      renderPage();
      const user = userEvent.setup();
      await typeName(user, 'Blue Kettle Cafe');
      await waitFor(async () => expect(await screen.findByRole('checkbox', { name: /Give it the 5 matches/ })).toBeChecked());
      await user.click(screen.getByRole('button', { name: 'Add merchant' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(api.calls(CREATE)).toHaveLength(0);
      expect(api.calls(TAKE)).toHaveLength(0);
    });

    it('counts again and asks again when the matches changed before they moved', async () => {
      let takes = 0;
      const api = mockApi({
        ...routes((req) => countOf(req, req.query.has('merchant_uuid') ? { ...autoCreated, autoCreatedCount: 5, matchesToken: 'counted-2' } : autoCreated)),
        [TAKE]: () => {
          takes += 1;
          return takes === 1
            ? { status: 409, body: { error: 'The matches have changed', code: 'RULE_MATCHES_CHANGED', message: 'They changed.', requestId: 'r3' } }
            : { status: 200, body: { ...taken, movedCount: 6 } };
        },
      });
      renderPage();
      const user = userEvent.setup();
      await typeName(user, 'Blue Kettle Cafe');
      await waitFor(async () => expect(await screen.findByRole('checkbox', { name: /Give it the 5 matches/ })).toBeChecked());
      await user.click(screen.getByRole('button', { name: 'Add merchant' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Add and move' }));
      const again = await screen.findByRole('alertdialog', { name: /Move 6 transactions/ });
      expect(again).toHaveTextContent('The matches changed after they were counted, so nothing moved yet.');
      await user.click(within(again).getByRole('button', { name: 'Move them' }));
      expect(await screen.findByText('Merchant list')).toBeInTheDocument();
      expect(api.calls(TAKE).map((r) => (r.body as { matchesToken: string }).matchesToken)).toEqual(['counted-1', 'counted-2']);
    });
  });

  it('saves only the merchant when the rule is unticked', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    const include = screen.getByRole('checkbox', { name: 'Also add this rule' });
    await waitFor(() => expect(include).toBeChecked());
    await user.click(include);
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));
    expect(await screen.findByText('Merchant list')).toBeInTheDocument();
    expect(api.calls(CREATE)).toHaveLength(1);
    expect(api.calls(CREATE_RULE)).toHaveLength(0);
    expect(api.calls(APPLY)).toHaveLength(0);
    expect(toast.success).toHaveBeenCalledWith('Merchant created successfully');
  });

  it('keeps the merchant when its rule is refused, says so, and goes to its rules', async () => {
    const api = mockApi({
      ...routes(),
      [CREATE_RULE]: { status: 400, body: { error: 'Too many regular expression rules', message: 'A tenant can have up to 50 rules', code: 'TOO_MANY_REGEX_RULES', requestId: 'r1' } },
    });
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).toBeChecked());
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));
    expect(await screen.findByText('Rules page')).toBeInTheDocument();
    expect(api.calls(CREATE)).toHaveLength(1);
    expect(api.calls(APPLY)).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledWith(
      // The API's words, in the UI's ("ledger").
      'Blue Kettle Cafe was added, but its rule wasn’t: A ledger can have up to 50 rules. Add it on this page.',
      expect.anything(),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('saves nothing while a rule the person ticked has no text', async () => {
    const api = mockApi(routes((req) => countOf(req, { unmatchedCount: 0, examples: [], unmatchedIds: [] })));
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    const include = screen.getByRole('checkbox', { name: 'Also add this rule' });
    await screen.findByText('Matches no imported transaction without a merchant in the last 12 months.');
    await user.click(include);
    expect(include).toBeChecked();
    await user.clear(screen.getByRole('textbox', { name: 'Matching text' }));
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Enter the text to match, or untick “Also add this rule”.'));
    expect(api.calls(CREATE)).toHaveLength(0);
  });

  it('unticks a rule it ticked itself once the rule has no text', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    const include = screen.getByRole('checkbox', { name: 'Also add this rule' });
    await waitFor(() => expect(include).toBeChecked());
    await user.clear(screen.getByRole('textbox', { name: 'Matching text' }));
    expect(include).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));
    expect(await screen.findByText('Merchant list')).toBeInTheDocument();
    expect(api.calls(CREATE_RULE)).toHaveLength(0);
  });

  it('counts a rule changed just before saving, and stops when it would also match other merchants’ transactions', async () => {
    const api = mockApi(
      routes((req) => (req.query.get('text') === 'BLUE' ? countOf(req, { otherMerchantCount: 40, otherMerchants: [{ uuid: uuidFor(33, 9), name: 'Blue Bottle', count: 40 }] }) : countOf(req))),
    );
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).toBeChecked());
    const text = screen.getByRole('textbox', { name: 'Matching text' });
    await user.clear(text);
    await user.type(text, 'BLUE');
    // At once, before the count of the new text.
    await user.click(screen.getByRole('button', { name: 'Add merchant' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The rule also matches 40 transactions of other merchants. Check it, then save again.'),
    );
    expect(api.calls(CREATE)).toHaveLength(0);
    expect(api.calls(CREATE_RULE)).toHaveLength(0);
    // The page then shows that count, and no longer ticks the rule itself.
    expect(await screen.findByRole('note')).toHaveTextContent('Blue Bottle (40)');
    expect(screen.getByRole('checkbox', { name: 'Also add this rule' })).not.toBeChecked();
  });

  it('offers no regular expression: what the import does with one can’t be counted here', async () => {
    mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await typeName(user, 'Blue Kettle Cafe');
    await user.click(screen.getByRole('combobox', { name: 'Matching method' }));
    expect(await screen.findByRole('option', { name: 'Starts with' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Regular expression' })).not.toBeInTheDocument();
  });
});
