import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Flex, Heading, Link, Text } from '@radix-ui/themes';
import type { BudgetItemDeletionReport } from '../../../services/api';
import SectionCard from '../../SectionCard';
import AttentionList from '../../AttentionList';
import { ledgerMoney } from '../../LedgerMoneyFormat';
import { periodKey } from '../../../utils/budgetPeriods';
import { attachmentHref, moveWords, type DeletionItem } from './deletionParts';
import { plural, joinNames } from '@nuggets/shared';

/** The fixes a blocker opens, each its own dialog. */
export type DeletionFix = 'transactions' | 'balance' | 'attachments' | 'moves';

const ROW = 'border-b border-[var(--hairline-soft)] last:border-b-0';

/** One thing in the way: what it is, the detail a fix needs, and the fixes. */
const BlockerRow: React.FC<{ title: string; children?: React.ReactNode; actions?: React.ReactNode }> = ({ title, children, actions }) => (
  <Flex asChild justify="between" align="start" gap="3" wrap="wrap" px="20px" py="14px" className={ROW}>
    <li>
      <Flex direction="column" gap="1" minWidth="0" flexBasis="320px" flexGrow="1">
        <Text as="p" size="2" weight="medium">{title}</Text>
        {children}
      </Flex>
      {actions && <Flex gap="2" align="center" wrap="wrap" minWidth="0" maxWidth="100%">{actions}</Flex>}
    </li>
  </Flex>
);

const Detail: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text as="p" color="gray" className="note-text">{children}</Text>
);

export interface DeletionBlockersProps {
  report: BudgetItemDeletionReport;
  /** The numeric id of a budget item, by uuid, for a link to its transactions (undefined until the items load). */
  idOf: (uuid: string) => number | undefined;
  /** The items being deleted (the address's, and the report's while the next one loads). */
  inDelete: readonly string[];
  /** More items may join this delete (it takes at most 50). */
  canAddItems: boolean;
  /** Open a fix's dialog. */
  onFix: (fix: DeletionFix, item: DeletionItem) => void;
  /** Add an item to this delete (a budget move's other side). */
  onAddItem: (uuid: string) => void;
  /** Take an item out of this delete. */
  onRemoveItem?: ((uuid: string) => void) | undefined;
  /** Whether an item may be taken out: another stays in the delete. */
  canLeaveOut?: ((uuid: string) => boolean) | undefined;
  /** Archive the item instead of deleting it. */
  onArchive: (item: DeletionItem) => void;
  /** Restore an archived item (an archived envelope's money can't be moved). */
  onRestore: (item: DeletionItem) => void;
}

/**
 * The page's second list, "Needs fixing first": the closed months to reopen, newest first, and
 * then each item that something keeps from being deleted, with each thing in the way and its fix.
 */
const DeletionBlockers: React.FC<DeletionBlockersProps> = ({ report, idOf, inDelete: deleting, canAddItems, onFix, onAddItem, onRemoveItem, canLeaveOut, onArchive, onRestore }) => {
  const blocked = report.items.filter((item) => !item.safe);
  const inDelete = new Set(deleting);
  if (blocked.length === 0) return null;
  return (
    <SectionCard label="Needs fixing first" description="Each fix is its own change, saved when you make it. The list updates as you go.">
      {report.reopen.length > 0 && (
        <Box className="border-b border-[var(--hairline-soft)]">
          <Box px="20px" pt="14px" pb="1">
            <Heading as="h3" size="2">Closed months to reopen</Heading>
            <Detail>
              A closed month is read-only, so history in one can’t be moved. Months are reopened newest first, from Close-out{report.may_delete ? '' : ', by a ledger admin'}; close them again once the fixes are made.
            </Detail>
          </Box>
          <AttentionList
            label="Closed months to reopen, newest first"
            items={report.reopen.map((period) => ({
              key: period.uuid,
              to: `/close-out?period=${periodKey(period)}`,
              label: period.name,
              detail: period.holds_history ? 'Holds their history' : 'Closed after the months that hold it: reopened first',
              tone: period.holds_history ? 'red' : 'gray',
            }))}
          />
        </Box>
      )}
      {blocked.map((item) => {
        const { transactions, closed_months: closedMonths, envelope, attachments, moves, loan } = item.blockers;
        const id = idOf(item.uuid);
        const others = [...new Map(moves.map((move) => [move.other_item.uuid, move.other_item])).values()];
        const outside = others.filter((other) => !inDelete.has(other.uuid));
        return (
          <Box key={item.uuid} className="border-b border-[var(--hairline-soft)] last:border-b-0">
            <Flex justify="between" align="center" gap="3" wrap="wrap" px="20px" pt="14px" pb="1">
              <Heading as="h3" size="3">{item.name}{item.archived ? ' (archived)' : ''}</Heading>
              {onRemoveItem && canLeaveOut?.(item.uuid) && (
                <Button size="1" variant="ghost" color="gray" onClick={() => onRemoveItem(item.uuid)}>
                  Leave out of this delete
                </Button>
              )}
            </Flex>
            <Box asChild m="0" p="0">
              <ul className="list-none" aria-label={`What keeps ${item.name} from being deleted`}>
                {transactions && (
                  <BlockerRow
                    title={`${plural(transactions.count, 'transaction is', 'transactions are')} filed under it`}
                    actions={
                      <>
                        {id !== undefined && (
                          <Button size="2" variant="ghost" asChild>
                            <RouterLink to={`/transactions?budgetItemId=${id}`}>See them</RouterLink>
                          </Button>
                        )}
                        <Button size="2" variant="soft" disabled={transactions.movable === 0} onClick={() => onFix('transactions', item)}>
                          Move or unfile…
                        </Button>
                      </>
                    }
                  >
                    <Detail>
                      {transactions.locked > 0
                        ? `${plural(transactions.movable, 'can', 'can')} be moved to another item of its kind or unfiled now; ${transactions.locked} ${transactions.locked === 1 ? 'is' : 'are'} in closed months.`
                        : 'Move them to another item of its kind, or unfile them.'}
                    </Detail>
                    <Detail>
                      {transactions.months
                        .map((month) => `${month.period ? month.period.name : 'No budget period'}${month.period?.closed ? ' (closed)' : ''}: ${month.count} for ${ledgerMoney(month.amount)}`)
                        .join(' · ')}
                    </Detail>
                  </BlockerRow>
                )}
                {closedMonths.length > 0 && (
                  <BlockerRow
                    title={`Its history is in ${plural(closedMonths.length, 'closed month', 'closed months')}`}
                    actions={
                      item.archived ? undefined : (
                        <Button size="2" variant="soft" color="gray" onClick={() => onArchive(item)}>
                          Archive instead…
                        </Button>
                      )
                    }
                  >
                    <Detail>
                      {closedMonths
                        .map((month) => `${month.period.name}: ${[month.events > 0 && plural(month.events, 'budget change', 'budget changes'), month.transactions > 0 && plural(month.transactions, 'transaction', 'transactions')].filter(Boolean).join(', ')}`)
                        .join(' · ')}
                    </Detail>
                    <Detail>
                      {item.archived
                        ? `Reopen ${closedMonths.length === 1 ? 'it' : 'them'} (the list above), or leave ${item.name} archived: it keeps its history and stays off the Budget page and the pickers.`
                        : `Reopen ${closedMonths.length === 1 ? 'it' : 'them'} (the list above), or archive ${item.name} instead: archived, it keeps its history and leaves the Budget page and the pickers.`}
                    </Detail>
                  </BlockerRow>
                )}
                {envelope && (
                  <BlockerRow
                    title={envelope.balance > 0 ? `${ledgerMoney(envelope.balance)} is left in the envelope` : `The envelope is ${ledgerMoney(-envelope.balance)} overspent`}
                    actions={
                      item.archived ? (
                        <Button size="2" variant="soft" onClick={() => onRestore(item)}>
                          Restore it…
                        </Button>
                      ) : (
                        <Button size="2" variant="soft" onClick={() => onFix('balance', item)}>
                          Move the balance…
                        </Button>
                      )
                    }
                  >
                    <Detail>
                      {item.archived
                        ? 'It’s archived, and an archived envelope’s balance can’t be moved: restore it first.'
                        : !envelope.period
                          ? 'There is no open month after the closed ones to move it in: create this month’s budget period, or reopen the latest closed month.'
                          : envelope.balance > 0
                            ? `Move it to another envelope of its kind, in ${envelope.period.name}’s budget.`
                            : `Move the overspend to another envelope of its kind, in ${envelope.period.name}’s budget: that envelope covers it.`}
                    </Detail>
                  </BlockerRow>
                )}
                {attachments.length > 0 && (
                  <BlockerRow
                    title={`${plural(attachments.length, 'attachment is', 'attachments are')} on it`}
                    actions={
                      <Button size="2" variant="soft" onClick={() => onFix('attachments', item)}>
                        Move or delete…
                      </Button>
                    }
                  >
                    <Detail>
                      {attachments.map((attachment, at) => (
                        <React.Fragment key={attachment.uuid}>
                          {at > 0 && ' · '}
                          <Link href={attachmentHref(attachment.uuid)} target="_blank" rel="noopener noreferrer" className="break-all">
                            {attachment.name || attachment.original_filename}
                          </Link>
                        </React.Fragment>
                      ))}
                    </Detail>
                  </BlockerRow>
                )}
                {loan && (
                  <BlockerRow
                    title={`It pays the loan ${loan.name}`}
                    actions={
                      <Button size="2" variant="soft" asChild>
                        <RouterLink to={`/loans/${loan.uuid}/edit`}>Edit the loan…</RouterLink>
                      </Button>
                    }
                  >
                    <Detail>Choose another bill for the loan, or none, first.</Detail>
                  </BlockerRow>
                )}
                {moves.length > 0 && (
                  <BlockerRow
                    title={`${plural(moves.length, 'budget move links', 'budget moves link')} it to ${others.length <= 2 ? joinNames(others.map((other) => other.name)) : 'other items'}`}
                    actions={
                      <>
                        <Button size="2" variant="soft" disabled={moves.every((move) => move.period.closed)} onClick={() => onFix('moves', item)}>
                          Move its side…
                        </Button>
                        {outside.map((other) => (
                          <Button
                            key={other.uuid}
                            size="2"
                            variant="soft"
                            color="gray"
                            disabled={!canAddItems}
                            onClick={() => onAddItem(other.uuid)}
                            className="max-w-full"
                            // Its words, whole: a long name is cut short on screen, but "too" stays.
                            aria-label={`Delete ${other.name} too`}
                          >
                            <Text truncate>Delete {other.name}</Text>
                            <Text>{' '}too</Text>
                          </Button>
                        ))}
                      </>
                    }
                  >
                    <Detail>
                      {moves.map((move) => `${move.period.name}: ${moveWords(move)}${move.period.closed ? ' (closed)' : ''}`).join(' · ')}
                    </Detail>
                    <Detail>
                      The other {others.length === 1 ? 'item keeps its side' : 'items keep their sides'}. Move {item.name}’s side to another item of its kind
                      {outside.length > 0 ? `, or delete ${joinNames(outside.map((other) => other.name))} too: a move between two items deleted together goes with them.` : '.'}
                    </Detail>
                  </BlockerRow>
                )}
              </ul>
            </Box>
          </Box>
        );
      })}
    </SectionCard>
  );
};

export default DeletionBlockers;
