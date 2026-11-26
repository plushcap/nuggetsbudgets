/** The tag rule pages' addresses (Settings → Tag rules). */
export const tagRulePaths = {
  list: '/settings/tag-rules',
  add: '/settings/tag-rules/add',
  edit: (uuid: string) => `/settings/tag-rules/${encodeURIComponent(uuid)}/edit`,
  /**
   * A new rule that starts from one row: `?budget_item=<uuid>` (a budget items rule naming it) or
   * `?merchant=<uuid>` (a transactions rule naming it), so another page can offer "Add a rule".
   */
  addFor: (start: { budget_item?: string; merchant?: string }): string => {
    const params = new URLSearchParams();
    if (start.budget_item) params.set('budget_item', start.budget_item);
    if (start.merchant) params.set('merchant', start.merchant);
    const query = params.toString();
    return query ? `${tagRulePaths.add}?${query}` : tagRulePaths.add;
  },
};
