import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../../test/apiServer';
import { tagRule, uuidFor } from '../../../test/fixtures';
import TagRulesCard from '../TagRulesCard';
import { categoryRulePaths, tagRulePaths } from '../tagRulePaths';

/** The Tag rules card of a budget item's and a merchant's pages: the rules that name the row, and a new one from it. */

const ITEM = uuidFor(3, 1);
let api: ReturnType<typeof mockApi>;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

const show = (route: ApiRoute) => {
  api = mockApi({ 'GET /tag-rules': route });
  return renderWithProviders(
    <Theme>
      <TagRulesCard filter={{ budget_item_uuid: ITEM }} what="budget item" addPath={tagRulePaths.addFor({ budget_item: ITEM })} />
    </Theme>,
    { route: '/budget-items/x/edit?returnTo=%2Fbudgets' },
  );
};

describe('TagRulesCard', () => {
  it('lists the rules naming the row, each linked to its editor and back', async () => {
    show({ rules: [tagRule(1, { name: 'Fuel', applies_to: 'budget_items' }), tagRule(2, { name: 'Old', is_active: false })] });
    const card = await screen.findByRole('region', { name: 'Tag rules' });
    const list = await within(card).findByRole('list', { name: 'Tag rules' });
    const back = `returnTo=${encodeURIComponent('/budget-items/x/edit?returnTo=%2Fbudgets')}`;
    expect(within(list).getByRole('link', { name: 'Fuel' })).toHaveAttribute('href', `${tagRulePaths.edit(tagRule(1).uuid)}?${back}`);
    expect(within(list).getByText('Budget items · Two-way')).toBeInTheDocument();
    expect(within(list).getAllByText('Groceries')).toHaveLength(2);
    expect(within(list).getByText('Off')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Add a rule for this item' })).toHaveAttribute(
      'href',
      `/settings/tag-rules/add?budget_item=${ITEM}&${back}`,
    );
    expect(api.calls('GET /tag-rules')[0]?.query.get('budget_item_uuid')).toBe(ITEM);
  });

  it('lists a category rule naming the row with its category, linked to the category rule editor', async () => {
    const giving = tagRule(3, { name: 'Gas stations', tag: null, category: { uuid: uuidFor(35, 2), name: 'Fuel', path: 'Expense › Car › Fuel' } });
    show({ rules: [giving] });
    const list = await screen.findByRole('list', { name: 'Tag rules' });
    expect(within(list).getByRole('link', { name: 'Gas stations' }).getAttribute('href')).toMatch(new RegExp(`^${categoryRulePaths.edit(giving.uuid)}\\?returnTo=`));
    expect(within(list).getByText('Expense › Car › Fuel')).toBeInTheDocument();
    expect(within(list).getByText('Category rule · Two-way')).toBeInTheDocument();
  });

  it('says when no rule names the row, and when the rules don’t load', async () => {
    show({ rules: [] });
    expect(await screen.findByText('No tag rule names this budget item.')).toBeInTheDocument();
  });

  it('says why when they don’t load', async () => {
    show(apiError(500, 'Internal error', 'INTERNAL_ERROR'));
    expect(await screen.findByText(/Internal error/)).toBeInTheDocument();
  });
});

describe('tagRulePaths', () => {
  it('builds the category rule pages’ addresses as the tag rule pages’ are', () => {
    expect(categoryRulePaths.list).toBe('/settings/category-rules');
    expect(categoryRulePaths.edit('r-1')).toBe('/settings/category-rules/r-1/edit');
    expect(categoryRulePaths.addFor({ merchant: 'm-1' })).toBe('/settings/category-rules/add?merchant=m-1');
  });

  it('builds the editor addresses, a start from a row included', () => {
    expect(tagRulePaths.addFor({})).toBe('/settings/tag-rules/add');
    expect(tagRulePaths.addFor({ merchant: 'm-1' })).toBe('/settings/tag-rules/add?merchant=m-1');
    expect(tagRulePaths.edit('r-1')).toBe('/settings/tag-rules/r-1/edit');
  });
});
