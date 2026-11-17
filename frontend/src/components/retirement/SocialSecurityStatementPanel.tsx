import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Badge, Box, Button, Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import {
  SS_CREDITS_NEEDED,
  SS_STATEMENT_MAX_BYTES,
  hasWages,
  planBenefitSummary,
  takesSocialSecurityStatement,
  type PlanOfPerson,
  type RetirementModelCashFlow,
  type RetirementModelPerson,
  type RetirementPlanSettings,
  type SocialSecurityStatementAnswer,
  type SsEarningsRecord,
} from '@nuggets/shared';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import Notice from '../Notice';
import ConfirmationDialog from '../ConfirmationDialog';
import FilePickerButton from '../forms/FilePickerButton';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT } from '../templateStyles';
import { useConfirmation } from '../../hooks/useConfirmation';
import {
  useDeleteSocialSecurityStatementMutation,
  useSocialSecurityStatementQuery,
  useUploadSocialSecurityStatementMutation,
} from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { ageOfDay, ageText, mediumDate, percentText } from './retirementText';

const SSA_ACCOUNT_URL = 'https://www.ssa.gov/myaccount/';
const ACCEPT = '.xml,text/xml,application/xml';

/** Where the file comes from, in a sentence or two. */
export const StatementInstructions: React.FC = () => (
  <Text as="p" color="gray" className={SMALL_TEXT}>
    Sign in to my Social Security at{' '}
    <TextLink href={SSA_ACCOUNT_URL} target="_blank" rel="noopener noreferrer">
      ssa.gov/myaccount
    </TextLink>
    , open Your Social Security Statement and choose “Download Statement Data as an XML file”. Upload that file here (not the PDF). The plan keeps the
    statement’s date, estimates and earnings by year; not the name on it, and not the file.
  </Text>
);

interface PanelProps {
  person: RetirementModelPerson;
  people: readonly RetirementModelPerson[];
  /** The model's start: the figures in effect then. */
  startDate: string;
  today: string;
  /** The plan's cash flows: part-time pay on the record, and who works (retirementWork.ts), as the projection reads them. */
  cashFlows?: readonly RetirementModelCashFlow[];
  /** The plan's settings: a part-time flow's growth, as the engine pays it. */
  settings?: RetirementPlanSettings;
}

/**
 * The plan's earnings record, read off the statement answer itself (as the server's model builds
 * it: posted Social Security earnings, the unposted years), so the panel doesn't wait on the plan's
 * model to catch up after an upload. Null with no posted year: nothing to work from.
 */
function recordOfStatement(statement: SocialSecurityStatementAnswer): SsEarningsRecord | null {
  const posted = statement.earnings.filter((e) => e.fica !== null);
  if (posted.length === 0) return null;
  return {
    statement_date: statement.statement_date,
    earnings: posted.map((e) => ({ year: e.year, cents: Math.round(Number(e.fica) * 100) })),
    fra_estimate_cents: statement.full_retirement_estimate === null ? null : Math.round(Number(statement.full_retirement_estimate) * 100),
    unposted_years: statement.earnings.filter((e) => e.fica === null).map((e) => e.year),
  };
}

/** The earnings table behind "Show earnings": the posted years, then the ones the plan has them earn. */
const EarningsTable: React.FC<{ statement: SocialSecurityStatementAnswer; person: RetirementModelPerson; planOf: PlanOfPerson }> = ({ statement, person, planOf }) => {
  const computation = planBenefitSummary(planOf, person).computation;
  const posted = new Map(statement.earnings.map((e) => [e.year, e]));
  const lastPosted = statement.earnings.filter((e) => e.fica !== null).reduce((latest, e) => Math.max(latest, e.year), 0);
  const rows = new Map<number, { fica: string | number | null; medicare: string | null; counted: boolean; planned: boolean }>();
  for (const e of statement.earnings) rows.set(e.year, { fica: e.fica, medicare: e.medicare, counted: false, planned: false });
  for (const y of computation?.years ?? []) {
    const row = rows.get(y.year);
    if (row) row.counted = y.counted;
    else if (y.year > lastPosted) rows.set(y.year, { fica: centsToAmount(y.earnings_cents), medicare: null, counted: y.counted, planned: true });
  }
  const years = [...rows.entries()].sort(([a], [b]) => b - a);
  return (
    <Box mt="2">
      <Table.Root size="1" variant="ghost">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell justify="end">Social Security</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell justify="end">Medicare</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>In the 35</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {years.map(([year, row]) => (
            <Table.Row key={year}>
              <Table.RowHeaderCell>
                {year} {row.planned && <Badge color="gray">Planned</Badge>}
                {!row.planned && row.fica === null && posted.has(year) && <Badge color="gray">Not posted</Badge>}
              </Table.RowHeaderCell>
              <Table.Cell justify="end">{row.fica === null ? '—' : <Money amount={row.fica} />}</Table.Cell>
              <Table.Cell justify="end">{row.medicare === null ? '—' : <Money amount={row.medicare} />}</Table.Cell>
              <Table.Cell>{row.counted ? 'Yes' : ''}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
      <Text as="p" color="gray" className={SMALL_TEXT} mt="2">
        The benefit counts the highest 35 years, each indexed to wage growth to the year they turn 60. Planned years are this plan’s salary to its
        retirement age (with its raises), up to the year’s taxable maximum. For someone not working, a recent year not posted yet counts as their
        latest posted year’s earnings.
      </Text>
    </Box>
  );
};

/**
 * An adult's SSA Statement on the People tab: add it (with where to download it), then what it
 * says and what the plan makes of it: the statement's estimate at full retirement age, our
 * computation of that estimate (so the method can be checked), and the benefit this plan uses at its
 * retirement age; the earnings by year; replace and remove.
 */
const SocialSecurityStatementPanel: React.FC<PanelProps> = ({ person, people, startDate, today, cashFlows, settings }) => {
  const eligible = takesSocialSecurityStatement(person.relationship);
  const query = useSocialSecurityStatementQuery(person.uuid, eligible);
  const upload = useUploadSocialSecurityStatementMutation();
  const remove = useDeleteSocialSecurityStatementMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [showEarnings, setShowEarnings] = useState(false);
  if (!eligible) return null;
  const statement = query.data?.statement ?? null;

  const onFiles = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    if (file.size > SS_STATEMENT_MAX_BYTES) {
      toast.error('That file is too large for a Statement data file (about 10 KB). Choose the XML file from my Social Security.');
      return;
    }
    try {
      await upload.mutateAsync({ personUuid: person.uuid, file });
      toast.success(`${person.name}’s Social Security statement added`);
    } catch (err) {
      logger.error({ err, code: errorCode(err) }, 'Failed to upload a Social Security statement');
      toast.error(apiErrorMessage(err, 'Couldn’t read the statement'));
    }
  };

  const removeStatement = async () => {
    const confirmed = await confirmAsync({
      title: `Remove ${person.name}’s Social Security statement?`,
      message: 'The plan goes back to the benefit typed in their plan settings (none if it is empty).',
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(person.uuid);
      toast.success('Statement removed');
    } catch (err) {
      logger.error({ err, code: errorCode(err) }, 'Failed to remove a Social Security statement');
      toast.error(apiErrorMessage(err, 'Couldn’t remove it'));
    }
  };

  const picker = (label: string, variant: 'soft' | 'ghost' = 'soft') => (
    <FilePickerButton accept={ACCEPT} onFiles={(files) => void onFiles(files)} loading={upload.isPending} size="1" variant={variant}>
      {label}
    </FilePickerButton>
  );

  const removeButton = (
    <Button size="1" variant="ghost" color="red" onClick={() => void removeStatement()} aria-label={`Remove ${person.name}’s Social Security statement`}>
      Remove
    </Button>
  );

  const record = statement ? recordOfStatement(statement) : null;

  // A statement with no posted earnings (estimates only, or nothing posted yet): nothing to compute from.
  if (statement && !record) {
    return (
      <Box mt="4">
        <Text as="p" weight="bold" size="2">
          Social Security statement
        </Text>
        <Notice tone="warn" title="No earnings on this statement">
          The statement from {mediumDate(statement.statement_date)} has no posted earnings, so the plan can’t work out a benefit from it
          {person.ss_benefit_at_fra_cents === null
            ? `, and none is typed in ${person.name}’s plan settings: the plan pays them no benefit on their own record.`
            : ` and uses the benefit typed in ${person.name}’s plan settings.`}
          {statement.full_retirement_estimate !== null && (
            <>
              {' '}
              SSA’s estimate at full retirement age on it is <Money amount={statement.full_retirement_estimate} />.
            </>
          )}
        </Notice>
        <Flex gap="3" mt="2" align="center">
          {picker('Replace', 'ghost')}
          {removeButton}
        </Flex>
        <ConfirmationDialog {...dialogProps} isLoading={remove.isPending} />
      </Box>
    );
  }

  if (!statement || !record) {
    const spouse = person.relationship === 'spouse' ? people.find((p) => p.in_plan && p.relationship === 'self') : person.relationship === 'self' ? people.find((p) => p.in_plan && p.relationship === 'spouse') : undefined;
    const spouseHasRecord = spouse !== undefined && (spouse.ss_earnings != null || (spouse.ss_benefit_at_fra_cents ?? 0) > 0);
    return (
      <Box mt="4">
        <Text as="p" weight="bold" size="2">
          Social Security statement
        </Text>
        <Text as="p" size="2" mb="1">
          Add {person.name}’s statement and the plan works the benefit out from their earnings record, so a plan that stops work early pays the smaller
          benefit it would.
        </Text>
        <StatementInstructions />
        {spouse && spouseHasRecord && person.ss_benefit_at_fra_cents === null && (
          <Text as="p" color="gray" className={SMALL_TEXT} mt="1">
            Without a statement or a benefit of their own, the plan gives {person.name} the spousal benefit on {spouse.name}’s record.
          </Text>
        )}
        <Flex mt="2">{query.isLoading ? null : picker('Add your Social Security statement')}</Flex>
      </Box>
    );
  }

  // The record as the statement has it (the model's may not have caught up after an upload).
  const withRecord: RetirementModelPerson = { ...person, ss_earnings: record };
  // As the projection reads it: their part-time pay on the record, none more for one who doesn't work.
  const planOf: PlanOfPerson = { people: people.map((p) => (p.uuid === person.uuid ? withRecord : p)), start_date: startDate, cash_flows: cashFlows ? [...cashFlows] : [], ...(settings && { settings }) };
  const summary = planBenefitSummary(planOf, withRecord);
  const computation = summary.computation;
  const age = ageOfDay(statement.statement_date, today);
  const ssa = statement.full_retirement_estimate;
  const ours = statement.computed.statement_assumption_benefit;
  const planned = summary.benefit_at_fra_cents ?? 0;
  // A person the plan pays no wages doesn't stop work: they don't work again (retirementWork.ts).
  const retires = hasWages(planOf, person) ? person.retirement_age_months : null;
  // Credits with the work in this plan, and those already posted.
  const credits = computation?.credits ?? statement.computed.credits;
  const posted = statement.computed.credits;
  return (
    <Box mt="4">
      <Flex justify="between" align="center" gap="2" wrap="wrap">
        <Text as="p" weight="bold" size="2">
          Social Security statement
        </Text>
        <Flex gap="3" align="center">
          {picker('Replace', 'ghost')}
          {removeButton}
        </Flex>
      </Flex>
      <Flex direction="column" gap="2" mt="2">
        {statement.stale && (
          <Notice tone="warn" title="Time for a new statement">
            This statement is {age.text}: SSA has posted more earnings since. Download a new one and replace it.
          </Notice>
        )}
        {statement.birth_date_matches === false && (
          <Notice tone="warn" title="The birth dates differ">
            The statement’s date of birth ({statement.birth_date ? mediumDate(statement.birth_date) : 'none'}) isn’t {person.name}’s here (
            {mediumDate(person.birth_date)}). The plan uses the one here: check which is right.
          </Notice>
        )}
        {statement.computed.differs && (
          <Notice tone="warn" title="Our calculation differs from SSA’s">
            Worked out the statement’s way, the earnings give <Money amount={ours} />, {percentText(Math.abs(statement.computed.difference_percent ?? 0))}{' '}
            from SSA’s <Money amount={ssa ?? '0'} />. Rules this plan doesn’t model may apply (a pension from work without Social Security, a
            disability); the plan uses our calculation.
          </Notice>
        )}
        {computation && !computation.insured && (
          <Notice tone="warn" title={`Fewer than ${SS_CREDITS_NEEDED} credits`}>
            With the work in this plan {person.name} has {computation.credits} of the {SS_CREDITS_NEEDED} credits a benefit of their own needs, so the plan pays
            them none on their own record.
          </Notice>
        )}
      </Flex>
      <KeyValueList density="compact">
        <KeyValueRow label="Statement" value={mediumDate(statement.statement_date)} note={age.text} />
        <KeyValueRow
          label="SSA’s estimate at full retirement age"
          value={ssa === null ? 'None' : <Money amount={ssa} />}
          note="It assumes they keep earning about their latest year’s pay until then."
        />
        <KeyValueRow
          label="Our calculation of the statement"
          value={<Money amount={ours} />}
          note={ssa === null ? 'The same assumption, by the benefit formula.' : `The same assumption, by the benefit formula: ${statement.computed.differs ? 'it differs' : 'it agrees'} with SSA’s.`}
        />
        <KeyValueRow
          label="Credits"
          value={credits >= SS_CREDITS_NEEDED ? String(credits) : `${credits} of ${SS_CREDITS_NEEDED} needed`}
          note={
            credits >= SS_CREDITS_NEEDED
              ? `${SS_CREDITS_NEEDED} needed; ${posted} posted${credits > posted ? ', the rest from the work in this plan' : ''}.`
              : `${posted} posted${credits > posted ? `, ${credits - posted} more from the work in this plan` : ''}.`
          }
        />
        <KeyValueRow
          label="This plan’s benefit at full retirement age"
          value={<Money amount={centsToAmount(planned)} />}
          total
          note={
            <>
              {retires === null ? `If ${person.name} doesn’t work again: ` : `If ${person.name} stops work at ${ageText(retires)}: `}
              <Money amount={centsToAmount(planned)} /> a month at full retirement age
              {ssa !== null && (
                <>
                  , instead of <Money amount={ssa} /> on the statement
                </>
              )}
              . Scenarios that change the retirement age or the salary change it too.
            </>
          }
        />
      </KeyValueList>
      <Flex mt="2">
        <Button size="1" variant="ghost" onClick={() => setShowEarnings((shown) => !shown)} aria-expanded={showEarnings}>
          {showEarnings ? 'Hide earnings' : 'Show earnings'}
        </Button>
      </Flex>
      {showEarnings && <EarningsTable statement={statement} person={withRecord} planOf={planOf} />}
      <ConfirmationDialog {...dialogProps} isLoading={remove.isPending} />
    </Box>
  );
};

export default SocialSecurityStatementPanel;
