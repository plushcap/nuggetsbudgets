import { DomainError } from '../domainErrors.js';

/** A refusal from the tag rule service. */
export class TagRuleError extends DomainError {}

export const tagRuleNotFound = (): TagRuleError => new TagRuleError(404, 'TAG_RULE_NOT_FOUND', 'No tag rule found with that uuid');

/** A uuid in the rule (its tag, or a row a condition names) names nothing in this ledger. */
export const tagRuleInvalidReference = (field: string): TagRuleError =>
  new TagRuleError(400, 'INVALID_REFERENCE', `${field} names something that isn't in this tenant`, { field });

/** The conditions break a rule tagRuleConditionsProblem states. */
export const tagRuleInvalidConditions = (message: string): TagRuleError =>
  new TagRuleError(400, 'INVALID_TAG_RULE', message);

export const tooManyTagRules = (max: number): TagRuleError =>
  new TagRuleError(409, 'TOO_MANY_TAG_RULES', `A tenant has at most ${max} tag rules`);

/** More rules with a regex than a tenant runs (MAX_REGEX_RULES_PER_TENANT). */
export const tooManyRegexTagRules = (max: number): TagRuleError =>
  new TagRuleError(409, 'TOO_MANY_REGEX_TAG_RULES', `A tenant may have at most ${max} tag rules with a pattern turned on: turn one off, or use another kind of text condition`);

/** The rule's tag is a report root itself, whose one tag a thing has is a tag under it. */
export const tagRuleRootTag = (): TagRuleError =>
  new TagRuleError(400, 'TAG_RULE_ROOT_TAG', 'Choose a tag under the report, not the report itself: the report counts what has one of the tags under it');

/** A new order must name every rule of the ledger, once. */
export const tagRuleOrderMismatch = (): TagRuleError =>
  new TagRuleError(400, 'TAG_RULE_ORDER_MISMATCH', 'The new order must list every tag rule of the tenant (or every one of the kind it names) exactly once; reload the rules and try again');

/** Only a category rule puts its matches in a category: a tag rule has none. */
export const tagRuleNotCategoryRule = (): TagRuleError =>
  new TagRuleError(400, 'TAG_RULE_NOT_CATEGORY_RULE', 'Only a category rule can put its matches in its category: this rule gives a tag');

/**
 * The rule names something that was deleted (it was turned off): what its conditions match
 * isn't what they meant ("is not" a deleted merchant matches everything).
 */
export const tagRuleHasProblem = (): TagRuleError =>
  new TagRuleError(409, 'TAG_RULE_HAS_PROBLEM', 'This rule names something that was deleted: remove it from the conditions (or choose another) and save the rule first');
