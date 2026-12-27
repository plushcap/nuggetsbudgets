import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Flex, Select, Table, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import {
  ACTIVITY_SOURCE_INFO,
  activityName,
  counted,
  parseFidelityActivity,
  type ActivityFile,
  type ActivityImportResult,
} from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import EmptyState from '../components/EmptyState';
import FormActions from '../components/FormActions';
import FormSection, { FormField, ToggleField } from '../components/FormSection';
import InvestmentsTabs from '../components/InvestmentsTabs';
import Notice, { NoticeLink } from '../components/Notice';
import SectionCard from '../components/SectionCard';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import FilePickerButton from '../components/forms/FilePickerButton';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { sharesText } from '../components/investments/LotsTable';
import { useAccountsQuery, useImportActivityMutation } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { holdsInvestments } from '../utils/accountKinds';
import { localMediumDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';
import { logger } from '../utils/logger';

const REPORT = '/investments/activity-report';

/** What happens to a row of the file, in a word or two, and its badge's colour. */
const RESULTS: Record<ActivityImportResult['rows'][number]['result'], { label: string; color: 'green' | 'blue' | 'gray' }> = {
  matched: { label: 'In Nuggets already', color: 'blue' },
  added: { label: 'New', color: 'green' },
  recorded: { label: 'Record only', color: 'gray' },
  skipped: { label: 'Imported before', color: 'gray' },
};

interface Tried {
  result: ActivityImportResult;
  account: string;
  keepBalance: boolean;
}

/** Transactions of the bank's a person looks at; nothing when there are none. */
const BankRows: React.FC<{ title: string; note: string; rows: ActivityImportResult['unmatched'] }> = ({ title, note, rows }) =>
  rows.length === 0 ? null : (
    <TableCard title={title} note={note} minWidth="0">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Transaction</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Amount</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map((row) => (
          <TableRow key={row.uuid} align="center">
            <Table.RowHeaderCell>
              <RowLink to={`/transactions/${row.uuid}`}>{row.description}</RowLink>
            </Table.RowHeaderCell>
            <Table.Cell>{localMediumDate(row.date)}</Table.Cell>
            <MoneyCell>
              <Money amount={row.amount} tone="negative" />
            </MoneyCell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );

/**
 * Bring a retirement plan's history in from the file its provider exports. The file is read here,
 * and tried against the account first: every row says whether the bank brought it in already, or it
 * is new. Nothing is saved until the person says so.
 */
const ImportInvestmentActivityPage: React.FC = () => {
  const [params] = useSearchParams();
  const { data: accounts = EMPTY_LIST } = useAccountsQuery();
  const investmentAccounts = accounts.filter(holdsInvestments);
  const [chosen, setChosen] = useState<string>(params.get('account') ?? '');
  const account = investmentAccounts.find((one) => one.uuid === chosen);
  const [file, setFile] = useState<{ name: string; read: ActivityFile } | null>(null);
  // An account whose balance follows the bank's has this money in it already.
  const [keepChoice, setKeepChoice] = useState<boolean | null>(null);
  const keepBalance = keepChoice ?? account?.import_account_rebalance ?? true;
  const [tried, setTried] = useState<Tried | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const run = useImportActivityMutation();
  const { confirmAsync, dialogProps } = useConfirmation();

  const forget = () => {
    setTried(null);
    setFailure(null);
  };
  const readFile = async (picked: File | undefined) => {
    if (!picked) return;
    forget();
    try {
      setFile({ name: picked.name, read: parseFidelityActivity(await picked.text()) });
    } catch (error) {
      logger.error({ err: error }, 'Failed to read the history file');
      setFile(null);
      setFailure('The file couldn’t be read. Choose the CSV file as it was downloaded.');
    }
  };

  const rows = file?.read.rows ?? EMPTY_LIST;
  const problems = file?.read.problems ?? EMPTY_LIST;
  const send = async (dryRun: boolean) => {
    if (!account) return;
    setFailure(null);
    try {
      const result = await run.mutateAsync({ account_uuid: account.uuid, rows, keep_balance: keepBalance, dry_run: dryRun });
      setTried({ result, account: account.uuid, keepBalance });
      if (!dryRun) toast.success(`Imported into ${account.name}`);
    } catch (error) {
      logger.error({ err: error, accountUuid: account.uuid }, 'Failed to import the history');
      setFailure(apiErrorMessage(error, 'The import didn’t go through. Nothing was saved.'));
    }
  };
  const save = async () => {
    if (!tried || !account) return;
    const { counts, added_amount: added } = tried.result;
    const confirmed = await confirmAsync({
      title: `Import into ${account.name}?`,
      message: `${counted(counts.added, 'transaction is', 'transactions are')} added, ${ledgerMoney(added)} in all, and ${counted(counts.matched, 'row gives', 'rows give')} its details to a transaction that is there.${
        keepBalance ? ' The account’s balance stays as it is.' : ' The account’s balance changes by what is added.'
      }`,
      confirmText: 'Import',
      variant: 'info',
    });
    if (confirmed) await send(false);
  };

  // The answer's rows are the file's, in order. Once anything it was asked for changes, it is out of date.
  const current = tried && tried.account === account?.uuid && tried.keepBalance === keepBalance ? tried.result : null;
  const nothingNew = current !== null && current.counts.added + current.counts.matched + current.counts.recorded === 0;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Activity')}
        title="Import a plan’s history"
        subtitle="Contributions, employer match, exchanges and fees from the file your retirement plan exports."
        backPath={REPORT}
        backLabel="Back to the activity report"
      />
      <PageStack>
        <InvestmentsTabs />
        <SectionCard title="The file and its account" description="Fidelity NetBenefits: open the plan, then History, and download it as a CSV file." padded>
          <Flex direction="column" gap="4">
            <FormSection>
              <FormField label="Account" htmlFor="import-account" required>
                <Select.Root
                  size="3"
                  value={account?.uuid ?? ''}
                  onValueChange={(uuid) => {
                    setChosen(uuid);
                    setKeepChoice(null);
                    forget();
                  }}
                  disabled={run.isPending}
                >
                  <Select.Trigger id="import-account" placeholder="Choose an account" />
                  <Select.Content position="popper">
                    {investmentAccounts.map((one) => (
                      <Select.Item key={one.uuid} value={one.uuid}>
                        {one.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
              <FormField label="File" htmlFor="import-file" required hint={file ? `${file.name}: ${counted(rows.length, 'row', 'rows')}` : 'A CSV file. It is read on this page, and only its rows are sent.'}>
                <FilePickerButton id="import-file" accept=".csv,text/csv" size="3" disabled={run.isPending} onFiles={(files) => void readFile(files[0])}>
                  {file ? 'Choose another file' : 'Choose a file'}
                </FilePickerButton>
              </FormField>
              <ToggleField
                label="Keep the account’s balance as it is"
                hint="For an account that follows the bank’s balance, which has this money in it already: each new row gets an opposite balance adjustment the same day."
                checked={keepBalance}
                onCheckedChange={(checked) => {
                  setKeepChoice(checked);
                  forget();
                }}
                disabled={run.isPending}
              />
            </FormSection>
            {file && file.read.plans.length > 1 && (
              <Notice tone="warn" title={`The file has ${file.read.plans.length} plans`}>
                {file.read.plans.join(', ')}. All of their rows go into the one account you choose.
              </Notice>
            )}
            {problems.length > 0 && (
              <Notice tone="danger" title={`${counted(problems.length, 'line', 'lines')} of the file couldn’t be read`}>
                {problems
                  .slice(0, 5)
                  .map((problem) => problem.message)
                  .join(' ')}
                {problems.length > 5 && ` And ${problems.length - 5} more.`}
              </Notice>
            )}
            {failure && (
              <Notice tone="danger" title="That didn’t work">
                {failure}
              </Notice>
            )}
            <FormActions>
              <Button size="3" {...(current ? { variant: 'soft' as const } : {})} disabled={!account || rows.length === 0} loading={run.isPending} onClick={() => void send(true)}>
                {current ? 'Check again' : 'Check the file'}
              </Button>
              {current?.dry_run && !nothingNew && (
                <Button size="3" loading={run.isPending} onClick={() => void save()}>
                  Import
                </Button>
              )}
            </FormActions>
          </Flex>
        </SectionCard>

        {current && account && (
          <>
            {current.dry_run ? (
              nothingNew ? (
                <Notice tone="success" title="Every row is in Nuggets already">
                  There is nothing to import.
                </Notice>
              ) : (
                <Notice title="Nothing is saved yet">Look the rows over, then import them.</Notice>
              )
            ) : (
              <Notice tone="success" title="Imported" actions={<NoticeLink to={`${REPORT}?account=${account.uuid}`}>Open the activity report</NoticeLink>}>
                Compare the report’s shares by source with your statement.
              </Notice>
            )}
            <StatBand label="What the import does">
              <Stat lead label="New" value={current.counts.added} note={<Money amount={current.added_amount} />} />
              <Stat label="In Nuggets already" value={current.counts.matched} note="They get their type and source" />
              <Stat label="Record only" value={current.counts.recorded} note="No money moved" />
              <Stat label="Imported before" value={current.counts.skipped} note="Left as they are" />
            </StatBand>
            <BankRows title="Counted twice" note="An earlier import added these, someone has changed or used them since, and now the bank has them too. Copy what you need to the bank’s transaction, then delete these: the balance stays." rows={current.counted_twice} />
            <BankRows title="Not in the file" note="Transactions of these days that look like contributions but fit no row. They are left as they are." rows={current.unmatched} />
            <TableCard title="Rows of the file" note={counted(rows.length, 'row', 'rows')} minWidth="760px">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Type</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Investment</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Shares</MoneyHeaderCell>
                  <MoneyHeaderCell>Amount</MoneyHeaderCell>
                  <Table.ColumnHeaderCell>Import</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((row, at) => {
                  const outcome = current.rows[at];
                  const source = row.source ? ACTIVITY_SOURCE_INFO[row.source].label : null;
                  const type = activityName(row.kind, null, row.source ? [row.source] : []);
                  return (
                    <TableRow key={at} align="center">
                      <Table.RowHeaderCell className="whitespace-nowrap">{localMediumDate(row.date)}</Table.RowHeaderCell>
                      <Table.Cell>
                        <Flex direction="column">
                          <Text>{type}</Text>
                          {source && source !== type && (
                            <Text color="gray" className="note-text">
                              {source}
                            </Text>
                          )}
                        </Flex>
                      </Table.Cell>
                      <Table.Cell>{row.investment}</Table.Cell>
                      <MoneyCell>{row.shares == null ? '' : sharesText(Number(row.shares))}</MoneyCell>
                      <MoneyCell>
                        <Money amount={row.amount} tone="negative" />
                      </MoneyCell>
                      <Table.Cell>
                        {outcome && (
                          <Flex direction="column" align="start" gap="1">
                            <Badge color={RESULTS[outcome.result].color} variant="soft">
                              {RESULTS[outcome.result].label}
                            </Badge>
                            {outcome.transaction && (
                              <Text color="gray" className="note-text">
                                <Link to={`/transactions/${outcome.transaction.uuid}`}>{localMediumDate(outcome.transaction.date)}</Link>, <Money amount={outcome.transaction.amount} />
                              </Text>
                            )}
                          </Flex>
                        )}
                      </Table.Cell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>
          </>
        )}
        {!file && !failure && (
          <EmptyState
            title="Nothing is saved until you say so"
            description="Choose the account and the file, and check it: you see every row, and whether the bank brought it in already, before anything is imported."
          />
        )}
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default ImportInvestmentActivityPage;
