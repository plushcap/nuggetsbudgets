import React, { useEffect, useId, useMemo, useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors, type UseFormSetValue } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate } from 'react-router-dom';
import { Box, Button, Flex, Grid, Heading, IconButton, Link as TextLink, Select, Text, TextArea, TextField } from '@radix-ui/themes';
import { Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import {
  PAYCHECK_DEDUCTION_GROUPS,
  PAYCHECK_LINE_GROUP_NAMES,
  amountCents,
  centsAmount,
  isCalendarDay,
  paycheckLineGroup,
  paycheckMatchText,
  paycheckTotals,
  type EmployerResponse,
  type PaycheckCategoryNode,
  type PaycheckCategoryRuleResponse,
  type PaycheckLineGroup,
  type PaycheckLineResponse,
  type PaycheckResponse,
} from '@nuggets/shared';
import {
  useCreatePaycheckMutation,
  useEmployersQuery,
  useHouseholdPeopleQuery,
  useLatestPaycheckFetcher,
  usePaycheckCategoriesQuery,
  usePaycheckCategoryRulesQuery,
  useUpdatePaycheckMutation,
} from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import type { PaycheckCreateInput } from '../../services/api';
import { createDefaultPaycheckLine, type PaycheckFormData, type PaycheckLineFormData } from '../../types/forms';
import { EMPTY_LIST } from '../../utils/emptyList';
import { formatCalendarDate } from '../../utils/dateUtils';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { asPrinted, categoryChoice, categoryRefBody, nodeOfChoice, presigned, type PaycheckCategoryChoice } from '../../utils/paychecks';
import ConfirmationDialog from '../ConfirmationDialog';
import CurrencyInput from '../CurrencyInput';
import DetailLayout from '../DetailLayout';
import FormActions from '../FormActions';
import FormCard from '../FormCard';
import FormSection, { FORM_GRID, FormField, fieldHintId } from '../FormSection';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import RadixDatePicker, { INVALID_TYPED_DATE_MESSAGE } from '../RadixDatePicker';
import SectionCard from '../SectionCard';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { UNREADABLE_AMOUNT_MESSAGE, nullableAmountInput } from '../forms/optionalAmount';
import EmployerDialog from './EmployerDialog';
import PaycheckCategoryPicker from './PaycheckCategoryPicker';

/**
 * Hours as a stub lists them: a number with at most two decimals (NUMERIC(9,2)), signed: a
 * reversal line (a correction of an earlier check's overpaid hours) prints them negative.
 */
const HOURS = /^-?\d{1,7}(?:\.\d{1,2})?$/;

/** Under a line whose category the loaded tree doesn't have: saving would leave it out, and a save replaces every line. */
export const UNKNOWN_CATEGORY_MESSAGE = 'This line’s category isn’t in the list any more (it may have been merged or deleted): choose another.';

const optionalDay = z.string().refine((value) => value === '' || isCalendarDay(value), INVALID_TYPED_DATE_MESSAGE);

const lineSchema = z.object({
  category: z
    .string()
    .nullable()
    .refine((value) => !!value, 'Choose the line’s category.'),
  category_source: z.enum(['default', 'rule', 'chosen']),
  description: z.string().max(200, 'A description must be 200 characters or fewer.'),
  amount: z.number({ error: 'Enter the amount as the stub prints it, like 1,234.56.' }),
  ytd_amount: z.number({ error: UNREADABLE_AMOUNT_MESSAGE }).nullable(),
  hours: z.string().refine((value) => value.trim() === '' || HOURS.test(value.trim()), 'Enter hours like 40, 7.5 or -8 (a reversal), with at most 2 decimals.'),
  rate: z
    .number({ error: UNREADABLE_AMOUNT_MESSAGE })
    .nullable()
    .refine((value) => value === null || value >= 0, 'A rate is never negative: a reversal line’s hours or amount carry its sign.'),
});

/** The form's own checks, before anything is sent; the server checks the same and more. */
export const paycheckFormSchema = z
  .object({
    person_uuid: z.string().min(1, 'Choose whose paycheck it is.'),
    employer_uuid: z.string().min(1, 'Choose the employer.'),
    pay_date: z.string().refine(isCalendarDay, 'Choose the pay date.'),
    period_start: optionalDay,
    period_end: optionalDay,
    sequence: z.string().refine((value) => /^\d{1,2}$/.test(value.trim()) && Number(value) >= 1, 'A check number from 1 to 99: 2 for a second check the same day.'),
    gross_pay: z.number({ error: 'Enter gross pay as the stub prints it.' }),
    net_pay: z.number({ error: 'Enter net pay as the stub prints it.' }),
    notes: z.string().max(1000, 'Notes must be 1000 characters or fewer.'),
    lines: z.array(lineSchema).min(1, 'Add the paycheck’s lines.'),
  })
  .refine((form) => !form.period_start || !form.period_end || form.period_start <= form.period_end, {
    message: 'The pay period must start on or before its end.',
    path: ['period_end'],
  });

const day = (value: string) => formatCalendarDate(value, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** A saved line as the form holds it: as printed, its category kept as chosen. The year to date only when editing (a copy's is last time's). */
export function lineFormFrom(line: PaycheckLineResponse, keepYearToDate: boolean): PaycheckLineFormData {
  return {
    category: categoryChoice(line.category),
    category_source: 'chosen',
    description: line.description,
    amount: asPrinted(line.line_group, line.amount),
    ytd_amount: keepYearToDate && line.ytd_amount !== null ? asPrinted(line.line_group, line.ytd_amount) : null,
    hours: line.hours === null ? '' : String(line.hours),
    rate: line.rate,
  };
}

/** A saved paycheck as the edit form starts from it. */
export function paycheckFormFrom(paycheck: PaycheckResponse): PaycheckFormData {
  return {
    person_uuid: paycheck.person.uuid,
    employer_uuid: paycheck.employer.uuid,
    pay_date: paycheck.pay_date,
    period_start: paycheck.period_start ?? '',
    period_end: paycheck.period_end ?? '',
    sequence: String(paycheck.sequence),
    gross_pay: paycheck.gross_pay,
    net_pay: paycheck.net_pay,
    notes: paycheck.notes ?? '',
    lines: [...paycheck.lines].sort((a, b) => a.position - b.position).map((line) => lineFormFrom(line, true)),
  };
}

/** The lines that count toward the totals: a category chosen and an amount read, pre-signed by the group. */
const signedLines = (lines: readonly PaycheckLineFormData[], nodes: readonly PaycheckCategoryNode[]) =>
  lines.flatMap((line) => {
    const node = nodeOfChoice(nodes, line.category);
    if (!node || line.amount === null || Number.isNaN(line.amount)) return [];
    return [{ line_group: node.line_group, amount: presigned(node.line_group, line.amount) }];
  });

/**
 * The lines (by index) whose category the tree doesn't have: one merged or deleted since the form
 * loaded. The body can't name it, so the save refuses them rather than leave them out.
 */
export const linesOutsideTree = (lines: readonly PaycheckLineFormData[], nodes: readonly PaycheckCategoryNode[]): number[] =>
  lines.flatMap((line, index) => (nodeOfChoice(nodes, line.category) ? [] : [index]));

/**
 * The request body from the form's values: amounts signed by each line's group, hours and rate
 * on earnings lines only. Every line goes: a line with no category of the tree, or no amount,
 * throws (the form refuses those before it builds the body), never drops out of a save that
 * replaces every line.
 */
export function paycheckBody(values: PaycheckFormData, nodes: readonly PaycheckCategoryNode[]): Omit<PaycheckCreateInput, 'deposit_transaction_uuids'> {
  return {
    person_uuid: values.person_uuid,
    employer_uuid: values.employer_uuid,
    pay_date: values.pay_date,
    period_start: values.period_start || null,
    period_end: values.period_end || null,
    sequence: Number(values.sequence.trim()),
    gross_pay: values.gross_pay ?? 0,
    net_pay: values.net_pay ?? 0,
    notes: values.notes.trim() || null,
    lines: values.lines.map((line, index) => {
      const node = nodeOfChoice(nodes, line.category);
      if (!node || !line.category || line.amount === null) throw new Error(`Paycheck line ${index + 1} has no category of the tree, or no amount`);
      const group = node.line_group;
      const earnings = group === 'earnings';
      return {
        ...categoryRefBody(line.category),
        description: line.description.trim(),
        amount: presigned(group, line.amount),
        ytd_amount: line.ytd_amount === null ? null : presigned(group, line.ytd_amount),
        hours: earnings && line.hours.trim() ? line.hours.trim() : null,
        rate: earnings ? line.rate : null,
      };
    }),
  };
}

/** The rule for a description, if the employer has one. */
const ruleFor = (rules: readonly PaycheckCategoryRuleResponse[], description: string) => {
  const text = paycheckMatchText(description);
  return text ? rules.find((rule) => rule.match_text === text) : undefined;
};

/**
 * Files line `index` under `choice`. A line that leaves Earnings loses its hours and rate, which
 * only an earnings line has: hidden, they would still be checked, and never sent.
 */
function fileLine(
  index: number,
  choice: PaycheckCategoryChoice,
  group: PaycheckLineGroup | undefined,
  source: PaycheckLineFormData['category_source'],
  setValue: UseFormSetValue<PaycheckFormData>,
) {
  setValue(`lines.${index}.category`, choice, { shouldDirty: true, shouldValidate: false });
  setValue(`lines.${index}.category_source`, source);
  if (group !== undefined && group !== 'earnings') {
    setValue(`lines.${index}.hours`, '');
    setValue(`lines.${index}.rate`, null);
  }
}

/** Files line `index` by its description's rule, if the employer has one and its category wasn't chosen by hand. */
function fileByRule(line: PaycheckLineFormData, index: number, rules: readonly PaycheckCategoryRuleResponse[], setValue: UseFormSetValue<PaycheckFormData>) {
  if (line.category_source === 'chosen') return;
  const rule = ruleFor(rules, line.description);
  const choice = rule ? categoryChoice(rule.category) : null;
  if (rule && choice && choice !== line.category) fileLine(index, choice, rule.category.line_group, 'rule', setValue);
}

interface PaycheckFormProps {
  /** The paycheck being edited; left out to add one. */
  paycheck?: PaycheckResponse | undefined;
  /** Where Cancel goes. */
  cancelPath: string;
  /** The form's first values. */
  initial: PaycheckFormData;
}

/**
 * The add and edit paycheck form: who and from whom, the dates and the day's check number, gross
 * and net pay as printed, and the lines, each under a category (a searchable picker of the tree),
 * as the stub prints it. Beside it the totals worked out from the lines, which say when gross or
 * net pay doesn't agree with them (the server refuses a paycheck that doesn't). An employer's
 * category rules file a line by its description; "Copy last paycheck" starts from the person's
 * last one from the employer.
 */
const PaycheckForm: React.FC<PaycheckFormProps> = ({ paycheck, cancelPath, initial }) => {
  const navigate = useNavigate();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const create = useCreatePaycheckMutation();
  const update = useUpdatePaycheckMutation();
  const fetchLatest = useLatestPaycheckFetcher();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [copying, setCopying] = useState(false);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [addingEmployer, setAddingEmployer] = useState(false);

  const { data: peopleData, isLoading: peopleLoading } = useHouseholdPeopleQuery();
  const people = peopleData?.people ?? EMPTY_LIST;
  const { data: allEmployers = EMPTY_LIST, isLoading: employersLoading } = useEmployersQuery(true);
  const categoriesQuery = usePaycheckCategoriesQuery();
  const nodes = categoriesQuery.data ?? EMPTY_LIST;

  const form = useForm<PaycheckFormData>({ defaultValues: initial, resolver: zodResolver(paycheckFormSchema) as never });
  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    setError,
    formState: { errors },
  } = form;
  const lineArray = useFieldArray({ control, name: 'lines' });
  const lines = useWatch({ control, name: 'lines' });
  const personUuid = useWatch({ control, name: 'person_uuid' });
  const employerUuid = useWatch({ control, name: 'employer_uuid' });
  const grossEntered = useWatch({ control, name: 'gross_pay' });
  const netEntered = useWatch({ control, name: 'net_pay' });

  // An archived employer is offered only to the paycheck that has it already.
  const employers = useMemo(() => allEmployers.filter((e) => !e.archived || e.uuid === employerUuid), [allEmployers, employerUuid]);
  const employer: EmployerResponse | undefined = allEmployers.find((e) => e.uuid === employerUuid);
  const person = people.find((p) => p.uuid === personUuid);

  const rulesQuery = usePaycheckCategoryRulesQuery(employerUuid || undefined, { meta: { suppressErrorToast: true } });
  const rules = rulesQuery.data ?? EMPTY_LIST;
  // When the employer's rules arrive (or another employer is chosen), the lines not filed by hand follow them.
  useEffect(() => {
    if (rules.length > 0) getValues('lines').forEach((line, index) => fileByRule(line, index, rules, setValue));
  }, [rules, getValues, setValue]);

  const totals = paycheckTotals(signedLines(lines, nodes));
  const readable = (value: number | null): value is number => value !== null && !Number.isNaN(value);
  const grossAgrees = readable(grossEntered) && amountCents(grossEntered) === totals.grossCents;
  const netAgrees = readable(netEntered) && amountCents(netEntered) === totals.netCents;

  const copyLast = async () => {
    const { person_uuid: personId, employer_uuid: employerId } = getValues();
    if (!personId || !employerId) return;
    setCopyNote(null);
    setCopying(true);
    try {
      const last = await fetchLatest(personId, employerId);
      if (!last) {
        setCopyNote(`${person?.name ?? 'This person'} has no earlier paycheck from ${employer?.name ?? 'this employer'} to copy.`);
        return;
      }
      const started = getValues('lines').some((line) => line.amount !== null || line.description.trim() !== '');
      if (
        started &&
        !(await confirmAsync({
          title: 'Replace the lines?',
          message: `The lines and the gross and net pay of the ${day(last.pay_date)} paycheck take the place of what is in the form now.`,
          confirmText: 'Copy it',
          variant: 'warning',
        }))
      ) {
        return;
      }
      lineArray.replace([...last.lines].sort((a, b) => a.position - b.position).map((line) => lineFormFrom(line, false)));
      setValue('gross_pay', last.gross_pay, { shouldDirty: true });
      setValue('net_pay', last.net_pay, { shouldDirty: true });
      setCopyNote(`Copied the ${day(last.pay_date)} paycheck. Check each amount against this stub, and enter its year-to-date figures.`);
    } catch (error) {
      logger.error({ err: error }, 'Failed to load the last paycheck');
      toast.error(apiErrorMessage(error, 'The last paycheck didn’t load. Try again.'));
    } finally {
      setCopying(false);
    }
  };

  const save = async (values: PaycheckFormData) => {
    // A line whose category the tree no longer has would be left out of the body, and the save
    // replaces every line: it would be deleted. Each one is refused, under its category, instead.
    const outside = linesOutsideTree(values.lines, nodes);
    if (outside.length > 0) {
      outside.forEach((index) => setError(`lines.${index}.category`, { message: UNKNOWN_CATEGORY_MESSAGE }));
      return;
    }
    const counted = paycheckTotals(signedLines(values.lines, nodes));
    let refused = false;
    if (amountCents(values.gross_pay) !== counted.grossCents) {
      setError('gross_pay', { message: `The earnings lines add up to ${ledgerMoney(centsAmount(counted.grossCents))}.` });
      refused = true;
    }
    if (amountCents(values.net_pay) !== counted.netCents) {
      setError('net_pay', { message: `Gross pay less the taxes and deductions is ${ledgerMoney(centsAmount(counted.netCents))}.` });
      refused = true;
    }
    if (refused) return;
    try {
      const body = paycheckBody(values, nodes);
      const saved = paycheck ? await update.mutateAsync({ uuid: paycheck.uuid, body }) : await create.mutateAsync(body);
      toast.success(paycheck ? 'Paycheck saved' : 'Paycheck added');
      navigate(`/paychecks/${saved.uuid}`);
    } catch (error) {
      logger.error({ err: error, paycheckUuid: paycheck?.uuid }, 'Failed to save paycheck');
      if (errorCode(error) === 'DUPLICATE_PAYCHECK') {
        setError('sequence', { message: 'This person already has a paycheck from this employer on this day with this check number: give a second check 2.' });
        return;
      }
      if (errorCode(error) === 'INVALID_REFERENCE') void categoriesQuery.refetch();
      toast.error(apiErrorMessage(error, 'Failed to save the paycheck'));
    }
  };

  if (categoriesQuery.isLoading || peopleLoading || employersLoading) return <PageLoader label="Loading the form…" />;
  if (categoriesQuery.isError && !categoriesQuery.data) {
    return (
      <Notice
        tone="danger"
        title="The paycheck categories didn’t load"
        actions={
          <Button size="2" variant="soft" color="gray" onClick={() => void categoriesQuery.refetch()} loading={categoriesQuery.isFetching}>
            Try again
          </Button>
        }
      >
        Each line is filed under one of them, so the form waits for them. Nothing has been saved.
      </Notice>
    );
  }

  const lineErrors = (errors as FieldErrors<PaycheckFormData>).lines;
  const saving = create.isPending || update.isPending;

  const totalsCard = (
    <SectionCard label="From the lines" padded>
      <Flex direction="column" gap="3">
        <KeyValueList>
          <KeyValueRow label="Gross pay (earnings)" value={<Money amount={centsAmount(totals.grossCents)} />} plain />
          {PAYCHECK_DEDUCTION_GROUPS.map((group) => (
            <KeyValueRow
              key={group}
              label={`Less: ${PAYCHECK_LINE_GROUP_NAMES[group].toLowerCase()}`}
              value={<Money amount={asPrinted(group, centsAmount(totals.groupCents[group]))} />}
            />
          ))}
          <KeyValueRow label="Net pay" value={<Money amount={centsAmount(totals.netCents)} />} total />
          {totals.groupCents.employer_paid !== 0 && (
            <KeyValueRow label="Employer-paid (not counted)" value={<Money amount={centsAmount(totals.groupCents.employer_paid)} />} />
          )}
        </KeyValueList>
        {readable(grossEntered) && !grossAgrees && (
          <Notice
            tone="warn"
            title="Gross pay doesn’t match"
            actions={
              <Button type="button" size="1" variant="soft" onClick={() => setValue('gross_pay', centsAmount(totals.grossCents), { shouldDirty: true, shouldValidate: true })}>
                Use {ledgerMoney(centsAmount(totals.grossCents))}
              </Button>
            }
          >
            Gross pay is {ledgerMoney(grossEntered)}, but the earnings lines add up to {ledgerMoney(centsAmount(totals.grossCents))}.
          </Notice>
        )}
        {readable(netEntered) && !netAgrees && (
          <Notice
            tone="warn"
            title="Net pay doesn’t match"
            actions={
              <Button type="button" size="1" variant="soft" onClick={() => setValue('net_pay', centsAmount(totals.netCents), { shouldDirty: true, shouldValidate: true })}>
                Use {ledgerMoney(centsAmount(totals.netCents))}
              </Button>
            }
          >
            Net pay is {ledgerMoney(netEntered)}, but gross pay less the taxes and deductions is {ledgerMoney(centsAmount(totals.netCents))}.
          </Notice>
        )}
        {grossAgrees && netAgrees && <Notice tone="success">Gross and net pay agree with the lines.</Notice>}
      </Flex>
    </SectionCard>
  );

  return (
    <DetailLayout side={totalsCard}>
      <FormCard onSubmit={(event) => void handleSubmit(save)(event)} label={paycheck ? 'Edit paycheck' : 'Add paycheck'}>
        <FormSection title="The paycheck">
          {people.length === 0 && (
            <Box gridColumn="1 / -1">
              <Notice tone="warn" title="No household people yet">
                A paycheck is a household person&apos;s. Add the earners in{' '}
                <TextLink asChild>
                  <Link to="/settings/household-people">Settings → Household people</Link>
                </TextLink>{' '}
                first.
              </Notice>
            </Box>
          )}
          <FormField label="Person" htmlFor={id('person')} required error={errors.person_uuid?.message}>
            <Controller
              control={control}
              name="person_uuid"
              render={({ field }) => (
                <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                  <Select.Trigger id={id('person')} placeholder="Choose a person" {...fieldErrorProps(id('person'), errors.person_uuid)} />
                  <Select.Content>
                    {people.map((p) => (
                      <Select.Item key={p.uuid} value={p.uuid}>
                        {p.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
          <FormField
            label="Employer"
            htmlFor={id('employer')}
            required
            error={errors.employer_uuid?.message}
            hint={
              <Button type="button" size="1" variant="ghost" onClick={() => setAddingEmployer(true)}>
                <Plus size={12} aria-hidden="true" />
                Add employer
              </Button>
            }
          >
            <Controller
              control={control}
              name="employer_uuid"
              render={({ field }) => (
                <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                  <Select.Trigger
                    id={id('employer')}
                    placeholder={employers.length === 0 ? 'No employers yet: add one' : 'Choose an employer'}
                    {...fieldErrorProps(id('employer'), errors.employer_uuid)}
                  />
                  <Select.Content>
                    {employers.map((e) => (
                      <Select.Item key={e.uuid} value={e.uuid}>
                        {e.archived ? `${e.name} (archived)` : e.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
          <FormField label="Pay date" htmlFor={id('pay-date')} labelId={id('pay-date-label')} required error={errors.pay_date?.message}>
            <Controller
              control={control}
              name="pay_date"
              render={({ field }) => (
                <RadixDatePicker
                  id={id('pay-date')}
                  aria-labelledby={id('pay-date-label')}
                  aria-describedby={fieldErrorDescribedBy(id('pay-date'), errors.pay_date)}
                  value={field.value}
                  onChange={field.onChange}
                  placeholder="Pick the pay date"
                  size="3"
                />
              )}
            />
          </FormField>
          <FormField label="Check of the day" htmlFor={id('sequence')} required error={errors.sequence?.message} hint="1, or 2 for a second check the same day (a bonus).">
            <TextField.Root
              id={id('sequence')}
              size="3"
              inputMode="numeric"
              maxLength={2}
              autoComplete="off"
              {...register('sequence')}
              {...fieldErrorProps(id('sequence'), errors.sequence, fieldHintId(id('sequence')))}
            />
          </FormField>
          <FormField label="Pay period starts" htmlFor={id('period-start')} labelId={id('period-start-label')} error={errors.period_start?.message}>
            <Controller
              control={control}
              name="period_start"
              render={({ field }) => (
                <RadixDatePicker
                  id={id('period-start')}
                  aria-labelledby={id('period-start-label')}
                  aria-describedby={fieldErrorDescribedBy(id('period-start'), errors.period_start)}
                  value={field.value}
                  onChange={field.onChange}
                  placeholder="Optional"
                  clearable
                  size="3"
                />
              )}
            />
          </FormField>
          <FormField label="Pay period ends" htmlFor={id('period-end')} labelId={id('period-end-label')} error={errors.period_end?.message}>
            <Controller
              control={control}
              name="period_end"
              render={({ field }) => (
                <RadixDatePicker
                  id={id('period-end')}
                  aria-labelledby={id('period-end-label')}
                  aria-describedby={fieldErrorDescribedBy(id('period-end'), errors.period_end)}
                  value={field.value}
                  onChange={field.onChange}
                  placeholder="Optional"
                  clearable
                  size="3"
                />
              )}
            />
          </FormField>
          <FormField label="Gross pay" htmlFor={id('gross')} required error={errors.gross_pay?.message}>
            <Controller
              control={control}
              name="gross_pay"
              render={({ field }) => (
                <CurrencyInput
                  id={id('gross')}
                  ref={field.ref}
                  hideOwnHint
                  {...nullableAmountInput(field.value, field.onChange)}
                  onBlur={field.onBlur}
                  {...fieldErrorProps(id('gross'), errors.gross_pay)}
                />
              )}
            />
          </FormField>
          <FormField label="Net pay" htmlFor={id('net')} required error={errors.net_pay?.message}>
            <Controller
              control={control}
              name="net_pay"
              render={({ field }) => (
                <CurrencyInput
                  id={id('net')}
                  ref={field.ref}
                  hideOwnHint
                  {...nullableAmountInput(field.value, field.onChange)}
                  onBlur={field.onBlur}
                  {...fieldErrorProps(id('net'), errors.net_pay)}
                />
              )}
            />
          </FormField>
        </FormSection>

        <Flex direction="column" gap="3">
          <Flex align="center" justify="between" gap="3" wrap="wrap">
            <Flex direction="column" gap="1">
              <Heading as="h3" className="caps-label text-[var(--gold-label)]">
                Lines
              </Heading>
              <Text as="p" size="1" color="gray">
                Each line as the stub prints it, under its category. Deductions are entered as printed: they come off net pay.
              </Text>
            </Flex>
            <Button
              type="button"
              size="2"
              variant="soft"
              color="gray"
              onClick={() => void copyLast()}
              loading={copying}
              disabled={!personUuid || !employerUuid}
              title={!personUuid || !employerUuid ? 'Choose the person and the employer first' : undefined}
            >
              Copy last paycheck
            </Button>
          </Flex>
          {copyNote && <Notice tone="neutral">{copyNote}</Notice>}
          {lineErrors?.root?.message && (
            <Text as="p" size="1" color="red" role="alert">
              {lineErrors.root.message}
            </Text>
          )}
          {lineArray.fields.map((row, index) => {
            const line = lines[index] ?? row;
            const node = nodeOfChoice(nodes, line.category);
            const earnings = node?.line_group === paycheckLineGroup.enum.earnings;
            const lineId = (name: string) => id(`line-${index}-${name}`);
            const errorsHere = lineErrors?.[index];
            const rule = employer ? ruleFor(rules, line.description) : undefined;
            const ruleChoice = rule ? categoryChoice(rule.category) : null;
            const ruleHint =
              !employer || !rulesQuery.data || !line.description.trim()
                ? undefined
                : rule
                  ? ruleChoice === line.category
                    ? `Filed by ${employer.name}’s rule.`
                    : `${employer.name}’s rule files this under ${rule.category.path}; this line goes under its own category, and the rule stays as it is.`
                  : `No rule for this description yet: saving makes one with this line’s category.`;
            return (
              <Box key={row.id} p="3" className="border border-[var(--hairline)] rounded-[var(--radius-3)]" role="group" aria-label={`Line ${index + 1}`}>
                <Flex direction="column" gap="3">
                  <Flex align="center" justify="between" gap="2">
                    <Text size="2" weight="medium" color="gray">
                      Line {index + 1}
                      {node ? ` · ${PAYCHECK_LINE_GROUP_NAMES[node.line_group]}` : ''}
                    </Text>
                    <IconButton
                      type="button"
                      variant="ghost"
                      color="gray"
                      aria-label={`Remove line ${index + 1}`}
                      disabled={lineArray.fields.length === 1}
                      onClick={() => lineArray.remove(index)}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </Flex>
                  <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                    <FormField label="Category" htmlFor={lineId('category')} labelId={lineId('category-label')} required error={errorsHere?.category?.message}>
                      <Controller
                        control={control}
                        name={`lines.${index}.category`}
                        render={({ field }) => (
                          <PaycheckCategoryPicker
                            id={lineId('category')}
                            aria-labelledby={lineId('category-label')}
                            aria-describedby={fieldErrorDescribedBy(lineId('category'), errorsHere?.category)}
                            nodes={nodes}
                            value={field.value}
                            onChange={(choice, chosen) => {
                              field.onChange(choice);
                              fileLine(index, choice, chosen.line_group, 'chosen', setValue);
                            }}
                          />
                        )}
                      />
                    </FormField>
                    <FormField label="Description on the stub" htmlFor={lineId('description')} error={errorsHere?.description?.message} hint={ruleHint}>
                      <TextField.Root
                        id={lineId('description')}
                        size="3"
                        maxLength={200}
                        autoComplete="off"
                        placeholder="e.g. FED WH"
                        {...register(`lines.${index}.description`, { onBlur: () => fileByRule(getValues(`lines.${index}`), index, rules, setValue) })}
                        {...fieldErrorProps(lineId('description'), errorsHere?.description, ruleHint ? fieldHintId(lineId('description')) : null)}
                      />
                    </FormField>
                    <FormField label="Amount" htmlFor={lineId('amount')} required error={errorsHere?.amount?.message}>
                      <Controller
                        control={control}
                        name={`lines.${index}.amount`}
                        render={({ field }) => (
                          <CurrencyInput
                            id={lineId('amount')}
                            ref={field.ref}
                            hideOwnHint
                            allowNegative
                            {...nullableAmountInput(field.value, field.onChange)}
                            onBlur={field.onBlur}
                            {...fieldErrorProps(lineId('amount'), errorsHere?.amount)}
                          />
                        )}
                      />
                    </FormField>
                    <FormField label="Year to date" htmlFor={lineId('ytd')} error={errorsHere?.ytd_amount?.message}>
                      <Controller
                        control={control}
                        name={`lines.${index}.ytd_amount`}
                        render={({ field }) => (
                          <CurrencyInput
                            id={lineId('ytd')}
                            ref={field.ref}
                            hideOwnHint
                            allowNegative
                            placeholder="Optional"
                            {...nullableAmountInput(field.value, field.onChange)}
                            onBlur={field.onBlur}
                            {...fieldErrorProps(lineId('ytd'), errorsHere?.ytd_amount)}
                          />
                        )}
                      />
                    </FormField>
                    {earnings && (
                      <>
                        <FormField label="Hours" htmlFor={lineId('hours')} error={errorsHere?.hours?.message}>
                          <TextField.Root
                            id={lineId('hours')}
                            size="3"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="Optional"
                            {...register(`lines.${index}.hours`)}
                            {...fieldErrorProps(lineId('hours'), errorsHere?.hours)}
                          />
                        </FormField>
                        <FormField label="Rate" htmlFor={lineId('rate')} error={errorsHere?.rate?.message}>
                          <Controller
                            control={control}
                            name={`lines.${index}.rate`}
                            render={({ field }) => (
                              <CurrencyInput
                                id={lineId('rate')}
                                ref={field.ref}
                                hideOwnHint
                                decimals={4}
                                placeholder="Optional"
                                unit="/ hour"
                                {...nullableAmountInput(field.value, field.onChange)}
                                onBlur={field.onBlur}
                                {...fieldErrorProps(lineId('rate'), errorsHere?.rate)}
                              />
                            )}
                          />
                        </FormField>
                      </>
                    )}
                  </Grid>
                </Flex>
              </Box>
            );
          })}
          <Flex>
            <Button type="button" size="2" variant="soft" onClick={() => lineArray.append(createDefaultPaycheckLine())}>
              <Plus size={14} aria-hidden="true" />
              Add line
            </Button>
          </Flex>
        </Flex>

        <FormSection title="Notes" columns={1}>
          <FormField label="Notes" htmlFor={id('notes')} error={errors.notes?.message}>
            <TextArea id={id('notes')} size="3" rows={3} maxLength={1000} {...register('notes')} {...fieldErrorProps(id('notes'), errors.notes)} />
          </FormField>
        </FormSection>

        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(cancelPath)}>
            Cancel
          </Button>
          <Button size="3" type="submit" loading={saving}>
            {paycheck ? 'Save changes' : 'Add paycheck'}
          </Button>
        </FormActions>
      </FormCard>
      <EmployerDialog
        open={addingEmployer}
        employer={null}
        onClose={() => setAddingEmployer(false)}
        onSaved={(saved) => setValue('employer_uuid', saved.uuid, { shouldDirty: true, shouldValidate: true })}
      />
      <ConfirmationDialog {...dialogProps} />
    </DetailLayout>
  );
};

export default PaycheckForm;
