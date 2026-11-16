import React from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import { AlertTriangle } from 'lucide-react';
import type { BudgetRuleConflict, BudgetRuleConflictReason, BudgetRuleConflicts } from '@nuggets/shared';
import type { BudgetItemMatchingRule } from '../../services/api';
import { formatCalendarDate } from '../../utils/dateUtils';
import { ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import { SMALL_TEXT } from '../templateStyles';
import { describeRule } from './matchingRuleTest';

/**
 * The Budget matching page's conflicts: two rules for different budget items that match the
 * same transactions, so the one tried first files them and the other never does (what counts
 * is the server's, GET /api/budgets/item-matching-rules/conflicts). A summary over the table,
 * with a filter to the rules involved, and a warning on each of their rows.
 */

/** One side of a pair, as a rule's row sees it: the other rule, and the pair. */
export interface RuleConflictSide {
  other: BudgetItemMatchingRule | undefined;
  conflict: BudgetRuleConflict;
}

/** A rule's pairs: those it wins (it takes what the other matches too) and those it loses. */
export interface RuleConflictsOf {
  beats: RuleConflictSide[];
  losesTo: RuleConflictSide[];
}

/** Each rule's pairs, by its uuid; a rule in none isn't in the map. */
export function conflictsByRule(
  conflicts: readonly BudgetRuleConflict[],
  rules: readonly BudgetItemMatchingRule[],
): Map<string, RuleConflictsOf> {
  const byUuid = new Map(rules.map((rule) => [rule.uuid, rule]));
  const out = new Map<string, RuleConflictsOf>();
  const entry = (uuid: string): RuleConflictsOf => {
    let found = out.get(uuid);
    if (!found) {
      found = { beats: [], losesTo: [] };
      out.set(uuid, found);
    }
    return found;
  };
  for (const conflict of conflicts) {
    entry(conflict.winner_uuid).beats.push({ other: byUuid.get(conflict.loser_uuid), conflict });
    entry(conflict.loser_uuid).losesTo.push({ other: byUuid.get(conflict.winner_uuid), conflict });
  }
  return out;
}

/** Why the other rule is tried first, as the loser's row says it. */
const LOSES_BECAUSE: Readonly<Record<BudgetRuleConflictReason, string>> = {
  merchant_first: 'a merchant’s own rules are tried first',
  priority: 'that rule’s priority comes first',
  older: 'same priority, and that rule is older',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The other rule in a few words, with its budget item. */
function otherRule(side: RuleConflictSide): string {
  if (!side.other) return 'another rule';
  const item = side.other.budget_item_name ? ` (${side.other.budget_item_name})` : '';
  return `${describeRule(side.other)}${item}`;
}

/** Where the pair shows, after the other rule: " on 3 transactions", ", same condition". */
function evidence(conflict: BudgetRuleConflict): string {
  const same = conflict.same_condition ? ', same condition' : '';
  return conflict.transaction_count > 0 ? ` on ${plural(conflict.transaction_count, 'transaction', 'transactions')}${same}` : same;
}

/** The pair's newest transaction, for a row's title: "Mar 3, 2026 · CORNER CAFE · $12.00". */
function exampleOf(conflict: BudgetRuleConflict): string | null {
  const example = conflict.example;
  if (!example) return null;
  return [formatCalendarDate(example.transaction_date), example.description ?? '', ledgerMoney(example.amount)].filter(Boolean).join(' · ');
}

/** The most pairs a row lists before "and N more". */
const SHOWN_PER_SIDE = 2;

/** A rule's row: which rules take what it matches (it is shadowed), and which it shadows. */
export const RuleConflictNote: React.FC<{ entry: RuleConflictsOf }> = ({ entry }) => {
  const lines: Array<{ key: string; text: string; title: string | null }> = [];
  const add = (kind: string, sides: RuleConflictSide[], line: (side: RuleConflictSide) => string) => {
    for (const side of sides.slice(0, SHOWN_PER_SIDE)) {
      const example = exampleOf(side.conflict);
      lines.push({ key: `${kind}:${side.conflict.winner_uuid}:${side.conflict.loser_uuid}`, text: line(side), title: example ? `Newest: ${example}` : null });
    }
    if (sides.length > SHOWN_PER_SIDE) lines.push({ key: `${kind}:more`, text: `and ${sides.length - SHOWN_PER_SIDE} more`, title: null });
  };
  add('loses', entry.losesTo, (side) => `Loses to ${otherRule(side)}${evidence(side.conflict)}: ${LOSES_BECAUSE[side.conflict.reason]}.`);
  add('beats', entry.beats, (side) => `Takes what ${otherRule(side)} also matches${evidence(side.conflict)}.`);
  return (
    <Flex direction="column" gap="1" mt="1" data-rule-conflict="">
      {lines.map((line) => (
        <Flex key={line.key} align="start" gap="1">
          <AlertTriangle size={13} aria-hidden="true" className="mt-[2px] shrink-0 text-[var(--amber-11)]" />
          <Text color="amber" className={SMALL_TEXT} {...(line.title ? { title: line.title } : {})}>
            {line.text}
          </Text>
        </Flex>
      ))}
    </Flex>
  );
};

interface RuleConflictsNoticeProps {
  answer: BudgetRuleConflicts | undefined;
  failed: boolean;
  /** The rules in a pair (the filter's count). */
  involved: number;
  /** Whether the table shows only those. */
  onlyConflicts: boolean;
  onToggleOnly: () => void;
}

/**
 * Over the table: how many pairs, what was checked, and a button that shows only the rules
 * in one. Nothing while the check runs, nor when it found nothing it could say.
 */
export const RuleConflictsNotice: React.FC<RuleConflictsNoticeProps> = ({ answer, failed, involved, onlyConflicts, onToggleOnly }) => {
  if (failed) {
    return (
      <Notice tone="neutral" title="Overlaps couldn’t be checked">
        The rules are listed as saved; reload the page to check them for rules that match the same transactions.
      </Notice>
    );
  }
  if (!answer) return null;
  const pairs = answer.conflicts.length;
  const since = formatCalendarDate(answer.window.start_date);
  const tried = answer.truncated
    ? `the newest ${plural(answer.transactions, 'transaction', 'transactions')} since ${since}`
    : `${plural(answer.transactions, 'transaction', 'transactions')} since ${since}`;
  const unchecked =
    answer.unchecked > 0
      ? ` ${plural(answer.unchecked, 'transaction', 'transactions')} couldn’t be fully checked: a regex rule took too long on ${answer.unchecked === 1 ? 'it' : 'them'}.`
      : '';
  if (pairs === 0) {
    if (!unchecked) return null;
    return <Notice tone="neutral" title="No overlaps found">{`Tried on ${tried}.${unchecked}`}</Notice>;
  }
  return (
    <Notice
      tone="warn"
      title={`${plural(pairs, 'pair', 'pairs')} of rules for different budget items match the same transactions`}
      actions={
        <Button type="button" size="1" variant="soft" color="gray" onClick={onToggleOnly} aria-pressed={onlyConflicts}>
          {onlyConflicts ? 'Show all rules' : `Show only these ${plural(involved, 'rule', 'rules')}`}
        </Button>
      }
    >
      {`The rule tried first files the transaction, so the other never gets it. Tried as an import tries them, on ${tried}; rules with the same condition count even without one. Rules for the same budget item, paused rules and rules of archived items don’t count.${unchecked}${answer.conflicts_limited ? ` Only the first ${pairs} pairs are listed.` : ''}`}
    </Notice>
  );
};
