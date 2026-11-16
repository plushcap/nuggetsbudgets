import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { REIMBURSABLE_TAG_NAME, REPORT_PAGE_LIMITS, reimbursableQuery, type ReimbursableResponse } from '@nuggets/shared';
import { getReimbursable } from '../services/api';
import { useReimbursableQuery, useTagsQuery } from '../hooks/queries';
import { EMPTY_LIST } from '../utils/emptyList';
import { formatCalendarDate } from '../utils/dateUtils';
import { csvAmount, csvOf, everyPage, fileNamePart, type CsvColumn } from '../utils/reportCsv';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import ReportFailed from '../components/reports/ReportFailed';
import ExportCsvButton from '../components/reports/ExportCsvButton';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar from '../components/FilterBar';
import SingleTagSelector from '../components/SingleTagSelector';
import ChartFigure from '../components/ChartFigure';
import AllocationBar from '../components/AllocationBar';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { SMALL_TEXT } from '../components/templateStyles';

/**
 * Reimbursable: what the household spent that someone pays back, what came back, and what is
 * still owed (GET /reports/reimbursable). Reimbursable is a tag: the expense carries it, or a
 * tag below it for each person or employer that pays back, and so does the money that comes
 * back. The report reads the tag chosen here (`?tag=` in the address), else the ledger's tag
 * named Reimbursable. Its figures are the tag page's, over all time; the expenses still owed are
 * the ones each group's money back hasn't reached yet, oldest paid first.
 */

const PAGE_SIZE = REPORT_PAGE_LIMITS.defaultLimit;
const TAG_PARAM = 'tag';

type Group = ReimbursableResponse['groups'][number];
type OwedRow = ReimbursableResponse['outstanding']['rows'][number];

const day = (value: string) => formatCalendarDate(value, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** A group as the tables and the CSVs name it: a sub-tag by its name, the tag alone as itself without one. */
export const groupLabel = (group: Pick<Group, 'name' | 'is_parent'>): string => (group.is_parent ? `${group.name} (no sub-tag)` : group.name);
/** An owed expense's group, named as {@link groupLabel} names it: tag names are unique, so the tag's own is the tag alone. */
const owedGroupLabel = (row: OwedRow, tagName: string): string => groupLabel({ name: row.group, is_parent: row.group === tagName });

const GROUP_COLUMNS: readonly CsvColumn<Group>[] = [
  { name: 'group', value: (row) => groupLabel(row) },
  { name: 'spent', value: (row) => csvAmount(row.spent) },
  { name: 'paid_back', value: (row) => csvAmount(row.paid_back) },
  { name: 'owed', value: (row) => csvAmount(row.owed) },
  { name: 'transactions', value: (row) => row.transaction_count },
];

const owedColumns = (tagName: string): readonly CsvColumn<OwedRow>[] => [
  { name: 'date', value: (row) => row.transaction_date },
  { name: 'description', value: (row) => row.description },
  { name: 'merchant', value: (row) => row.merchant_name },
  { name: 'account', value: (row) => row.account_name },
  { name: 'group', value: (row) => owedGroupLabel(row, tagName) },
  { name: 'amount', value: (row) => csvAmount(row.amount) },
  { name: 'owed', value: (row) => csvAmount(row.owed) },
];

/**
 * The "By group" table's total row. Its owed is what the groups still owe (`outstanding.amount`),
 * as the band leads with: the totals' own owed is the net, in which a group that got back more
 * than it spent takes from what another owes, and the page says it doesn't.
 */
const totalRow = (report: ReimbursableResponse): Group => ({ ...report.totals, owed: report.outstanding.amount, tag_uuid: '', name: 'Total', is_parent: false });

/** The "By group" table's CSV: each group, then the total, as the table lists them. */
export const groupsCsv = (report: ReimbursableResponse): string => csvOf(GROUP_COLUMNS, [...report.groups, totalRow(report)]);

/** The "Still owed" table's CSV: every expense still owed, all pages, newest first. */
export async function owedCsv(tag: { uuid: string; name: string }): Promise<string> {
  const rows = await everyPage(async (page, limit) => {
    const answer = await getReimbursable({ tag_uuid: tag.uuid, page, limit });
    return { rows: answer.outstanding.rows, total: answer.outstanding.total };
  }, REPORT_PAGE_LIMITS.maxLimit);
  return csvOf(owedColumns(tag.name), rows);
}

const ReimbursableReportPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  // A tag the address names that the report's query refuses (not a uuid, by the shared schema's
  // own test) is no choice: the tag named Reimbursable stands.
  const tagParam = searchParams.get(TAG_PARAM);
  const chosenTag = tagParam && reimbursableQuery.shape.tag_uuid.safeParse(tagParam).success ? tagParam : undefined;
  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const setParams = (values: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(values)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  };

  const tagsQuery = useTagsQuery();
  const tags = tagsQuery.data ?? EMPTY_LIST;
  const reportQuery = useReimbursableQuery({ tag_uuid: chosenTag, page, limit: PAGE_SIZE }, { meta: { suppressErrorToast: true } });
  const report = reportQuery.data;
  const tag = report?.tag ?? null;
  const selected = tags.find((candidate) => candidate.uuid === (tag?.uuid ?? chosenTag)) ?? null;

  const filters = (
    <FilterBar label="Report options">
      <Flex align="center" gap="2" minWidth="260px">
        <Text as="span" id="reimbursable-tag" color="gray" className={SMALL_TEXT}>
          Tag
        </Text>
        <SingleTagSelector
          aria-labelledby="reimbursable-tag"
          tags={tags}
          selectedTag={selected}
          placeholder={`Choose a tag (default: ${REIMBURSABLE_TAG_NAME})`}
          onChange={(next) => setParams({ [TAG_PARAM]: next ? next.uuid : null, page: null })}
        />
      </Flex>
    </FilterBar>
  );

  let body: React.ReactNode;
  if (reportQuery.isError) {
    body = <ReportFailed title="The report didn't load" onRetry={() => void reportQuery.refetch()} retrying={reportQuery.isRefetching} />;
  } else if (!report) {
    body = <PageLoader label="Loading the report…" />;
  } else if (!tag) {
    body = (
      <EmptyState
        title={`No ${REIMBURSABLE_TAG_NAME} tag yet`}
        description={`Make a tag named ${REIMBURSABLE_TAG_NAME}, with a tag below it for each person or employer that pays you back. Tag each expense with it, and the money that comes back too: what is owed is what was spent less what came back. Or choose another tag above.`}
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/tags">Open tags</Link>
          </Button>
        }
      />
    );
  } else {
    const { totals, outstanding } = report;
    const owing = report.groups.filter((group) => group.owed > 0);
    // A group's money back pays only its own expenses: one paid more than it spent owes nothing,
    // and its extra doesn't take from another group's debt.
    const overpaid = report.groups.filter((group) => group.owed < 0);
    body = (
      <>
        {tag.chosen_by_name && !chosenTag && (
          <Text as="p" color="gray" className={SMALL_TEXT}>
            Reading the tag named{' '}
            <TextLink asChild underline="always">
              <Link to={`/tags/${tag.uuid}`}>{tag.name}</Link>
            </TextLink>{' '}
            and the tags below it. Tag an expense and the money that pays it back with the same tag.
          </Text>
        )}
        <StatBand label={`${tag.name}, all time`}>
          <Stat lead label="Still owed" value={<Money amount={outstanding.amount} />} note={`${outstanding.total} ${outstanding.total === 1 ? 'expense' : 'expenses'} not paid back`} />
          <Stat label="Spent" value={<Money amount={totals.spent} />} />
          <Stat label="Paid back" value={<Money amount={totals.paid_back} />} />
          <Stat label="Transactions" value={String(totals.transaction_count)} />
        </StatBand>
        {overpaid.length > 0 && (
          <Notice tone="neutral" title="More came back than was spent">
            {overpaid.map((group) => `${groupLabel(group)}: ${ledgerMoney(-group.owed)} more`).join('; ')}. An expense may be missing its tag, or carry
            another group&apos;s. What one group paid back doesn&apos;t count against what another owes.
          </Notice>
        )}
        {owing.length > 0 && (
          <ChartFigure
            card
            title="Still owed, by group"
            summary={`${ledgerMoney(outstanding.amount)} still owed: ${owing.map((group) => `${groupLabel(group)} ${ledgerMoney(group.owed)}`).join(', ')}.`}
            columns={['Group', 'Owed']}
            rows={owing.map((group) => [groupLabel(group), <Money key="owed" amount={group.owed} />])}
          >
            <AllocationBar legend="list" size="2" label="Still owed, by group" segments={owing.map((group) => ({ label: groupLabel(group), amount: group.owed }))} />
          </ChartFigure>
        )}
        <TableCard title="By group" minWidth="0px" {...(report.groups.length === 0 ? { empty: <EmptyState bare compact level="none" title="Nothing carries this tag yet." /> } : {})}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Group</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Spent</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Paid back</MoneyHeaderCell>
              <MoneyHeaderCell>Owed</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Transactions</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {[...report.groups, totalRow(report)].map((group) => (
              <TableRow key={group.tag_uuid || 'total'}>
                <Table.RowHeaderCell>
                  {group.tag_uuid ? (
                    <RowLink to={`/tags/${group.tag_uuid}`}>{groupLabel(group)}</RowLink>
                  ) : (
                    <Text weight="bold">{group.name}</Text>
                  )}
                </Table.RowHeaderCell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  <Money amount={group.spent} />
                </Table.Cell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  <Money amount={group.paid_back} />
                </Table.Cell>
                <MoneyCell>
                  <Text weight={group.tag_uuid ? 'regular' : 'bold'}>
                    <Money amount={group.owed} tone="negative" />
                  </Text>
                </MoneyCell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  {group.transaction_count}
                </Table.Cell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>
        <TableCard
          title="Still owed"
          note="Money back pays a group's oldest expenses first"
          minWidth="0px"
          {...(outstanding.rows.length === 0
            ? {
                empty:
                  outstanding.total > 0 ? (
                    <EmptyState
                      bare
                      compact
                      level="none"
                      title="No expenses on this page."
                      action={
                        <Button variant="soft" color="gray" onClick={() => setParams({ page: null })}>
                          Go to the first page
                        </Button>
                      }
                    />
                  ) : (
                    <EmptyState bare compact level="none" title="Nothing is owed." description="Every expense has been paid back." />
                  ),
              }
            : {})}
          {...(outstanding.total > outstanding.limit && outstanding.rows.length > 0
            ? {
                footer: (
                  <SharedPagination
                    variant="footer"
                    currentPage={outstanding.page}
                    totalPages={Math.ceil(outstanding.total / outstanding.limit)}
                    totalItems={outstanding.total}
                    itemsPerPage={outstanding.limit}
                    onPageChange={(next) => setParams({ page: next === 1 ? null : String(next) })}
                    itemLabel="expenses"
                  />
                ),
              }
            : {})}
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Description</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-sm:hidden">Group</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Amount</MoneyHeaderCell>
              <MoneyHeaderCell>Owed</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {outstanding.rows.map((row) => (
              <TableRow key={row.transaction_uuid}>
                <Table.Cell className="whitespace-nowrap">{day(row.transaction_date)}</Table.Cell>
                <Table.RowHeaderCell>
                  <RowLink to={`/transactions/${row.transaction_uuid}`}>{row.description || row.merchant_name || 'Transaction'}</RowLink>
                  {(row.merchant_name || row.account_name) && (
                    <Text as="div" color="gray" weight="regular" className={SMALL_TEXT}>
                      {[row.merchant_name, row.account_name].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                </Table.RowHeaderCell>
                <Table.Cell className="max-sm:hidden">{owedGroupLabel(row, tag.name)}</Table.Cell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  <Money amount={row.amount} tone="negative" />
                </Table.Cell>
                <MoneyCell>
                  <Money amount={row.owed} />
                </MoneyCell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>
      </>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow={eyebrowText('Insights', tag?.name)}
        title="Reimbursable"
        description="Expenses someone pays back: what was spent, what came back, and what is still owed."
        actions={
          report && tag ? (
            <ExportCsvButton
              files={[
                { label: 'Still owed', fileName: `reimbursable-${fileNamePart(tag.name)}-owed.csv`, build: () => owedCsv(tag) },
                { label: 'By group', fileName: `reimbursable-${fileNamePart(tag.name)}-by-group.csv`, build: () => groupsCsv(report) },
              ]}
            />
          ) : undefined
        }
      />
      <PageStack>
        <ReportTabs />
        {filters}
        {body}
      </PageStack>
    </PageContainer>
  );
};

export default ReimbursableReportPage;
