import React from 'react';
import { Box, Flex, Heading, Text } from '@radix-ui/themes';
import type { BudgetItemDeletionReport } from '../../../services/api';
import SectionCard from '../../SectionCard';
import KeyValueList, { KeyValueRow, type KeyValueItem } from '../../KeyValueList';
import Notice from '../../Notice';
import { ledgerMoney } from '../../LedgerMoneyFormat';
import { formatCalendarDate } from '../../../utils/dateUtils';
import { BeforeAfter, joinNames, plural, type DeletionItem } from './deletionParts';

const SHORT_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** What goes with one item, a line for each kind of thing it has (and its lines, always). */
export function warningRows(item: DeletionItem): KeyValueItem[] {
  const w = item.warnings;
  const rows: (KeyValueItem | false)[] = [
    {
      key: 'lines',
      label: 'Its lines on the Budget page',
      value: plural(w.lines.count, 'month', 'months'),
      ...(w.lines.in_closed_months > 0 ? { note: `${w.lines.in_closed_months} of them in closed months, empty by then: removed last, and no closed month’s figures change.` } : {}),
    },
    w.plans_in_open_months > 0 && {
      key: 'plans',
      label: 'Its planned amounts and starting balance',
      value: plural(w.plans_in_open_months, 'budget change', 'budget changes'),
      note: 'In open months: how each month’s plan changes is below.',
    },
    w.matching_rules > 0 && {
      key: 'rules',
      label: 'Its matching rules',
      value: String(w.matching_rules),
      note: 'Deleted. A future import they would have matched goes to Tasks for review.',
    },
    w.rule_links > 0 && {
      key: 'rule-links',
      label: 'Transactions its rules filed',
      value: String(w.rule_links),
      note: `${plural(w.rule_links, 'transaction loses', 'transactions lose')} the link to the rule that filed ${w.rule_links === 1 ? 'it' : 'them'}; ${w.rule_links === 1 ? 'it stays' : 'they stay'} where ${w.rule_links === 1 ? 'it is' : 'they are'}.`,
    },
    w.bills.occurrences > 0 && {
      key: 'bills',
      label: 'Its bill reminders',
      value: plural(w.bills.occurrences, 'due date', 'due dates'),
      note: w.bills.upcoming_due_dates.length > 0
        ? `Coming: ${w.bills.upcoming_due_dates.map((day) => formatCalendarDate(day, 'en-US', SHORT_DATE)).join(', ')}.`
        : 'None coming in the next twelve months.',
    },
    w.retirement_spending.rows > 0 && {
      key: 'retirement',
      label: 'Its rows on the retirement plans’ Spending tab',
      value: String(w.retirement_spending.rows),
      note: `In ${joinNames(w.retirement_spending.plans.map((plan) => plan.name))}.`,
    },
    w.tag_rules.length > 0 && {
      key: 'tag-rules',
      label: 'Tag rules that name it',
      value: String(w.tag_rules.length),
      note: `${joinNames(w.tag_rules.map((rule) => rule.name))}: turned off when it is deleted, and their tags come off. Edit a rule to name another item first to keep it on.`,
    },
    w.tags > 0 && { key: 'tags', label: 'Tags on it', value: String(w.tags) },
    w.notes > 0 && { key: 'notes', label: 'Notes on it and its lines', value: String(w.notes) },
    w.alerts > 0 && { key: 'alerts', label: 'Its over-budget alert history', value: String(w.alerts) },
    w.merchant_suggestions > 0 && { key: 'suggestions', label: 'Merchant suggestions it was picked for', value: String(w.merchant_suggestions) },
    w.notifications > 0 && { key: 'notifications', label: 'Notifications about it', value: String(w.notifications), note: 'Deleted: they name it.' },
    w.archive_rows > 0 && { key: 'archive', label: 'Rows of the goals archive that name it', value: String(w.archive_rows), note: 'Deleted.' },
    w.applied_refs > 0 && {
      key: 'applied',
      label: 'Notes elsewhere whose recorded change names it',
      value: String(w.applied_refs),
      note: 'The record of the change is cleared; the notes stay.',
    },
  ];
  return rows.filter((row): row is KeyValueItem => row !== false);
}

/**
 * The page's third list, "What goes with it": for each item, everything deleted with it; for
 * each open month the items have budget in, how its plan and "Left" change; and what a delete
 * can't reach.
 */
const DeletionWarnings: React.FC<{ report: BudgetItemDeletionReport }> = ({ report }) => {
  const nameOf = (uuid: string) => report.items.find((item) => item.uuid === uuid)?.name ?? 'This item';
  const several = report.items.length > 1;
  return (
    <SectionCard label="What goes with it" description="Deleted with the budget items, for good. Account balances and closed months’ figures don’t change.">
      {report.items.map((item) => (
        <Box key={item.uuid} px="20px" py="14px" className="border-b border-[var(--hairline-soft)]">
          {several && <Heading as="h3" size="3" mb="2">{item.name}</Heading>}
          <KeyValueList items={warningRows(item)} />
        </Box>
      ))}
      {report.moves_between_deleted > 0 && (
        <Box px="20px" py="14px" className="border-b border-[var(--hairline-soft)]">
          <KeyValueList
            items={[{
              key: 'moves-between',
              label: 'Budget moves between the items deleted',
              value: String(report.moves_between_deleted),
              note: 'Both items are deleted, so both sides of each move go.',
            }]}
          />
        </Box>
      )}
      {report.planned_months.length > 0 && (
        <Box px="20px" py="14px" className="border-b border-[var(--hairline-soft)]">
          <Heading as="h3" size="3">How each open month’s plan changes</Heading>
          <Text as="p" color="gray" className="note-text" mb="3">
            Their planned amounts go with them, so each month’s plan and what it has left change by them.
          </Text>
          <Flex direction="column" gap="4">
            {report.planned_months.map((month) => (
              <Flex key={month.period.uuid} direction="column" gap="1">
                <Heading as="h4" size="2">{month.period.name}</Heading>
                <KeyValueList density="compact">
                  {month.items.flatMap((line) => [
                    <KeyValueRow key={`${line.uuid}-planned`} label={`${nameOf(line.uuid)}, planned`} value={ledgerMoney(line.planned)} />,
                    ...(line.starting_balance !== 0
                      ? [<KeyValueRow key={`${line.uuid}-starting`} label={`${nameOf(line.uuid)}, starting balance`} value={ledgerMoney(line.starting_balance)} />]
                      : []),
                  ])}
                  <KeyValueRow label="Planned expenses" value={<BeforeAfter value={month.planned_expenses} />} />
                  <KeyValueRow label="Planned income" value={<BeforeAfter value={month.planned_income} />} />
                  <KeyValueRow label="Left this month" value={<BeforeAfter value={month.left} />} />
                </KeyValueList>
              </Flex>
            ))}
          </Flex>
        </Box>
      )}
      <Box px="20px" py="14px">
        <Notice tone="neutral" title="What a delete can’t reach">
          Text written elsewhere that names {several ? 'them' : 'it'} stays as it is: another item’s budget-change description, a transaction’s notes, an email already sent, backups and exports.
        </Notice>
      </Box>
    </SectionCard>
  );
};

export default DeletionWarnings;
