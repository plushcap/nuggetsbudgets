import React from 'react';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { Badge, Button, Flex, Link, Text } from '@radix-ui/themes';
import { Plus } from 'lucide-react';
import SectionCard from '../SectionCard';
import { useTagRulesQuery } from '../../hooks/queries';
import type { TagRuleFilter } from '../../services/api/tagRules';
import { apiErrorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import RuleTagBadge from './RuleTagBadge';
import { APPLIES_TO_LABELS, MODE_LABELS } from './ruleText';
import { ruleKindOf, rulePathsOf } from './tagRulePaths';

interface TagRulesCardProps {
  /** The row whose rules to list: `{ budget_item_uuid }` or `{ merchant_uuid }`. */
  filter: TagRuleFilter;
  /** What the row is, in a sentence: "budget item", "merchant". */
  what: string;
  /** The editor's address for a new rule that starts from the row (tagRulePaths.addFor). */
  addPath: string;
}

/**
 * The tag rules that name a budget item or a merchant, on its pages, and the category rules that
 * do: each with its tag (or category), what it tags and how, linked to its editor, and a link to
 * a new tag rule that starts from the row. The tags (and categories) such a row's transactions
 * get automatically are these rules'.
 */
const TagRulesCard: React.FC<TagRulesCardProps> = ({ filter, what, addPath }) => {
  const location = useLocation();
  // The editor comes back here once the rule is saved, or on Cancel.
  const returnTo = (path: string) => `${path}${path.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(location.pathname + location.search)}`;
  const { data: rules = EMPTY_LIST, isLoading, isError, error } = useTagRulesQuery(filter, { meta: { suppressErrorToast: true } });
  return (
    <SectionCard
      label="Tag rules"
      description={`The rules that name this ${what}, and the tags or categories they give.`}
      padded
      footer={
        <Button asChild size="2" variant="soft">
          <RouterLink to={returnTo(addPath)}>
            <Plus aria-hidden size={14} />
            Add a rule for this {what === 'budget item' ? 'item' : what}
          </RouterLink>
        </Button>
      }
    >
      {isLoading ? (
        <Text as="p" size="2" color="gray">
          Loading tag rules…
        </Text>
      ) : isError ? (
        <Text as="p" size="2" color="red">
          {apiErrorMessage(error, 'Could not load the tag rules')}
        </Text>
      ) : rules.length === 0 ? (
        <Text as="p" size="2" color="gray">
          No tag rule names this {what}.
        </Text>
      ) : (
        <Flex direction="column" gap="3" asChild>
          <ul aria-label="Tag rules">
            {rules.map((rule) => (
              <Flex key={rule.uuid} direction="column" gap="1" asChild>
                <li>
                  <Flex align="center" gap="2" wrap="wrap">
                    <Link asChild size="2" weight="medium">
                      <RouterLink to={returnTo(rulePathsOf(ruleKindOf(rule)).edit(rule.uuid))}>{rule.name}</RouterLink>
                    </Link>
                    {!rule.is_active && (
                      <Badge size="1" color={rule.problem ? 'red' : 'gray'}>
                        {rule.problem ? 'Needs attention' : 'Off'}
                      </Badge>
                    )}
                  </Flex>
                  <Flex align="center" gap="2" wrap="wrap">
                    <RuleTagBadge rule={rule} size="1" />
                    <Text size="1" color="gray">
                      {rule.category ? 'Category rule' : APPLIES_TO_LABELS[rule.applies_to]} · {MODE_LABELS[rule.mode]}
                    </Text>
                  </Flex>
                </li>
              </Flex>
            ))}
          </ul>
        </Flex>
      )}
    </SectionCard>
  );
};

export default TagRulesCard;
