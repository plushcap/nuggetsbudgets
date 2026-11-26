import { taggingType, type TaggingType } from '@nuggets/shared';

/**
 * How a tag came to be on a transaction or a budget item, as their tag lists answer it
 * (GET /tags/transaction/:uuid, GET /tags/budget-items/:uuid/tags): by hand, or by a tag rule.
 * A tag from another list (the ledger's tags, a transaction row's) has none of these, and reads as
 * one put on by hand.
 */
export interface TagOrigin {
  name: string;
  tagging_type?: TaggingType | undefined;
  tag_rule_uuid?: string | null | undefined;
  tag_rule_name?: string | null | undefined;
}

/** What taking a tag off does: it stays off. Shown where tags are taken off. */
export const TAKEN_OFF_STAYS_OFF = 'A tag you take off stays off: no tag rule puts it back until you add it again.';

/**
 * Who put the tag on, when a rule did: "Added by the rule “Groceries”", with what a two-way rule's
 * tag does (it comes off when the rule stops matching). Null for a tag put on by hand.
 */
export function tagRuleOrigin(tag: TagOrigin): string | null {
  const rule = tag.tag_rule_name ? `the rule “${tag.tag_rule_name}”` : tag.tagging_type === taggingType.enum.auto ? 'a tag rule' : null;
  if (!rule) return null;
  return tag.tagging_type === taggingType.enum.auto
    ? `Added by ${rule}: it comes off when the rule stops matching.`
    : `Added by ${rule}: it stays until someone takes it off.`;
}
