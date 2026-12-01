import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Button, Flex, Table, Text } from '@radix-ui/themes';
import { Lock, Unlock } from 'lucide-react';
import toast from 'react-hot-toast';
import type { PayYearCheck, PayYearEmployer, PayYearRow, PayYearRowChange, PayYearSummary } from '@nuggets/shared';
import { useClosePayYearMutation, usePayYearQuery, useReopenPayYearMutation } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { useAuth } from '../contexts/AuthContext';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import {
  checkChanges,
  checkText,
  closedText,
  isPayYear,
  openIssues,
  orderedChecks,
  payLabel,
  paySourceWords,
  yearPaychecksPath,
  yearW2sPath,
  type PayYearCheckChange,
} from '../utils/payYears';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import SectionCard from '../components/SectionCard';
import AttentionList, { type AttentionItem } from '../components/AttentionList';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YEAR = /^\d{4}$/;
/** How many open checks the close's dialog lists before it says how many more there are. */
const DIALOG_CHECKS = 8;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// What a check is about, for its row's name, and what its W-2 side is compared with. A kind
// missing here (a new one) reads by its employer and its own message.
const CHECK_TITLES: Readonly<Record<string, string>> = {
  missing_w2: 'No W-2 on file',
  ssa_medicare_earnings: 'Social Security statement',
  w2_without_medicare_wages: 'No Medicare wages on the W-2',
};
const COMPARED_WITH: Readonly<Record<string, string>> = {
  ssa_medicare_earnings: 'Social Security statement',
  box_difference: 'paystubs',
  w2_without_medicare_wages: 'paystubs’ gross pay',
};

/** A check's row name: its employer and what it is about ("Acme Corp · Box 2, federal income tax"). */
function checkTitle(check: PayYearCheck, rows: ReadonlyMap<string, string>): string {
  const about = (check.row_key !== null ? rows.get(check.row_key) : undefined) ?? CHECK_TITLES[check.kind];
  return [check.employer?.name, about].filter(Boolean).join(' · ') || 'This year';
}

/** Under a check's message: its two sides, where it has them ("W-2s $90,000.00 · Social Security statement $88,000.00"). */
function checkFigures(check: PayYearCheck): string | null {
  if (check.w2_amount === null || check.compared_amount === null) return null;
  return `W-2s ${ledgerMoney(check.w2_amount)} · ${COMPARED_WITH[check.kind] ?? 'compared with'} ${ledgerMoney(check.compared_amount)}`;
}

/** A check's outcome, at the close or now: whether its two sides agree. */
const outcome = (check: PayYearCheck, when: 'then' | 'now') => (check.ok ? (when === 'then' ? 'agreed' : 'agrees') : when === 'then' ? 'differed' : 'differs');

/** A check's figures in brackets, where it has them: " (W-2s $90,000.00 · Social Security statement $88,000.00)". */
const figuresAside = (check: PayYearCheck): string => {
  const figures = checkFigures(check);
  return figures ? ` (${figures})` : '';
};

/** A check that stands otherwise since the close, in words: how it stood at the close, and how it stands now. */
function checkChangeText({ saved, now }: PayYearCheckChange): string {
  const check = now ?? saved;
  if (check === null) return '';
  // A check about a row is said by the row's change (checkChanges leaves it out): its title needs no row labels.
  const what = checkTitle(check, new Map());
  if (saved === null) {
    const figures = checkFigures(check);
    return `${what}: new since the close. ${check.message}${figures ? ` ${figures}.` : ''}`;
  }
  if (now === null) return `${what}: gone since the close${figuresAside(check)}.`;
  return `${what}: ${outcome(saved, 'then')} at the close${figuresAside(saved)}; ${outcome(now, 'now')} now${figuresAside(now)}.`;
}

/** A row's figures as a sentence: "W-2 $90,000.00, paystubs $88,000.00". */
const figuresText = (figures: NonNullable<PayYearRowChange['saved']>) =>
  `${figures.w2_amount === null ? 'no W-2' : `W-2 ${ledgerMoney(figures.w2_amount)}`}, paystubs ${ledgerMoney(figures.stub_amount)}`;

/** A row changed since the close, in words: what it was at the close, and what it is now. */
function changeText(change: PayYearRowChange): string {
  const what = `${change.employer.name} · ${change.label}`;
  if (change.saved === null && change.now !== null) return `${what}: new since the close (${figuresText(change.now)} now).`;
  if (change.now === null && change.saved !== null) return `${what}: gone since the close (${figuresText(change.saved)} at the close).`;
  if (change.saved === null || change.now === null) return `${what}.`;
  return `${what}: ${figuresText(change.saved)} at the close; ${figuresText(change.now)} now.`;
}

/** The row's note, with box 3's wage base when its stubs' figure was cut to it. */
function rowNote(row: PayYearRow): string | null {
  const cap = row.capped_at !== null ? `Wage base ${ledgerMoney(row.capped_at)}.` : null;
  return [row.note, cap].filter(Boolean).join(' ') || null;
}

/** W-2 minus stubs: a dash without a W-2, amber where the two differ. */
const DifferenceCell: React.FC<{ difference: number | null }> = ({ difference }) => {
  if (difference === null) return <Text color="gray">—</Text>;
  if (difference === 0) return <Money amount={0} />;
  return (
    <Text color="amber" weight="bold" data-differs="">
      <Money amount={difference} plusSign />
    </Text>
  );
};

/** One employer's comparison: its pay and where it comes from, then each box's W-2 figure beside the stubs'. */
const EmployerTable: React.FC<{ employer: PayYearEmployer; personUuid: string; year: number }> = ({ employer, personUuid, year }) => (
  <TableCard
    title={employer.employer.name}
    description={
      <>
        Pay <Money amount={employer.pay} /> {paySourceWords(employer.pay_source)} · Paystubs’ gross pay{' '}
        {employer.stub_gross_pay === null ? 'none on file' : <Money amount={employer.stub_gross_pay} />} · {plural(employer.paycheck_count, 'paycheck', 'paychecks')} ·{' '}
        {plural(employer.w2_count, 'W-2', 'W-2s')}
      </>
    }
    actions={
      <Flex gap="3" wrap="wrap">
        <Button size="1" variant="ghost" asChild>
          <Link to={yearPaychecksPath(personUuid, year, employer.employer.uuid)} aria-label={`${employer.employer.name}’s ${year} paychecks`}>
            Paychecks
          </Link>
        </Button>
        <Button size="1" variant="ghost" asChild>
          <Link to={yearW2sPath(personUuid, year, employer.employer.uuid)} aria-label={`${employer.employer.name}’s ${year} W-2s`}>
            W-2s
          </Link>
        </Button>
      </Flex>
    }
    empty={employer.rows.length === 0 ? <EmptyState bare level="none" title="Nothing to compare" description="Every box is zero on both sides." /> : undefined}
  >
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeaderCell>Box</Table.ColumnHeaderCell>
        <MoneyHeaderCell>W-2</MoneyHeaderCell>
        <MoneyHeaderCell>Paystubs</MoneyHeaderCell>
        <MoneyHeaderCell>Not on file</MoneyHeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {employer.rows.map((row) => {
        const note = rowNote(row);
        return (
          <TableRow key={row.key}>
            <Table.RowHeaderCell>
              <Flex direction="column">
                <Text size="2">{row.label}</Text>
                {note && (
                  <Text color="gray" weight="regular" className="note-text">
                    {note}
                  </Text>
                )}
              </Flex>
            </Table.RowHeaderCell>
            <MoneyCell>{row.w2_amount === null ? <Text color="gray">No W-2</Text> : <Money amount={row.w2_amount} />}</MoneyCell>
            <MoneyCell>
              <Money amount={row.stub_amount} />
            </MoneyCell>
            <MoneyCell>
              <DifferenceCell difference={row.difference} />
            </MoneyCell>
          </TableRow>
        );
      })}
    </Table.Body>
  </TableCard>
);

/**
 * The checks: what a close waits for (only the year's end) first, as notices when it isn't met;
 * then the others, each a row that leads where it can be looked into, what they found before what
 * agrees. Every check reads by its own `ok`, `blocks_close` and message, so a kind this page
 * doesn't know shows as well.
 */
const ChecksCard: React.FC<{ summary: PayYearSummary; changedSince: boolean }> = ({ summary, changedSince }) => {
  const person = summary.person.uuid;
  const year = summary.tax_year;
  const open = summary.status === 'open';
  const rowLabels = new Map(summary.employers.flatMap((employer) => employer.rows.map((row) => [row.key, row.label] as const)));
  const linkOf = (check: PayYearCheck): string => {
    if (check.kind === 'ssa_medicare_earnings') return '/retirement?tab=social-security';
    // Add the missing W-2: for this person, this year and this employer.
    if (check.kind === 'missing_w2' && open) {
      return `/paychecks/w2s/new?${new URLSearchParams({ person, year: String(year), ...(check.employer ? { employer: check.employer.uuid } : {}) }).toString()}`;
    }
    if (check.row_key !== null) return yearPaychecksPath(person, year, check.employer?.uuid);
    return yearW2sPath(person, year, check.employer?.uuid);
  };
  // What stops a close (the year not over): each in a notice of its own, before the rest.
  const blockers = summary.checks.filter((check) => check.blocks_close && !check.ok).map(checkText);
  if (open && !summary.year_ended && blockers.length === 0) blockers.push(`${year} can be closed once it has ended, after 31 December.`);
  const items = orderedChecks(summary.checks.filter((check) => !check.blocks_close)).map((check, at): AttentionItem => {
    const figures = checkFigures(check);
    const item: AttentionItem = {
      key: `${check.kind}-${check.employer?.uuid ?? ''}-${check.row_key ?? ''}-${at}`,
      to: linkOf(check),
      tone: check.ok ? 'green' : 'amber',
      label: checkTitle(check, rowLabels),
      detail: figures ? `${check.message} ${figures}.` : check.message,
    };
    if (check.difference !== null && check.difference !== 0) {
      item.value = ledgerMoney(check.difference, { plusSign: true });
      item.valueTone = check.ok ? 'gray' : 'amber';
    }
    return item;
  });
  let description = 'Closing waits only for the year to end. The rest are for you to look into: each leads where it can be fixed.';
  if (!open) {
    description = summary.statement_unreadable
      ? 'As they stand today: the ones saved at the close couldn’t be read.'
      : `As they stood when the year was closed.${changedSince ? ' The notice above says which stand otherwise today.' : ''}`;
  }
  // With nothing found: what there was to compare.
  let emptyText = 'Nothing to look into: the W-2s and the paystubs on file agree.';
  if (summary.paycheck_count === 0) {
    emptyText = summary.w2_count === 0 ? 'Nothing to look into: nothing is on file for the year.' : 'Nothing to look into: there are no paystubs on file to compare the W-2s with.';
  }
  return (
    <SectionCard label="Checks" description={description}>
      {blockers.length > 0 && (
        <Flex direction="column" gap="3" px="20px" pt="4">
          {blockers.map((text) => (
            <Notice key={text} tone="warn" title="Not ready to close">
              {text}
            </Notice>
          ))}
        </Flex>
      )}
      <AttentionList label={`${year} checks`} items={items} emptyText={emptyText} />
    </SectionCard>
  );
};

/**
 * One household person's pay year, /paychecks/pay-years/:personUuid/:year: the year's pay
 * ("Wages (W-2 box 5)" where a W-2 is on file, else the paystubs' gross pay), each employer's
 * W-2 figures beside what its paystubs make of them, and the checks. Any member closes a year that
 * has ended, which saves its figures and makes its paychecks and W-2s read-only; a ledger admin
 * reopens it. A closed year shows the figures saved at its close, and what differs today: the
 * rows, and the checks that stand otherwise (the Social Security statement changed since, say);
 * one whose saved figures couldn't be read shows today's, and says so.
 */
const PayYearPage: React.FC = () => {
  const { personUuid = '', year: yearParam = '' } = useParams<{ personUuid: string; year: string }>();
  const valid = UUID.test(personUuid) && YEAR.test(yearParam) && isPayYear(Number(yearParam));
  const year = valid ? Number(yearParam) : undefined;
  // The page says itself when the year didn't load or isn't there: no toast as well.
  const query = usePayYearQuery(valid ? personUuid : undefined, year, { meta: { suppressErrorToast: true } });
  const summary = query.data;
  const { tenantRole, orgRole, isDeploymentAdmin } = useAuth();
  // Reopening is the ledger's admins' (the route's requireTenantAdmin): its own, its organization's and the deployment's.
  const mayReopen = tenantRole === 'admin' || orgRole === 'admin' || isDeploymentAdmin;
  const closeMutation = useClosePayYearMutation();
  const reopenMutation = useReopenPayYearMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  useBreadcrumb([{ label: 'Pay years', to: '/paychecks/pay-years' }]);

  const notFound = (
    <PageContainer>
      <PageHeader eyebrow="Ledger · Pay years" title="Pay year not found" backPath="/paychecks/pay-years" backLabel="Back to pay years" />
      <EmptyState
        title="Pay year not found"
        description={valid ? 'This person isn’t in the household any more.' : 'A pay year is a household person’s year, from 1970 to 2100.'}
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/paychecks/pay-years">Back to pay years</Link>
          </Button>
        }
      />
    </PageContainer>
  );

  if (!valid) return notFound;
  if (query.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading pay year…" />
      </PageContainer>
    );
  }
  if (query.isError && errorStatus(query.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this pay year"
        message={apiErrorMessage(query.error, 'The pay year didn’t load. Try again in a moment.')}
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!summary) return notFound;

  const name = summary.person.name;
  const taxYear = summary.tax_year;
  const closed = summary.status === 'closed';
  const issues = openIssues(summary.checks);
  const changes = summary.since_close?.rows ?? [];
  // Today's checks beside the saved ones: those that stand otherwise (a row's are in its change).
  const checksChanged = summary.since_close ? checkChanges(summary.checks, summary.since_close.checks) : [];

  const close = async () => {
    const listed = issues.slice(0, DIALOG_CHECKS).map(checkText);
    const more = issues.length - listed.length;
    const confirmed = await confirmAsync({
      title: `Close ${taxYear} for ${name}?`,
      message:
        `Closing ${taxYear} saves its figures as they are and locks ${name}’s ${taxYear} paychecks and W-2s: they can’t be changed until a ledger admin reopens the year.` +
        (issues.length > 0 ? ` ${issues.length === 1 ? 'This check is' : `These ${issues.length} checks are`} still open:` : ' Every check agrees.'),
      details: more > 0 ? [...listed, `And ${plural(more, 'more check', 'more checks')}`] : listed,
      confirmText: `Close ${taxYear}`,
      cancelText: 'Not yet',
      variant: 'warning',
      icon: <Lock size={24} />,
    });
    if (!confirmed) return;
    try {
      await closeMutation.mutateAsync({ personUuid: summary.person.uuid, year: taxYear });
      toast.success(`${taxYear} closed for ${name}`);
    } catch (error) {
      logger.error({ err: error, taxYear }, 'Failed to close pay year');
      toast.error(apiErrorMessage(error, 'Failed to close the pay year'));
    }
  };

  const reopen = async () => {
    const confirmed = await confirmAsync({
      title: `Reopen ${taxYear} for ${name}?`,
      message: `${name}’s ${taxYear} paychecks and W-2s can be changed again, and the figures saved at its close are let go. Close it again when you are done: its figures are saved anew.`,
      confirmText: `Reopen ${taxYear}`,
      cancelText: 'Keep it closed',
      variant: 'warning',
      icon: <Unlock size={24} />,
    });
    if (!confirmed) return;
    try {
      await reopenMutation.mutateAsync({ personUuid: summary.person.uuid, year: taxYear });
      toast.success(`${taxYear} reopened for ${name}`);
    } catch (error) {
      logger.error({ err: error, taxYear }, 'Failed to reopen pay year');
      toast.error(apiErrorMessage(error, 'Failed to reopen the pay year'));
    }
  };

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Pay year')}
        title={`${name}, ${taxYear}`}
        subtitle={closed ? closedText(summary.closed_at, summary.closed_by_name) : 'Open: its paychecks and W-2s can change.'}
        badge={
          closed ? (
            <Badge color="gray" variant="soft">
              <Lock size={12} aria-hidden="true" />
              Closed
            </Badge>
          ) : (
            <Badge color="green" variant="soft">
              Open
            </Badge>
          )
        }
        backPath="/paychecks/pay-years"
        backLabel="Back to pay years"
        actions={
          <>
            {summary.can_close && (
              <Button size="3" onClick={() => void close()} loading={closeMutation.isPending}>
                <Lock size={16} aria-hidden="true" />
                Close {taxYear}
              </Button>
            )}
            {closed && mayReopen && (
              <Button size="3" variant="soft" color="gray" onClick={() => void reopen()} loading={reopenMutation.isPending}>
                <Unlock size={16} aria-hidden="true" />
                Reopen {taxYear}
              </Button>
            )}
          </>
        }
      />
      <PageStack>
        {closed && (
          <Notice tone="info" title={`${taxYear} is closed for ${name}`}>
            {summary.statement_unreadable ? 'Its paychecks and W-2s can’t be changed.' : 'Its paychecks and W-2s can’t be changed, and these are its figures as saved at the close.'}{' '}
            {mayReopen ? 'Reopen it to change them.' : 'A ledger admin can reopen it.'}
          </Notice>
        )}
        {closed && summary.statement_unreadable && (
          <Notice tone="warn" title="The figures saved at the close couldn’t be read">
            These are today’s figures instead.{' '}
            {mayReopen ? 'Reopen the year and close it again to save them anew.' : 'A ledger admin can reopen the year and close it again to save them anew.'}
          </Notice>
        )}
        {(changes.length > 0 || checksChanged.length > 0) && (
          <Notice tone="warn" title="Since this year was closed, these figures changed:">
            {changes.map((change) => (
              <Text as="span" key={`${change.employer.uuid}-${change.key}`} className="block">
                {changeText(change)}
              </Text>
            ))}
            {checksChanged.map((change) => {
              const check = change.now ?? change.saved;
              return (
                <Text as="span" key={`check-${check?.kind ?? ''}-${check?.employer?.uuid ?? ''}`} className="block">
                  {checkChangeText(change)}
                </Text>
              );
            })}
            <Text as="span" className="block">
              A paycheck category’s kind or tax treatment may have changed, a merge may have moved line items, or the Social Security statement may have changed.
              The figures on this page are the ones saved at the close; reopen the year and close it again to save today’s.
            </Text>
          </Notice>
        )}

        <StatBand label={`${name}’s ${taxYear} pay`}>
          <Stat lead label={payLabel(summary.pay_source)} value={<Money amount={summary.pay} />} note={paySourceWords(summary.pay_source)} />
          <Stat
            label="Paystubs’ gross pay"
            value={summary.stub_gross_pay === null ? 'None' : <Money amount={summary.stub_gross_pay} />}
            note={summary.stub_gross_pay === null ? 'No paystubs on file' : 'The paystubs on file'}
          />
          <Stat label="W-2s" value={summary.w2_count} note={`On file for ${taxYear}`} to={yearW2sPath(summary.person.uuid, taxYear)} />
          <Stat label="Paychecks" value={summary.paycheck_count} note={`Paid in ${taxYear}`} to={yearPaychecksPath(summary.person.uuid, taxYear)} />
        </StatBand>

        <ChecksCard summary={summary} changedSince={checksChanged.length > 0} />

        {summary.employers.length === 0 ? (
          <EmptyState title={`Nothing on file for ${taxYear}`} description={`${name} has no paychecks paid in ${taxYear} and no W-2 for it.`} />
        ) : (
          <>
            <Text as="p" size="2" color="gray">
              Each employer’s W-2 figures beside what its paystubs on file make of them. Not on file is the W-2’s figure less the paystubs’: above zero, the W-2 reports
              more than the stubs on file (a paystub may be missing); below zero, the stubs have more.
            </Text>
            {summary.employers.map((employer) => (
              <EmployerTable key={employer.employer.uuid} employer={employer} personUuid={summary.person.uuid} year={taxYear} />
            ))}
          </>
        )}
      </PageStack>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default PayYearPage;
