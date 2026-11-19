import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Badge, Box, Flex, Link, Link as TextLink, Table, Text } from '@radix-ui/themes';
import SectionCard from '../SectionCard';
import InfoPopover from '../InfoPopover';
import { TONE_TEXT } from '../displayTones';
import {
  SS_CREDITS_NEEDED,
  SS_STATEMENT_MAX_BYTES,
  SS_STATEMENT_STALE_DAYS,
  fullRetirementAgeMonths,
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
import Notice, { NoticeLink } from '../Notice';
import PersonAvatar from './PersonAvatar';
import ConfirmationDialog from '../ConfirmationDialog';
import FilePickerButton from '../forms/FilePickerButton';
import { Money } from '../LedgerMoneyFormat';
import { SMALL_TEXT } from '../templateStyles';
import { useConfirmation } from '../../hooks/useConfirmation';
import {
  useDeleteSocialSecurityStatementMutation,
  useHouseholdName,
  useSocialSecurityStatementQuery,
  useUploadSocialSecurityStatementMutation,
} from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { ageOfDay, ageText, mediumDate, percentText } from './retirementText';

const SSA_ACCOUNT_URL = 'https://www.ssa.gov/myaccount/';
const ACCEPT = '.xml,text/xml,application/xml';

/** Where the file comes from: three steps. */
export const StatementInstructions: React.FC = () => (
  <Box asChild pl="5" m="0">
    <ol className="list-decimal">
      <li>
        <Text size="2">
          Sign in to <strong>my Social Security</strong> at{' '}
          <TextLink href={SSA_ACCOUNT_URL} target="_blank" rel="noopener noreferrer">
            ssa.gov/myaccount
          </TextLink>
          .
        </Text>
      </li>
      <li>
        <Text size="2">Open Your Social Security Statement and download it as a data file (.xml, not the PDF).</Text>
      </li>
      <li>
        <Text size="2">Upload it here. Nuggets reads the earnings record and checks SSA’s estimate; it keeps the date, the estimates and the earnings, not the name on it or the file.</Text>
      </li>
    </ol>
  </Box>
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
 * An adult's Social Security card on the Social Security tab: their SSA Statement (date and age,
 * amber when it is over a year old), SSA's estimate against our calculation of it, the earnings
 * posted and the credits, and the benefit this plan uses; Upload new, Remove and the earnings by
 * year. With no statement: what the plan uses instead, and the three steps to get one.
 */
const SocialSecurityStatementPanel: React.FC<PanelProps & { actions?: React.ReactNode; index?: number }> = ({ person, people, startDate, today, cashFlows, settings, actions, index = 0 }) => {
  const fullName = useHouseholdName()(person.uuid, person.name);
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

  const picker = (label: string, variant: 'solid' | 'outline' = 'outline') => (
    <FilePickerButton accept={ACCEPT} onFiles={(files) => void onFiles(files)} loading={upload.isPending} size="2" variant={variant}>
      {label}
    </FilePickerButton>
  );

  const removeButton = (
    <Link asChild size="2" weight="bold" underline="always" color="red">
      <button type="button" className="cursor-pointer" onClick={() => void removeStatement()} aria-label={`Remove ${person.name}’s Social Security statement`}>
        Remove
      </button>
    </Link>
  );

  const record = statement ? recordOfStatement(statement) : null;
  const age = statement ? ageOfDay(statement.statement_date, today) : null;
  const old = statement !== null && statement.age_days > SS_STATEMENT_STALE_DAYS;
  const card = (description: React.ReactNode, aside: React.ReactNode, children: React.ReactNode) => (
    <SectionCard
      leading={<PersonAvatar name={fullName} index={index} />}
      title={fullName}
      description={description}
      aside={aside}
      padded
      {...(actions ? { footer: <Flex gap="4" align="center" wrap="wrap">{actions}</Flex> } : {})}
    >
      {children}
      <ConfirmationDialog {...dialogProps} isLoading={remove.isPending} />
    </SectionCard>
  );

  if (query.isLoading) return card('Loading the statement…', null, null);

  // A statement with no posted earnings (estimates only, or nothing posted yet): nothing to compute from.
  if (statement && !record) {
    return card(
      <span className={old ? TONE_TEXT.amber : undefined}>Statement of {mediumDate(statement.statement_date)} · {age?.text}</span>,
      <Flex gap="3" align="center">
        {removeButton}
        {picker('Upload new')}
      </Flex>,
      <Notice tone="warn" title="No earnings on this statement">
        The statement has no posted earnings, so the plan can’t work out a benefit from it
        {person.ss_benefit_at_fra_cents === null
          ? `, and none is typed in ${person.name}’s Social Security choices: the plan pays them no benefit on their own record.`
          : ` and uses the benefit typed in ${person.name}’s Social Security choices.`}
        {statement.full_retirement_estimate !== null && (
          <>
            {' '}
            SSA’s estimate at full retirement age on it is <Money amount={statement.full_retirement_estimate} />.
          </>
        )}
      </Notice>,
    );
  }

  if (!statement || !record) {
    const spouse = person.relationship === 'spouse' ? people.find((p) => p.in_plan && p.relationship === 'self') : person.relationship === 'self' ? people.find((p) => p.in_plan && p.relationship === 'spouse') : undefined;
    const spouseHasRecord = spouse !== undefined && (spouse.ss_earnings != null || (spouse.ss_benefit_at_fra_cents ?? 0) > 0);
    const typed = person.ss_benefit_at_fra_cents;
    return card(
      <span className={TONE_TEXT.amber}>No statement</span>,
      picker('Upload a statement', 'solid'),
      <Flex direction="column" gap="3">
        <Text as="p" size="2">
          No statement yet. Until there is one, the plan uses{' '}
          {typed !== null ? (
            <>
              <strong>
                the benefit typed for {person.name} (<Money amount={centsToAmount(typed)} /> a month at full retirement age)
              </strong>
              , which doesn’t change when a plan stops work early
            </>
          ) : spouse && spouseHasRecord ? (
            <strong>the spousal benefit on {spouse.name}’s record</strong>
          ) : (
            <strong>no benefit of {person.name}’s own</strong>
          )}
          . A statement makes it the plan’s own calculation from the earnings record.
        </Text>
        <StatementInstructions />
      </Flex>,
    );
  }

  // The record as the statement has it (the model's may not have caught up after an upload).
  const withRecord: RetirementModelPerson = { ...person, ss_earnings: record };
  // As the projection reads it: their part-time pay on the record, none more for one who doesn't work.
  const planOf: PlanOfPerson = { people: people.map((p) => (p.uuid === person.uuid ? withRecord : p)), start_date: startDate, cash_flows: cashFlows ? [...cashFlows] : [], ...(settings && { settings }) };
  const summary = planBenefitSummary(planOf, withRecord);
  const computation = summary.computation;
  const ssa = statement.full_retirement_estimate;
  const ours = statement.computed.statement_assumption_benefit;
  const planned = summary.benefit_at_fra_cents ?? 0;
  // A person the plan pays no wages doesn't stop work: they don't work again (retirementWork.ts).
  const retires = hasWages(planOf, person) ? person.retirement_age_months : null;
  // Credits with the work in this plan, and those already posted.
  const credits = computation?.credits ?? statement.computed.credits;
  const posted = statement.computed.credits;
  const fra = statement.full_retirement_age_months ?? fullRetirementAgeMonths(person.birth_date);
  const postedYears = statement.earnings.filter((e) => e.fica !== null).map((e) => e.year);
  const firstYear = postedYears.length > 0 ? Math.min(...postedYears) : null;
  const lastYear = postedYears.length > 0 ? Math.max(...postedYears) : null;
  const notYet = (record.unposted_years ?? []).filter((y) => lastYear === null || y > lastYear);
  const diff = statement.computed.difference_percent;
  return card(
    <span className={old ? TONE_TEXT.amber : undefined}>
      Statement of {mediumDate(statement.statement_date)}
      {old ? ` · ${age?.text}` : ''}
    </span>,
    picker('Upload new', old ? 'solid' : 'outline'),
    <>
      <Flex direction="column" gap="2" mb={statement.birth_date_matches === false || statement.computed.differs || (computation && !computation.insured) ? '3' : '0'}>
        {statement.birth_date_matches === false && (
          <Notice tone="warn" title="The birth dates differ">
            The statement’s date of birth ({statement.birth_date ? mediumDate(statement.birth_date) : 'none'}) isn’t {person.name}’s here ({mediumDate(person.birth_date)}). The plan uses the one here: check which is right.
          </Notice>
        )}
        {statement.computed.differs && (
          <Notice tone="warn" title="Our calculation differs from SSA’s">
            Rules this plan doesn’t model may apply (a pension from work without Social Security, a disability); the plan uses our calculation.
          </Notice>
        )}
        {computation && !computation.insured && (
          <Notice tone="warn" title={`Fewer than ${SS_CREDITS_NEEDED} credits`}>
            With the work in this plan {person.name} has {computation.credits} of the {SS_CREDITS_NEEDED} credits a benefit of their own needs, so the plan pays them none on their own record.
          </Notice>
        )}
      </Flex>
      <KeyValueList strong>
        <KeyValueRow
          label={
            <Flex as="span" align="center" gap="1">
              Full retirement age
              <InfoPopover
                label={`About ${person.name}’s full retirement age`}
                title="Full retirement age"
                rows={[
                  { label: 'Born', value: person.birth_date.slice(0, 4) },
                  { label: 'Full retirement age', value: ageText(fra), total: true },
                ]}
              >
                The age the full benefit is paid. Claiming earlier cuts it (to 70% at 62 for anyone born 1960 or later); waiting raises it 8% a year to 70.
              </InfoPopover>
            </Flex>
          }
          value={ageText(fra)}
        />
        <KeyValueRow label={`SSA’s estimate at ${ageText(fra)}`} value={ssa === null ? 'None' : <><Money amount={ssa} /> / month</>} />
        <KeyValueRow
          label={
            <Flex as="span" align="center" gap="1">
              Our calculation
              <InfoPopover
                label={`About our calculation of ${person.name}’s statement`}
                title="Our calculation"
                rows={[
                  ...(ssa !== null ? [{ label: 'SSA’s estimate', value: <Money amount={ssa} /> }] : []),
                  ...(diff !== null ? [{ label: 'Difference', value: `${diff > 0 ? '+' : ''}${percentText(Math.round(diff * 10) / 10)}` }] : []),
                  { label: 'Ours, the same assumption', value: <Money amount={ours} />, total: true },
                ]}
                foot="The plan uses our calculation, at its own retirement age and salary."
              >
                Nuggets works the benefit out from the statement’s earnings the way SSA does (the highest 35 years, indexed, through the benefit formula), so it can work it out again when a plan stops work early. When ours and SSA’s differ by more than 2%, the card says so.
              </InfoPopover>
            </Flex>
          }
          value={<><Money amount={ours} /> / month</>}
          {...(diff !== null ? { valueNote: `${percentText(Math.abs(Math.round(diff * 10) / 10))} ${diff < 0 ? 'below' : 'above'} SSA’s: ${statement.computed.differs ? 'they differ' : 'in step'}` } : {})}
        />
        <KeyValueRow
          label="Earnings posted"
          value={firstYear === null || lastYear === null ? 'None' : `${postedYears.length} ${postedYears.length === 1 ? 'year' : 'years'}, ${firstYear}–${lastYear}`}
          {...(notYet.length > 0 ? { valueNote: `${notYet.join(', ')} not on it yet` } : {})}
        />
        <KeyValueRow
          label={
            <Flex as="span" align="center" gap="1">
              Credits
              <InfoPopover
                label={`About ${person.name}’s credits`}
                title="Credits"
                rows={[
                  { label: 'Posted on the statement', value: String(posted) },
                  { label: 'From the work in this plan', value: String(Math.max(0, credits - posted)) },
                  { label: 'Credits', value: `${credits} (${SS_CREDITS_NEEDED} needed)`, total: true },
                ]}
              >
                Work credits: up to four a year, for earnings over a set amount each. {SS_CREDITS_NEEDED} make a person eligible for a benefit of their own.
              </InfoPopover>
            </Flex>
          }
          value={`${Math.min(credits, SS_CREDITS_NEEDED)} of ${SS_CREDITS_NEEDED}`}
          valueNote={credits >= SS_CREDITS_NEEDED ? 'Insured' : 'Not insured yet'}
        />
        <KeyValueRow
          label="This plan’s at full age"
          value={<><Money amount={centsToAmount(planned)} /> / month</>}
          valueNote={retires === null ? `If ${person.name} doesn’t work again` : `If ${person.name} stops work at ${ageText(retires)}`}
        />
      </KeyValueList>
      <Flex mt="3" gap="4" align="center" wrap="wrap">
        <NoticeLink size="1" onClick={() => setShowEarnings((shown) => !shown)} aria-expanded={showEarnings}>
          {showEarnings ? 'Hide earnings by year' : 'Show earnings by year'}
        </NoticeLink>
        {removeButton}
      </Flex>
      {showEarnings && <EarningsTable statement={statement} person={withRecord} planOf={planOf} />}
    </>,
  );
};

export default SocialSecurityStatementPanel;
