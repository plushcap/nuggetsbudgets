import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { tag } from '../../test/fixtures';
import MerchantManagementPage from '../MerchantManagementPage';

const createMerchant = vi.fn().mockResolvedValue({ id: 1, uuid: 'm-new' });
const updateMerchant = vi.fn().mockResolvedValue({});
const createRule = vi.fn().mockResolvedValue({});

const merchant = {
  id: 7,
  uuid: 'm-1',
  name: 'Acme',
  merchant_website: 'https://acme.test',
  merchant_accountid: 'A-1',
  notes: 'reliable',
  instructions: '',
  merchant_image: null,
  transaction_auto_tag_id: null,
};
const emptyArr: never[] = [];
const merchantsPage = vi.hoisted(() => vi.fn());
/** The paged list as the server answers it: this page's merchants, and how many pages there are. */
const listed = vi.hoisted(() => ({ merchants: [] as unknown[], totalPages: 1, previous: false }));
/** The ledger's whole list (GET /merchants), which only the dialogs read, and each request for it. */
const wholeList = vi.hoisted(() => ({ merchants: [] as unknown[], asked: [] as boolean[] }));
/** The tags list as it has loaded: none until a test sets them (still loading, or failed). */
const tagList = vi.hoisted(() => ({ tags: [] as unknown[] }));

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  return {
    ...actual,
    usePaginatedMerchantsQuery: (params: unknown, options?: { enabled?: boolean }) => {
      if (options?.enabled !== false) merchantsPage(params);
      return {
        data: { merchants: listed.merchants.length ? listed.merchants : emptyArr, pagination: { total: listed.merchants.length, totalPages: listed.totalPages } },
        isLoading: false,
        // The page before, kept on screen while the one asked for loads.
        isPlaceholderData: listed.previous,
      };
    },
    useMerchantsQuery: (_opts?: unknown, options?: { enabled?: boolean }) => {
      const enabled = options?.enabled !== false;
      wholeList.asked.push(enabled);
      return { data: enabled && wholeList.merchants.length ? wholeList.merchants : undefined, isLoading: false, isError: false };
    },
    useMerchantQuery: () => ({ data: merchant, isLoading: false, isError: false }),
    useMerchantRulesQuery: () => ({ data: emptyArr, isLoading: false }),
    useTagsQuery: () => ({ data: tagList.tags.length ? tagList.tags : emptyArr }),
    useCreateMerchantMutation: () => ({ mutateAsync: createMerchant, isPending: false }),
    useUpdateMerchantMutation: () => ({ mutateAsync: updateMerchant, isPending: false }),
    useDeleteMerchantMutation: noop,
    useCreateMerchantRuleMutation: () => ({ mutateAsync: createRule, isPending: false }),
    useUpdateMerchantRuleMutation: noop,
    useDeleteMerchantRuleMutation: noop,
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const renderAt = (route: string) =>
  renderWithProviders(<Theme><MerchantManagementPage /></Theme>, { route });

describe('MerchantManagementPage list', () => {
  beforeEach(() => {
    merchantsPage.mockClear();
    navigate.mockClear();
  });
  afterEach(() => {
    listed.totalPages = 1;
    listed.previous = false;
  });
  const lastPage = () =>
    merchantsPage.mock.calls[merchantsPage.mock.calls.length - 1]?.[0] as { page: number; search: string };

  it("opens on the URL's page, and goes back to page 1 when a search settles", async () => {
    listed.totalPages = 5;
    renderAt('/settings/merchants?page=3');
    expect(lastPage()).toMatchObject({ page: 3, search: '' });
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search merchants' }), 'ac');
    await waitFor(() => expect(lastPage()).toMatchObject({ page: 1, search: 'ac' }));
  });

  // A link to a page the list no longer has (or the last card of the last page deleted) showed
  // "no merchants" under a pager-less list.
  it('goes to the last page when the URL names one past it', async () => {
    listed.totalPages = 2;
    renderAt('/settings/merchants?page=7');
    await waitFor(() => expect(lastPage()).toMatchObject({ page: 2 }));
  });

  // While the page asked for loads, the page before is still shown, with the page count of the
  // view it came from (a search with one page, say): that count says nothing about this one.
  it("keeps the URL's page while the page before is still shown, whatever its count of pages", async () => {
    listed.totalPages = 1;
    listed.previous = true;
    renderAt('/settings/merchants?page=3');
    await screen.findByRole('searchbox', { name: 'Search merchants' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(merchantsPage.mock.calls.map(([params]) => (params as { page: number }).page)).not.toContain(1);
    expect(lastPage()).toMatchObject({ page: 3 });
  });

  it('says there are none yet, and offers to add one', async () => {
    renderAt('/settings/merchants');
    expect(screen.getByRole('heading', { name: 'No merchants yet' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add merchant' }));
    expect(navigate).toHaveBeenCalledWith('/settings/merchants/add');
    // The header's own way there is a link.
    expect(screen.getByRole('link', { name: 'Add merchant' })).toHaveAttribute('href', '/settings/merchants/add');
  });
});

describe('MerchantManagementPage list: order and cleanup views', () => {
  const acme = { ...merchant, transaction_count: 4, rule_count: 1, created_at: '2026-01-05T00:00:00.000Z' };
  const bolt = { ...merchant, id: 8, uuid: 'm-2', name: 'Bolt', merchant_website: null, merchant_image: '/api/images/i-1', transaction_count: 9, rule_count: 0, created_at: '2026-03-05T00:00:00.000Z' };
  const cove = { ...merchant, id: 9, uuid: 'm-3', name: 'Cove', merchant_website: null, notes: 'a.k.a. acme.test outlet', transaction_count: 0, rule_count: 0, created_at: '2026-02-05T00:00:00.000Z' };
  beforeEach(() => {
    merchantsPage.mockClear();
    listed.merchants = [acme, bolt, cove];
    wholeList.merchants = [acme, bolt, cove];
    wholeList.asked = [];
    // Enough pages for the ones the URLs below name (a page past the last goes to the last).
    listed.totalPages = 5;
  });
  afterEach(() => {
    listed.merchants = [];
    wholeList.merchants = [];
    listed.totalPages = 1;
  });
  const names = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
  /** What the page last asked the server's paged list for. */
  const asked = () => merchantsPage.mock.calls[merchantsPage.mock.calls.length - 1]?.[0] as Record<string, unknown>;
  /** The whole list is the dialogs' alone: the list page never loads it to filter or order. */
  const wholeListLeftAlone = () => wholeList.asked.every((enabled) => !enabled);

  it('shows each merchant with its counts, in the order the server sent, and a badge while it has no rule', () => {
    listed.merchants = [bolt, cove, acme];
    renderAt('/settings/merchants');
    expect(names()).toEqual(['Bolt', 'Cove', 'Acme']);
    expect(screen.getByText('4 transactions · 1 rule')).toBeInTheDocument();
    expect(screen.getByText('9 transactions · 0 rules')).toBeInTheDocument();
    expect(screen.getAllByText('No rules', { selector: '.rt-Badge' })).toHaveLength(2);
    // Every merchant by name: the defaults aren't sent.
    expect(asked()).toEqual({ page: 1, limit: 48, search: '' });
    expect(wholeListLeftAlone()).toBe(true);
  });

  it("asks the server for a cleanup view, which is the URL's `show`", async () => {
    renderAt('/settings/merchants?show=no-logo&page=2');
    expect(asked()).toEqual({ page: 2, limit: 48, search: '', show: 'no-logo' });
    expect(screen.getByRole('button', { name: 'No logo' })).toHaveAttribute('aria-pressed', 'true');
    // The page shows what the server answered: nothing is filtered here.
    expect(names()).toEqual(['Acme', 'Bolt', 'Cove']);

    await userEvent.click(screen.getByRole('button', { name: 'No transactions' }));
    expect(asked()).toEqual({ page: 1, limit: 48, search: '', show: 'no-transactions' });
    await userEvent.click(screen.getByRole('button', { name: 'No rules' }));
    expect(asked()).toEqual({ page: 1, limit: 48, search: '', show: 'no-rules' });
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(asked()).toEqual({ page: 1, limit: 48, search: '' });
    expect(wholeListLeftAlone()).toBe(true);
  });

  it.each(['used', 'newest'])('asks the server for the order %s, with the view and the page', (sort) => {
    renderAt(`/settings/merchants?sort=${sort}&show=no-rules&page=3`);
    expect(asked()).toEqual({ page: 3, limit: 48, search: '', sort, show: 'no-rules' });
    expect(wholeListLeftAlone()).toBe(true);
  });

  it("opens on the URL's search, and asks for a new one with the order kept", async () => {
    renderAt('/settings/merchants?q=acme&sort=used&page=2');
    const box = screen.getByRole('searchbox', { name: 'Search merchants' });
    expect(box).toHaveValue('acme');
    expect(asked()).toEqual({ page: 2, limit: 48, search: 'acme', sort: 'used' });
    await userEvent.type(box, '.TEST');
    await waitFor(() => expect(asked()).toEqual({ page: 1, limit: 48, search: 'acme.TEST', sort: 'used' }));
    expect(wholeListLeftAlone()).toBe(true);
  });

  it('offers the way back when a search and a view find nothing', async () => {
    listed.merchants = [];
    renderAt('/settings/merchants?q=shop&sort=used&show=no-logo');
    expect(screen.getByRole('heading', { name: 'No merchants here' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all merchants' }));
    expect(asked()).toEqual({ page: 1, limit: 48, search: '' });
    expect(screen.getByRole('searchbox', { name: 'Search merchants' })).toHaveValue('');
  });

  it('pages with the server\'s count of pages', () => {
    renderAt('/settings/merchants?page=2');
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 5' })).toBeInTheDocument();
  });
});

describe('MerchantManagementPage list by keyboard', () => {
  beforeEach(() => {
    listed.merchants = [merchant];
    navigate.mockClear();
  });
  afterEach(() => {
    listed.merchants = [];
  });

  it('opens a merchant from the link in its card, and its menu names what else the list does to it', async () => {
    renderAt('/settings/merchants?page=1&sort=name');
    const link = await screen.findByRole('link', { name: 'Acme' });
    expect(link).toHaveAttribute('href', '/settings/merchants/m-1/view');

    await userEvent.click(screen.getByRole('button', { name: 'More for Acme' }));
    for (const name of ['Edit', 'Matching rules', 'Merge into another…', 'Delete…']) {
      expect(screen.getByRole('menuitem', { name })).toBeInTheDocument();
    }
    // Edit is told which view of the list it was opened from, so it comes back to it.
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(navigate).toHaveBeenCalledWith('/settings/merchants/m-1/edit', { state: { returnTo: '/settings/merchants?page=1&sort=name' } });

    await userEvent.click(screen.getByRole('button', { name: 'More for Acme' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Matching rules' }));
    expect(navigate).toHaveBeenCalledWith('/settings/merchants/m-1/rules');
  });

  it("deletes and merges from a card's menu, choosing among the ledger's merchants", async () => {
    wholeList.merchants = [
      { ...merchant, transaction_count: 4, rule_count: 1 },
      { ...merchant, id: 8, uuid: 'm-2', name: 'Acme Inc', transaction_count: 9, rule_count: 2 },
    ];
    listed.merchants = [wholeList.merchants[0]];
    renderAt('/settings/merchants');
    await userEvent.click(await screen.findByRole('button', { name: 'More for Acme' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const deleting = await screen.findByRole('dialog', { name: 'Delete merchant' });
    expect(deleting).toHaveTextContent('Acme has 4 transactions');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await userEvent.click(screen.getByRole('button', { name: 'More for Acme' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Merge into another…' }));
    expect(await screen.findByRole('dialog', { name: 'Merge merchants' })).toBeInTheDocument();
    // The card's merchant is the one merged away; the other isn't chosen yet.
    expect(screen.getByRole('button', { name: /^Merge Selected merchant: Acme$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge merchants' })).toBeDisabled();
    wholeList.merchants = [];
  });

  it('keeps the ledger-wide tools under Admin: merge, remove unused, export', async () => {
    renderAt('/settings/merchants');
    await userEvent.click(screen.getByRole('button', { name: 'Admin' }));
    expect(screen.getByRole('menuitem', { name: 'Remove unused merchants…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Export merchants (CSV)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Merge two merchants…' }));
    // Opened from Admin, the dialog asks for both merchants.
    expect(await screen.findByRole('dialog', { name: 'Merge merchants' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Merge Choose the duplicate$/ })).toBeInTheDocument();
  });
});

describe('MerchantManagementPage forms (react-hook-form)', () => {
  beforeEach(() => { createMerchant.mockClear(); updateMerchant.mockClear(); createRule.mockClear(); navigate.mockClear(); });

  it('creates a merchant from the add form', async () => {
    renderAt('/add');
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'New Co');
    await userEvent.click(screen.getByRole('button', { name: 'Add merchant' }));
    await waitFor(() => expect(createMerchant).toHaveBeenCalledTimes(1));
    expect(createMerchant.mock.calls[0][0].name).toBe('New Co');
    expect(navigate).toHaveBeenCalledWith('/settings/merchants');
  });

  it('picks the image through a button the keyboard reaches, and removes it', async () => {
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click');
    const { container } = renderAt('/add');
    screen.getByRole('button', { name: 'Choose image' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened.mock.contexts[0]).toMatchObject({ type: 'file' });
    opened.mockRestore();

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File(['x'], 'logo.png', { type: 'image/png' }));
    expect(await screen.findByAltText('Merchant preview')).toBeInTheDocument();
    // With a picture chosen, the same button changes it.
    expect(screen.getByRole('button', { name: 'Change image' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    expect(screen.getByRole('button', { name: 'Choose image' })).toBeInTheDocument();
  });

  it('blocks the add form when the name is empty', async () => {
    renderAt('/add');
    await userEvent.click(screen.getByRole('button', { name: 'Add merchant' }));
    expect(await screen.findByText(/name is required/i)).toBeInTheDocument();
    expect(createMerchant).not.toHaveBeenCalled();
  });

  it('seeds the edit form from the loaded merchant and saves edits', async () => {
    renderAt('/m-1/edit');
    const nameInput = await screen.findByDisplayValue('Acme');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Acme Inc');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateMerchant).toHaveBeenCalledTimes(1));
    const arg = updateMerchant.mock.calls[0][0];
    expect(arg.uuid).toBe('m-1');
    expect(arg.data.name).toBe('Acme Inc');
    expect(navigate).toHaveBeenCalledWith('/settings/merchants');
  });

  // The list opens the edit page with the view it was showing (its page, order and cleanup
  // view), so cleanup work comes back to it; opened any other way, the page is under the merchant.
  it('goes back to the list view it was opened from, else to the merchant', async () => {
    const view = '/settings/merchants?show=no-logo&page=2';
    const { unmount } = renderAt({ pathname: '/m-1/edit', state: { returnTo: view } } as never);
    await screen.findByDisplayValue('Acme');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenLastCalledWith(view);
    await userEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(navigate).toHaveBeenLastCalledWith(view);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateMerchant).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenLastCalledWith(view);
    unmount();

    // A path that isn't one of the merchant pages isn't followed.
    renderAt({ pathname: '/m-1/edit', state: { returnTo: '/elsewhere' } } as never);
    await screen.findByDisplayValue('Acme');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenLastCalledWith('/settings/merchants/m-1/view');
  });

  it('sends the account id and notes kept under "More", which opens for a merchant that has them', async () => {
    renderAt('/m-1/edit');
    await screen.findByDisplayValue('Acme');
    expect(screen.getByRole('button', { name: 'More (optional)' })).toHaveAttribute('aria-expanded', 'true');
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    expect(notes).toHaveValue('reliable');
    expect(screen.getByRole('textbox', { name: 'Account ID' })).toHaveValue('A-1');
    await userEvent.type(notes, ' and quick');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateMerchant).toHaveBeenCalledTimes(1));
    expect(updateMerchant.mock.calls[0][0].data).toMatchObject({ notes: 'reliable and quick', merchant_accountid: 'A-1' });
  });

  it('folds "More" away on the add form, with its fields still in the form', async () => {
    renderAt('/add');
    const more = screen.getByRole('button', { name: 'More (optional)' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    await userEvent.type(screen.getByRole('textbox', { name: 'Account ID' }), 'M-77');
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'New Co');
    await userEvent.click(screen.getByRole('button', { name: 'Add merchant' }));
    await waitFor(() => expect(createMerchant).toHaveBeenCalledTimes(1));
    expect(createMerchant.mock.calls[0][0]).toMatchObject({ name: 'New Co', merchant_accountid: 'M-77' });
  });

  // The auto-tag is the form's own state, the merchant's id until the picker
  // changes it. Found in the tags list, it was none while the list loaded (or failed), and
  // saving cleared it.
  describe("the merchant's auto-tag", () => {
    const tags = [tag({ id: 5, name: 'Utilities' }), tag({ id: 6, name: 'Household' })];
    afterEach(() => {
      merchant.transaction_auto_tag_id = null;
      tagList.tags = [];
    });

    it('is kept by a save made before the tags have loaded', async () => {
      merchant.transaction_auto_tag_id = 5 as never;
      renderAt('/m-1/edit');
      await userEvent.type(await screen.findByDisplayValue('Acme'), ' Inc');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(updateMerchant).toHaveBeenCalledTimes(1));
      expect(updateMerchant.mock.calls[0][0].data.transaction_auto_tag_id).toBe(5);
    });

    it('is shown once the tags have loaded, and saves the one picked', async () => {
      merchant.transaction_auto_tag_id = 5 as never;
      tagList.tags = tags;
      renderAt('/m-1/edit');
      // Shown by its name once the tags have loaded; its trigger names it as the selected tag.
      await userEvent.click(await screen.findByRole('button', { name: /Selected tag: Utilities/ }));
      await userEvent.click(await screen.findByRole('option', { name: /Household/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(updateMerchant).toHaveBeenCalledTimes(1));
      expect(updateMerchant.mock.calls[0][0].data.transaction_auto_tag_id).toBe(6);
    });
  });

  it('creates a matching rule from the rules form', async () => {
    renderAt('/m-1/rules');
    // Open the add-rule form via the header action.
    await userEvent.click(screen.getAllByRole('button', { name: /add rule/i })[0]);
    await userEvent.type(await screen.findByPlaceholderText(/enter text to match/i), 'SMPLMART');
    // The form's submit button is the one with type="submit" (header actions are type="button").
    const submitBtn = screen.getAllByRole('button', { name: /add rule/i })
      .find((b) => b.getAttribute('type') === 'submit');
    await userEvent.click(submitBtn!);
    await waitFor(() => expect(createRule).toHaveBeenCalledTimes(1));
    const arg = createRule.mock.calls[0][0];
    expect(arg.merchantUuid).toBe('m-1');
    expect(arg.ruleData.matching_text).toBe('SMPLMART');
  });
});
