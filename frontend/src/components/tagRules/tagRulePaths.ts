/**
 * What a rule gives: a tag (Settings → Tag rules), or a category (Settings → Category rules,
 * the tag rules that give a transaction its category).
 */
export type RuleKind = 'tag' | 'category';

/** A rules page's addresses. */
export interface RulePaths {
  list: string;
  add: string;
  edit: (uuid: string) => string;
  /**
   * A new rule that starts from one row: `?budget_item=<uuid>` (a rule naming it) or
   * `?merchant=<uuid>` (a transactions rule naming it), so another page can offer "Add a rule".
   */
  addFor: (start: { budget_item?: string; merchant?: string }) => string;
}

const rulePathsAt = (list: string): RulePaths => {
  const add = `${list}/add`;
  return {
    list,
    add,
    edit: (uuid) => `${list}/${encodeURIComponent(uuid)}/edit`,
    addFor: (start) => {
      const params = new URLSearchParams();
      if (start.budget_item) params.set('budget_item', start.budget_item);
      if (start.merchant) params.set('merchant', start.merchant);
      const query = params.toString();
      return query ? `${add}?${query}` : add;
    },
  };
};

/** The tag rule pages' addresses (Settings → Tag rules). */
export const tagRulePaths: RulePaths = rulePathsAt('/settings/tag-rules');

/** The category rule pages' addresses (Settings → Category rules). */
export const categoryRulePaths: RulePaths = rulePathsAt('/settings/category-rules');

/** The pages of the rules of a kind. */
export const rulePathsOf = (kind: RuleKind): RulePaths => (kind === 'category' ? categoryRulePaths : tagRulePaths);

/** What a rule gives, from its answer: a category rule names its category, a tag rule its tag. */
export const ruleKindOf = (rule: { category: unknown }): RuleKind => (rule.category ? 'category' : 'tag');
