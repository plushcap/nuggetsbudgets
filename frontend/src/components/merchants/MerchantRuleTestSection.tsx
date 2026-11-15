import React from 'react';
import { Box, Button, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import type { Merchant } from '../../services/api';
import { useMerchantRuleTest } from '../../hooks/useMerchantRuleTest';
import ConfirmationDialog from '../ConfirmationDialog';
import EmptyState from '../EmptyState';
import TableCard, { MoneyHeaderCell } from '../TableCard';
import { SMALL_TEXT } from '../templateStyles';
import RuleMatchRow, { RULE_COLUMN } from './RuleMatchRow';

/**
 * The merchant rules page's "Unassigned matches" card: finds the transactions the rules match
 * that aren't the merchant's yet, and sets the merchant on the ones chosen.
 */
const MerchantRuleTestSection: React.FC<{ merchant: Merchant }> = ({ merchant }) => {
  const test = useMerchantRuleTest(merchant);
  const matches = test.results?.matchingTransactions ?? [];
  const find = (
    <Button size="2" variant="soft" color="gray" onClick={() => void test.runTest()} disabled={test.testing} loading={test.testing}>
      {test.results ? 'Find again' : 'Find transactions'}
    </Button>
  );

  return (
    <Box className="@container">
      <TableCard
        title="Unassigned matches"
        minWidth="300px"
        actions={
          <>
            {matches.length > 0 && (
              <Button variant="ghost" size="2" onClick={test.toggleAll}>
                {test.allSelected ? 'Deselect all' : 'Select all'}
              </Button>
            )}
            {find}
            {test.selected.size > 0 && (
              <Button size="2" onClick={() => void test.applySelected()} disabled={test.applying} loading={test.applying}>
                Apply to {test.selected.size} selected
              </Button>
            )}
          </>
        }
        empty={
          !test.results ? (
            <EmptyState
              bare
              compact
              level={3}
              title="Find what these rules would catch"
              description={`Transactions the rules match that aren’t assigned to ${merchant.name} yet. Nothing changes until you apply it.`}
            />
          ) : matches.length === 0 ? (
            <EmptyState bare compact level={3} title="No matching transactions found" description="All transactions may already be assigned to this merchant." />
          ) : undefined
        }
        footer={
          test.results ? (
            <Text color="gray" className={SMALL_TEXT} role="status">
              {test.results.message} (using {test.results.totalRules} rules)
            </Text>
          ) : undefined
        }
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell width="1%">
              <VisuallyHidden>Select</VisuallyHidden>
            </Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Transaction</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className={RULE_COLUMN}>Rule</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Amount</MoneyHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {matches.map((match) => (
            <RuleMatchRow key={match.id} match={match} selected={test.selected.has(match.id)} onToggle={test.toggle} />
          ))}
        </Table.Body>
      </TableCard>
      <ConfirmationDialog {...test.confirmationProps} />
    </Box>
  );
};

export default MerchantRuleTestSection;
