import React, { useState } from 'react';
import { Badge, Button, Flex, Table, Text } from '@radix-ui/themes';
import { counted, type DividendYear, type DividendYearAccount, type DividendYearFund } from '@nuggets/shared';
import { Money } from '../LedgerMoneyFormat';
import TableCard, { MoneyCell, MoneyHeaderCell } from '../TableCard';
import DividendQuestionsCard from './DividendQuestionsCard';
import DividendStatementDialog from './DividendStatementDialog';
import QualifiedShareDialog from './QualifiedShareDialog';

const accountNote = (account: DividendYearAccount): string => {
  if (!account.taxable) return 'Retirement account: not taxed as it’s paid';
  if (account.statement) return 'From its 1099-DIV';
  return `${counted(account.payments, 'payment', 'payments')} found`;
};
/** With none set, a company's stock counts as all qualified and a fund as none. */
const shareText = (fund: DividendYearFund): string => {
  if (fund.qualified_percent !== null) return `${fund.qualified_percent}%`;
  return fund.qualified_dividends > 0 ? '100% assumed' : 'Not set';
};

/** A tax year's dividends as the tax estimate counts them: what to check, each account's with its 1099-DIV, and each fund's qualified share. */
const DividendYearCards: React.FC<{ year: DividendYear }> = ({ year }) => {
  const [statementOf, setStatementOf] = useState<{ open: boolean; uuid?: string }>({ open: false });
  const [shareOf, setShareOf] = useState<{ open: boolean; uuid?: string }>({ open: false });
  return (
    <>
      <DividendQuestionsCard year={year} />
      {year.accounts.length > 0 && (
        <TableCard title="Dividends by account" description="What the tax estimate counts. An account’s 1099-DIV replaces what was found in its transactions." minWidth="0">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Dividends</MoneyHeaderCell>
              <Table.ColumnHeaderCell justify="end">1099-DIV</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {year.accounts.map((account) => {
              const boxes = account.statement ?? account.found;
              return (
                <Table.Row key={account.uuid} align="center">
                  <Table.RowHeaderCell>
                    <Flex direction="column">
                      <Text weight="medium">{account.name}</Text>
                      <Text color="gray" weight="regular" className="note-text">
                        {accountNote(account)}
                      </Text>
                    </Flex>
                  </Table.RowHeaderCell>
                  <MoneyCell>
                    <Flex direction="column" align="end">
                      <Money amount={boxes.ordinary_dividends} />
                      {account.taxable && (
                        <Text color="gray" weight="regular" className="note-text">
                          Qualified <Money amount={boxes.qualified_dividends} />
                        </Text>
                      )}
                    </Flex>
                  </MoneyCell>
                  <Table.Cell justify="end">
                    {account.taxable && (
                      <Button size="1" variant="soft" aria-label={`${account.statement ? 'Edit' : 'Enter'} the 1099-DIV of ${account.name}`} onClick={() => setStatementOf({ open: true, uuid: account.uuid })}>
                        {account.statement ? 'Edit' : 'Enter'}
                      </Button>
                    )}
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </TableCard>
      )}
      {year.funds.length > 0 && (
        <TableCard title="Dividends by fund" description="Taxable accounts only. Until you set a fund’s qualified share, none of its dividends count as qualified, so the estimated tax may be too high. A company’s stock counts as all qualified." minWidth="0">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Fund</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Dividends</MoneyHeaderCell>
              <Table.ColumnHeaderCell justify="end">Qualified share</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {year.funds.map((fund) => (
              <Table.Row key={fund.security?.uuid ?? 'unnamed'} align="center">
                <Table.RowHeaderCell>
                  <Flex direction="column">
                    <Text weight="medium">{fund.security?.ticker ?? 'Unnamed'}</Text>
                    <Text color="gray" weight="regular" className="note-text">
                      {fund.security?.name ?? 'The bank’s text names no fund'}
                    </Text>
                  </Flex>
                </Table.RowHeaderCell>
                <MoneyCell>
                  <Money amount={fund.ordinary_dividends} />
                </MoneyCell>
                <Table.Cell justify="end">
                  {fund.security && (
                    <Flex align="center" justify="end" gap="2">
                      {fund.qualified_percent === null ? <Badge color="gray">{shareText(fund)}</Badge> : <Text>{shareText(fund)}</Text>}
                      <Button size="1" variant="soft" aria-label={`Set the qualified share of ${fund.security.ticker}`} onClick={() => setShareOf({ open: true, uuid: fund.security?.uuid ?? '' })}>
                        Set
                      </Button>
                    </Flex>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </TableCard>
      )}
      <DividendStatementDialog year={year.tax_year} account={year.accounts.find((account) => account.uuid === statementOf.uuid)} open={statementOf.open} onOpenChange={(open) => setStatementOf((was) => ({ ...was, open }))} />
      <QualifiedShareDialog fund={year.funds.find((fund) => fund.security?.uuid === shareOf.uuid)} open={shareOf.open} onOpenChange={(open) => setShareOf((was) => ({ ...was, open }))} />
    </>
  );
};

export default DividendYearCards;
