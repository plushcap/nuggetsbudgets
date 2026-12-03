import React from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import TableCard, { ActionsCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import Notice from '../components/Notice';
import StatusDot from '../components/StatusDot';
import InfoPopover from '../components/InfoPopover';
import { Money } from '../components/LedgerMoneyFormat';
import type { StatusTone } from '../components/displayTones';
import { cx } from '../components/templateStyles';
import { percentText, DESKTOP_ONLY, PHONE_ONLY } from '../components/investments/reportFigures';
import { useReconciliationQuery } from '../hooks/queries/investments';
import type { ReconciliationResult } from '../services/api/investments';
import { MEDIUM_DATE, formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { counted } from '@nuggets/shared';

type ReconciledAccount = ReconciliationResult['accounts'][number];

// The six columns need 720px before they wrap; a phone's table (under Tailwind's `sm`, 640px)
// shows two and needs none. One length that is 0 below 640px of viewport and 720px from there.
const DESKTOP_MIN_WIDTH = 'clamp(0px, calc((100vw - 639px) * 9999), 720px)';

/** How an account's comparison came out, in the order the table lists them: mismatches first. */
type Outcome = 'review' | 'matched' | 'notCompared' | 'noImport';
const OUTCOME_ORDER: readonly Outcome[] = ['review', 'matched', 'notCompared', 'noImport'];
const OUTCOME: Record<Outcome, { word: string; tone: StatusTone }> = {
  review: { word: 'Review', tone: 'amber' },
  matched: { word: 'Matched', tone: 'green' },
  notCompared: { word: 'Not compared', tone: 'gray' },
  noImport: { word: 'No import', tone: 'gray' },
};

function outcomeOf(account: ReconciledAccount): Outcome {
  if (account.imported_balance == null) return 'noImport';
  if (account.calculated_value == null) return 'notCompared';
  return account.flagged ? 'review' : 'matched';
}

/** Mismatches first, the largest gap on top; then the matched, then what couldn't be compared, each by name. */
function mismatchesFirst(accounts: readonly ReconciledAccount[]): ReconciledAccount[] {
  return [...accounts].sort(
    (a, b) =>
      OUTCOME_ORDER.indexOf(outcomeOf(a)) - OUTCOME_ORDER.indexOf(outcomeOf(b)) ||
      (a.flagged && b.flagged ? b.absDifference - a.absDifference : 0) ||
      a.account_name.localeCompare(b.account_name),
  );
}

const InvestmentReconciliationPage: React.FC = () => {
  const { data, isLoading, isError, error, refetch, isFetching } = useReconciliationQuery();
  const accounts = mismatchesFirst(data?.accounts ?? EMPTY_LIST);
  const flagged = data?.flagged_count ?? 0;

  if (isError) {
    return (
      <PageContainer>
        <LoadError
          title="The reconciliation didn't load"
          message="The comparison with your brokers' balances didn't load. Nothing has changed; try again."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Investments · Reconciliation"
        title="Reconciliation"
        subtitle="Holdings plus cash in Nuggets vs what each broker reports."
      />
      <PageStack>
        <InvestmentsTabs />
        {isLoading ? (
          <PageLoader label="Reconciling…" />
        ) : accounts.length === 0 ? (
          <EmptyState
            title="No investment accounts to reconcile"
            description="An open investment account shows here with its holdings, its cash and the balance its broker reports."
          />
        ) : (
          <>
            {flagged > 0 && (
              <Notice tone="warn" title={`${counted(flagged, 'account differs', 'accounts differ')} from the broker's balance`}>
                The gap is past the account&apos;s threshold. Close it by recording the missing event, adding a lot, or updating prices.
              </Notice>
            )}
            <TableCard
              label="Reconciliation by account"
              minWidth={DESKTOP_MIN_WIDTH}
              footer={
                data?.note ? (
                  <Text as="p" color="gray" className="note-text">
                    {data.note}
                  </Text>
                ) : undefined
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Calculated</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Broker</MoneyHeaderCell>
                  <MoneyHeaderCell>Difference</MoneyHeaderCell>
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Status</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end" width="1%" className={DESKTOP_ONLY}>
                    <VisuallyHidden>Actions</VisuallyHidden>
                  </Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {accounts.map((account) => {
                  const outcome = outcomeOf(account);
                  const compared = outcome === 'review' || outcome === 'matched';
                  const importedOn = account.imported_balance_date ? formatInstantDate(account.imported_balance_date, undefined, MEDIUM_DATE) : null;
                  const status = (
                    <Flex align="center" gap="2" className="whitespace-nowrap">
                      <StatusDot tone={OUTCOME[outcome].tone}>{OUTCOME[outcome].word}</StatusDot>
                      {account.reason && <InfoPopover label={`Why ${account.account_name} isn't compared`}>{account.reason}</InfoPopover>}
                    </Flex>
                  );
                  return (
                    <TableRow key={account.account_uuid} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column" gap="1" align="start">
                          <RowLink to={`/accounts/${account.account_uuid}`}>{account.account_name}</RowLink>
                          {/* A phone's table keeps two columns: the status and the way to fix a gap move under the name. */}
                          <Flex direction="column" gap="1" align="start" className={PHONE_ONLY}>
                            {status}
                            {account.flagged && (
                              <TextLink asChild size="2" weight="medium" underline="always">
                                <Link to="/investments/buy">Record event</Link>
                              </TextLink>
                            )}
                          </Flex>
                        </Flex>
                      </Table.RowHeaderCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Flex direction="column" align="end">
                          <Money amount={account.calculated_value} />
                          <Text color="gray" weight="regular" className="note-text">
                            {account.cash_value == null ? (
                              <>
                                Holdings <Money amount={account.holdings_value} />
                              </>
                            ) : (
                              <>
                                Holdings <Money amount={account.holdings_value} /> + cash <Money amount={account.cash_value} />
                              </>
                            )}
                          </Text>
                        </Flex>
                      </MoneyCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Flex direction="column" align="end">
                          <Money amount={account.imported_balance} />
                          {importedOn && (
                            <Text color="gray" weight="regular" className="note-text">
                              as of {importedOn}
                            </Text>
                          )}
                        </Flex>
                      </MoneyCell>
                      <MoneyCell>
                        <Flex direction="column" align="end">
                          {compared ? (
                            <>
                              <Money amount={account.difference} plusSign {...(account.flagged ? { className: 'text-[var(--red-11)]' } : {})} />
                              <Text color="gray" weight="regular" className={cx('note-text', DESKTOP_ONLY)}>
                                {account.pctDifference != null && <>{percentText(account.pctDifference)} · </>}
                                threshold <Money amount={account.threshold} />
                              </Text>
                            </>
                          ) : (
                            <Text color="gray" weight="regular">
                              —
                            </Text>
                          )}
                          {/* On a phone the two sides sit under the gap between them. */}
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {account.calculated_value == null ? 'Holdings ' : 'Nuggets '}
                            <Money amount={account.calculated_value ?? account.holdings_value} />
                          </Text>
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            Broker <Money amount={account.imported_balance} />
                          </Text>
                          {importedOn && (
                            <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                              as of {importedOn}
                            </Text>
                          )}
                        </Flex>
                      </MoneyCell>
                      <Table.Cell className={DESKTOP_ONLY}>{status}</Table.Cell>
                      <ActionsCell className={DESKTOP_ONLY}>
                        {account.flagged && (
                          <Button size="2" variant="soft" color="gray" asChild>
                            <Link to="/investments/buy">Record event</Link>
                          </Button>
                        )}
                      </ActionsCell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentReconciliationPage;
