import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { merchantRuleMatchesResponseSchema, merchantRuleSuggestionsResponseSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { merchant, merchantRule, uuidFor } from '../../test/fixtures';
import MerchantRulesPage from '../MerchantRulesPage';

/**
 * A merchant's Rules page: the rules in a table, a rule added in a dialog, a bank description
 * tried against them in the page, and the transactions they match that aren't the merchant's
 * yet, found and applied.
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
afterEach(() => vi.unstubAllGlobals());

const mart = merchant({ id: 1, name: 'Sample Mart' });
const rule = merchantRule({ id: 4, method: 'starts_with', matching_text: 'SMPL' });
const match = {
  id: 71,
  uuid: uuidFor(40, 71),
  description: 'SMPL MART 0042',
  import_payee: null,
  amount: '-12.50',
  transaction_date: '2026-03-04',
  type: 'expense',
  account_name: 'Everyday',
  matchingRule: { id: 4, method: 'starts_with', matching_text: 'SMPL' },
};
const CREATE = 'POST /merchants/:uuid/rules';
const SUGGEST = 'GET /merchants/:uuid/rule-suggestions';
const COUNT = 'GET /merchants/rule-matches';
const noSuggestions = { since: '2025-11-15', scanned: 0, scanLimited: false, suggestions: [] };
/** A suggested rule's count as the server answers it (checked against the API's schema). */
const suggestion = (overrides: Record<string, unknown>) => ({
  method: 'contains',
  matching_text: 'SAMPLE MART',
  since: '2025-11-15',
  unmatchedCount: 2,
  thisMerchantCount: 0,
  autoCreatedCount: 0,
  autoCreatedMerchantCount: 0,
  autoCreatedMerchants: [],
  closedCount: 0,
  otherMerchantCount: 0,
  otherMerchants: [],
  examples: [{ id: 81, uuid: uuidFor(40, 81), bank_text: 'SAMPLE MART 0012 ANYTOWN', transaction_date: '2026-11-02', amount: '-8.25' }],
  ...overrides,
});
const suggestions = (...items: Record<string, unknown>[]) =>
  merchantRuleSuggestionsResponseSchema.parse({ since: '2025-11-15', scanned: 40, scanLimited: false, suggestions: items.map(suggestion) });
const FIND = 'POST /merchants/:uuid/test-rules';
const APPLY = 'POST /merchants/:uuid/apply-rules';
const TAKE = 'POST /merchants/:uuid/take-rule-matches';

const countAnswer = (overrides: Record<string, unknown> = {}) =>
  merchantRuleMatchesResponseSchema.parse({ ...suggestion({}), unmatchedIds: [81, 82], matchesToken: 'counted-1', ...overrides });

const routes = (count = countAnswer()) => ({
  // Before GET /merchants/:uuid, which would answer it otherwise.
  [COUNT]: count,
  'GET /merchants/:uuid': mart,
  'GET /merchants/:uuid/rules': [rule],
  [CREATE]: (req: ApiRequest) => ({ status: 201, body: merchantRule({ id: 5, matching_text: 'X', ...(req.body as object) }) }),
  [SUGGEST]: noSuggestions,
  [FIND]: { matchingTransactions: [match], totalRules: 1, skippedRules: [], message: 'Found 1 matching transactions' },
  [APPLY]: { updatedCount: 1, merchantName: 'Sample Mart', message: 'Applied merchant "Sample Mart" to 1 transactions' },
});

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/merchants/:uuid/rules" element={<MerchantRulesPage />} />
      </Routes>
    </Theme>,
    { route: `/settings/merchants/${mart.uuid}/rules` },
  );

describe('MerchantRulesPage', () => {
  it("shows the merchant's rules in a table, with a way back to the merchant", async () => {
    mockApi(routes());
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Rules for Sample Mart' })).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /Starts with/ });
    expect(within(row).getByText('SMPL')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Edit rule' })).toBeInTheDocument();
  });

  it('adds a rule in a dialog', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add rule' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add rule' });
    await user.type(within(dialog).getByLabelText('Matching text'), 'SAMPLE MART');
    await user.click(within(dialog).getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0].body).toEqual({ method: 'contains', matching_text: 'SAMPLE MART' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('tries a bank description against the rules without asking the server', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    const sample = await screen.findByRole('textbox', { name: 'Bank description' });
    await user.type(sample, 'smpl mart 0042 anytown');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    const result = await screen.findByRole('status');
    expect(result).toHaveTextContent('Starts with “SMPL”');
    expect(result).toHaveTextContent('MerchantSample Mart');

    await user.clear(sample);
    await user.type(sample, 'CORNER CAFE');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No rule here matches'));
    expect(api.calls(FIND)).toHaveLength(0);
  });

  it("finds the transactions the rules match and gives the chosen ones the merchant", async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Find transactions' }));
    const row = await screen.findByRole('row', { name: /SMPL MART 0042/ });
    expect(within(row).getAllByText('Starts with “SMPL”').length).toBeGreaterThan(0);
    expect(screen.getByText(/Found 1 matching transactions \(using 1 rules\)/)).toBeInTheDocument();

    await user.click(within(row).getByRole('checkbox', { name: 'Select SMPL MART 0042' }));
    await user.click(screen.getByRole('button', { name: 'Apply to 1 selected' }));
    await user.click(await screen.findByRole('button', { name: 'Apply rules' }));
    await waitFor(() => expect(api.calls(APPLY)).toHaveLength(1));
    expect(api.calls(APPLY)[0].body).toEqual({ transactionIds: [71] });
  });

  describe('suggested rules', () => {
    it('shows each suggestion with what it would match, the bank text as text', async () => {
      mockApi({
        ...routes(),
        [SUGGEST]: suggestions(
          { examples: [{ id: 81, uuid: uuidFor(40, 81), bank_text: '<img src=x onerror=alert(1)> SAMPLE MART', transaction_date: '2026-11-02', amount: '-8.25' }] },
          { matching_text: 'SMPL MKT', unmatchedCount: 1, otherMerchantCount: 4, otherMerchants: [{ uuid: uuidFor(21, 9), name: 'Corner Store', count: 3 }] },
        ),
      });
      const { container } = renderPage();
      const list = await screen.findByRole('list', { name: 'Suggested rules' });
      const [first, second] = within(list).getAllByRole('listitem').filter((item) => item.parentElement === list);
      expect(first).toHaveTextContent('Contains “SAMPLE MART”');
      expect(first).toHaveTextContent('Matches 2 imported transactions without a merchant in the last 12 months.');
      expect(within(first).getByText('<img src=x onerror=alert(1)> SAMPLE MART')).toBeInTheDocument();
      expect(container.querySelector('img[src="x"]')).toBeNull();
      expect(within(first).queryByRole('note')).not.toBeInTheDocument();
      // The one that would also match other merchants' transactions says so, naming them.
      const warning = within(second).getByRole('note');
      expect(warning).toHaveTextContent('Also matches 4 transactions of other merchants');
      expect(warning).toHaveTextContent('Corner Store (3), and 1 more');
    });

    it('adds a suggestion through the rule route, then gives the merchant only what has no merchant', async () => {
      const api = mockApi({ ...routes(), [SUGGEST]: suggestions({}) });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
      expect(api.calls(CREATE)[0].body).toEqual({ method: 'contains', matching_text: 'SAMPLE MART' });

      const offer = await screen.findByRole('alertdialog');
      expect(offer).toHaveTextContent('Give Sample Mart the 2 imported transactions without a merchant');
      await user.click(within(offer).getByRole('button', { name: 'Apply now' }));
      await waitFor(() => expect(api.calls(APPLY)).toHaveLength(1));
      // Counted again (to add it, and as the apply runs), for this merchant, then applied to only those still without one.
      expect(api.calls(COUNT)).toHaveLength(2);
      expect(Object.fromEntries(api.calls(COUNT)[1].query)).toEqual({ method: 'contains', text: 'SAMPLE MART', merchant_uuid: mart.uuid });
      expect(api.calls(APPLY)[0].body).toEqual({ transactionIds: [81, 82], onlyWithoutMerchant: true });
    });

    it('asks before adding one that also matches other merchants, and adds nothing when told not to', async () => {
      const overlap = { otherMerchantCount: 2, otherMerchants: [{ uuid: uuidFor(21, 9), name: 'Corner Store', count: 2 }] };
      const api = mockApi({ ...routes(countAnswer(overlap)), [SUGGEST]: suggestions(overlap) });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
      const ask = await screen.findByRole('alertdialog');
      expect(ask).toHaveTextContent('also matches 2 imported transactions assigned to other merchants');
      await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(api.calls(CREATE)).toHaveLength(0);
    });

    it('leaves the transactions alone when the rule is added but not applied', async () => {
      const api = mockApi({ ...routes(), [SUGGEST]: suggestions({}) });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
      await user.click(await screen.findByRole('button', { name: 'Not now' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(api.calls(CREATE)).toHaveLength(1);
      expect(api.calls(APPLY)).toHaveLength(0);
      // Only the count taken to add it.
      expect(api.calls(COUNT)).toHaveLength(1);
    });

    it('says so when the rule route refuses a suggestion, and offers nothing to apply', async () => {
      const api = mockApi({
        ...routes(),
        [SUGGEST]: suggestions({}),
        [CREATE]: { status: 409, body: { error: 'Rule exists', message: 'This merchant already has this rule', code: 'CONFLICT', requestId: 'r1' } },
      });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This merchant already has this rule'));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(api.calls(APPLY)).toHaveLength(0);
    });

    it('asks about other merchants’ transactions found since the suggestion was made', async () => {
      const api = mockApi({
        ...routes(countAnswer({ otherMerchantCount: 1, otherMerchants: [{ uuid: uuidFor(21, 9), name: 'Corner Store', count: 1 }] })),
        [SUGGEST]: suggestions({}),
      });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('also matches 1 imported transaction assigned to other merchants');
      expect(api.calls(CREATE)).toHaveLength(0);
    });

    describe('with matches under merchants the import created', () => {
      const autoCreated = {
        unmatchedCount: 1,
        autoCreatedCount: 5,
        autoCreatedMerchantCount: 3,
        autoCreatedMerchants: [
          { uuid: uuidFor(22, 1), name: 'SAMPLE MART 0042', count: 3, total: 3, closedCount: 0 },
          { uuid: uuidFor(22, 2), name: 'SAMPLE MART 0193', count: 1, total: 4, closedCount: 0 },
        ],
        closedCount: 1,
      };
      const taken = {
        merchantName: 'Sample Mart',
        movedCount: 5,
        fromUnassignedCount: 1,
        fromAutoCreatedCount: 4,
        skippedClosedCount: 1,
        mergedMerchants: [{ uuid: uuidFor(22, 1), name: 'SAMPLE MART 0042' }],
        message: 'Gave "Sample Mart" 5 transactions; merged away SAMPLE MART 0042',
      };

      it('counts them apart, naming the merchants, and warns only about other merchants', async () => {
        mockApi({ ...routes(), [SUGGEST]: suggestions(autoCreated) });
        renderPage();
        const list = await screen.findByRole('list', { name: 'Suggested rules' });
        expect(list).toHaveTextContent('Matches 1 imported transaction without a merchant in the last 12 months.');
        expect(list).toHaveTextContent(
          '5 matches are under merchants the import created: SAMPLE MART 0042 (3), SAMPLE MART 0193 (1), and 1 more merchant. They can move here; a merchant left with none is merged away.',
        );
        expect(within(list).queryByRole('note')).not.toBeInTheDocument();
      });

      it('asks before moving them, naming what moves and what is merged away, then takes them in one request as counted', async () => {
        const api = mockApi({ ...routes(countAnswer(autoCreated)), [SUGGEST]: suggestions(autoCreated), [TAKE]: taken });
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
        await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
        const offer = await screen.findByRole('alertdialog');
        expect(offer).toHaveTextContent('Move 5 transactions to Sample Mart?');
        expect(offer).toHaveTextContent(
          'Of the imported transactions the rule matches, 1 has no merchant and 5 are under 3 merchants the import created. 1 is in a closed budget period and keeps its merchant; the other 5 move to Sample Mart. Merged away into Sample Mart, as nothing is left under them: SAMPLE MART 0042. Kept, with the transactions that stay: SAMPLE MART 0193 (3 stay). 1 more merchant the import created is merged away too if nothing is left under it.',
        );
        await user.click(within(offer).getByRole('button', { name: 'Move and merge' }));
        await waitFor(() => expect(api.calls(TAKE)).toHaveLength(1));
        expect(api.calls(TAKE)[0].params.uuid).toBe(mart.uuid);
        expect(api.calls(TAKE)[0].body).toEqual({ method: 'contains', text: 'SAMPLE MART', matchesToken: 'counted-1' });
        // Counted once, to add it: the take is checked against that count, not a later one.
        expect(api.calls(COUNT)).toHaveLength(1);
        expect(api.calls(APPLY)).toHaveLength(0);
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(taken.message));
      });

      it('moves nothing when told not now', async () => {
        const api = mockApi({ ...routes(countAnswer(autoCreated)), [SUGGEST]: suggestions(autoCreated), [TAKE]: taken });
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
        await user.click(await screen.findByRole('button', { name: 'Not now' }));
        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        expect(api.calls(CREATE)).toHaveLength(1);
        expect(api.calls(TAKE)).toHaveLength(0);
      });

      it('counts again and asks again when the matches changed since they were counted, and gives up after three tries', async () => {
        const api = mockApi({
          ...routes(countAnswer(autoCreated)),
          [SUGGEST]: suggestions(autoCreated),
          [TAKE]: { status: 409, body: { error: 'The matches have changed', code: 'RULE_MATCHES_CHANGED', message: 'The transactions this rule matches changed after they were counted, so nothing was moved.', requestId: 'r2' } },
        });
        renderPage();
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'Add rule Contains “SAMPLE MART”' }));
        await user.click(await screen.findByRole('button', { name: 'Move and merge' }));
        for (let retry = 1; retry <= 2; retry += 1) {
          await waitFor(() => expect(api.calls(TAKE)).toHaveLength(retry));
          const again = await screen.findByRole('alertdialog');
          await waitFor(() => expect(again).toHaveTextContent('The matches changed after they were counted, so nothing moved yet.'));
          await user.click(within(again).getByRole('button', { name: 'Move and merge' }));
        }
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The transactions this rule matches changed after they were counted, so nothing was moved.'));
        expect(api.calls(TAKE)).toHaveLength(3);
        // Counted to add it, then again after each of the first two refusals, for this merchant.
        expect(api.calls(COUNT)).toHaveLength(3);
        expect(api.calls(COUNT)[2].query.get('merchant_uuid')).toBe(mart.uuid);
      });
    });

    it('opens a suggestion in the add-rule dialog to change it first', async () => {
      mockApi({ ...routes(), [SUGGEST]: suggestions({ method: 'starts_with', matching_text: 'SMPL' }) });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Edit Starts with “SMPL” first' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add rule' });
      expect(within(dialog).getByLabelText('Matching text')).toHaveValue('SMPL');
    });

    it('dismisses a suggestion for the session', async () => {
      mockApi({ ...routes(), [SUGGEST]: suggestions({}) });
      renderPage();
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Dismiss Contains “SAMPLE MART”' }));
      expect(await screen.findByText('No suggestions')).toBeInTheDocument();
      expect(window.sessionStorage.getItem(`merchantRuleSuggestions.dismissed.${mart.uuid}`)).toContain('SAMPLE MART');
      window.sessionStorage.clear();
    });
  });
});
