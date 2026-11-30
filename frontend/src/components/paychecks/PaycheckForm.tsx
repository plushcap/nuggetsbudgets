import React, { useEffect, useId, useMemo, useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldErrors, type UseFormSetValue } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate } from 'react-router-dom';
import { Box, Button, Flex, Grid, Heading, IconButton, Link as TextLink, Select, Text, TextArea, TextField } from '@radix-ui/themes';
import { Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import {
  amountCents,
  centsAmount,
  isCalendarDay,
  paycheckMatchText,
  paycheckTotals,
  type EmployerResponse,
  type PaycheckCategoryNode,
  type PaycheckCategoryRuleResponse,
  type PaycheckCategoryTree,
  type PaycheckEffect,
  type PaycheckGroupNode,
  type PaycheckLineItemResponse,
  type PaycheckResponse,
  paycheckEffect,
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
import { createDefaultPaycheckLineItem, type PaycheckFormData, type PaycheckLineItemFormData } from '../../types/forms';
import { EMPTY_LIST } from '../../utils/emptyList';
import { formatCalendarDate } from '../../utils/dateUtils';
import { apiErrorMessage, errorCode, errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { asPrinted, categoryByUuid, presigned, takesHours, treeCategories } from '../../utils/paychecks';
import { payYearClosedRefusal, type PayYearRefusal } from '../../utils/payYears';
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
import { PayYearRefusalNotice } from '../payYears/PayYearLock';
import EmployerDialog from './EmployerDialog';
import PaycheckCategoryPicker from './PaycheckCategoryPicker';

/**
 * Hours as a stub lists them: a number with at most two decimals (NUMERIC(9,2)), signed: a
 * reversal line item (a correction of an earlier check's overpaid hours) prints them negative.
 */
const HOURS = /^-?\d{1,7}(?:\.\d{1,2})?$/;

/** Under a line item whose category the loaded tree doesn't have: saving would leave it out, and a save replaces every line item. */
export const UNKNOWN_CATEGORY_MESSAGE = 'This line item’s category isn’t in the list any more (it may have been merged or deleted): choose another.';

/** Under a line item with hours whose category moved, since the form loaded, to a group that takes none. */
export const HOURS_MOVED_MESSAGE = 'This category’s group doesn’t add to gross pay any more, so its hours and rate are left out: save again, or choose another category.';

/**
 * Where a refused reference points, from the refusal's `field` (`line_items[2].category_uuid`,
 * `person_uuid`): a line item (by index), the person, the employer, or somewhere else. The field
 * is the API's name, read here and never shown.
 */
export function staleReference(error: unknown): { kind: 'line_item'; index: number } | { kind: 'person' | 'employer' | 'other' } {
  const field = errorResponseData(error)?.field;
  if (typeof field !== 'string') return { kind: 'other' };
  const item = /^line_items\[(\d+)\]/.exec(field);
  if (item?.[1] !== undefined) return { kind: 'line_item', index: Number(item[1]) };
  if (field === 'person_uuid') return { kind: 'person' };
  if (field === 'employer_uuid') return { kind: 'employer' };
  return { kind: 'other' };
}

const optionalDay = z.string().refine((value) => value === '' || isCalendarDay(value), INVALID_TYPED_DATE_MESSAGE);

const lineItemSchema = z.object({
  category_uuid: z
    .string()
    .nullable()
    .refine((value) => !!value, 'Choose the line item’s category.'),
  category_source: z.enum(['default', 'rule', 'chosen']),
  description: z.string().max(200, 'A description must be 200 characters or fewer.'),
  amount: z.number({ error: 'Enter the amount as the stub prints it, like 1,234.56.' }),
  ytd_amount: z.number({ error: UNREADABLE_AMOUNT_MESSAGE }).nullable(),
  hours: z.string().refine((value) => value.trim() === '' || HOURS.test(value.trim()), 'Enter hours like 40, 7.5 or -8 (a reversal), with at most 2 decimals.'),
  rate: z
    .number({ error: UNREADABLE_AMOUNT_MESSAGE })
    .nullable()
    .refine((value) => value === null || value >= 0, 'A rate is never negative: a reversal line item’s hours or amount carry its sign.'),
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
    line_items: z.array(lineItemSchema).min(1, 'Add the paycheck’s line items.'),
  })
  .refine((form) => !form.period_start || !form.period_end || form.period_start <= form.period_end, {
    message: 'The pay period must start on or before its end.',
    path: ['period_end'],
  });

const day = (value: string) => formatCalendarDate(value, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** A saved line item as the form holds it: as printed, its category kept as chosen. The year to date only when editing (a copy's is last time's). */
export function lineItemFormFrom(item: PaycheckLineItemResponse, keepYearToDate: boolean): PaycheckLineItemFormData {
  const effect = item.category.group.effect;
  return {
    category_uuid: item.category.uuid,
    category_source: 'chosen',
    description: item.description,
    amount: asPrinted(effect, item.amount),
    ytd_amount: keepYearToDate && item.ytd_amount !== null ? asPrinted(effect, item.ytd_amount) : null,
    hours: item.hours === null ? '' : String(item.hours),
    rate: item.rate,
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
    line_items: [...paycheck.line_items].sort((a, b) => a.position - b.position).map((item) => lineItemFormFrom(item, true)),
  };
}

/** The line items that count toward the totals: a category chosen and an amount read, pre-signed by its group's effect, with the group. */
const signedLineItems = (items: readonly PaycheckLineItemFormData[], categories: readonly PaycheckCategoryNode[]) =>
  items.flatMap((item) => {
    const category = categoryByUuid(categories, item.category_uuid);
    if (!category || item.amount === null || Number.isNaN(item.amount)) return [];
    return [{ group: category.group.uuid, effect: category.group.effect, amount: presigned(category.group.effect, item.amount) }];
  });

/** Each group's line items added up (pre-signed, in cents), for the groups that have any, in the tree's order. */
export function groupTotals(
  items: readonly PaycheckLineItemFormData[],
  tree: PaycheckCategoryTree | undefined,
): { group: PaycheckGroupNode; cents: number }[] {
  const cents = new Map<string, number>();
  for (const item of signedLineItems(items, treeCategories(tree))) cents.set(item.group, (cents.get(item.group) ?? 0) + amountCents(item.amount));
  return (tree?.groups ?? []).flatMap((group) => {
    const total = cents.get(group.uuid);
    return total === undefined ? [] : [{ group, cents: total }];
  });
}

/**
 * The line items (by index) whose category the tree doesn't have: one merged or deleted since the
 * form loaded. The body can't name it, so the save refuses them rather than leave them out.
 */
export const lineItemsOutsideTree = (items: readonly PaycheckLineItemFormData[], categories: readonly PaycheckCategoryNode[]): number[] =>
  items.flatMap((item, index) => (categoryByUuid(categories, item.category_uuid) ? [] : [index]));

/**
 * The request body from the form's values: amounts signed by each line item's group's effect,
 * hours and rate only where its group adds to gross pay. Every line item goes: one with no
 * category of the tree, or no amount, throws (the form refuses those before it builds the body),
 * never drops out of a save that replaces every line item.
 */
export function paycheckBody(values: PaycheckFormData, categories: readonly PaycheckCategoryNode[]): Omit<PaycheckCreateInput, 'deposit_transaction_uuids'> {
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
    line_items: values.line_items.map((item, index) => {
      const category = categoryByUuid(categories, item.category_uuid);
      if (!category || item.amount === null) throw new Error(`Paycheck line item ${index + 1} has no category of the tree, or no amount`);
      const effect = category.group.effect;
      const hours = takesHours(effect);
      return {
        category_uuid: category.uuid,
        description: item.description.trim(),
        amount: presigned(effect, item.amount),
        ytd_amount: item.ytd_amount === null ? null : presigned(effect, item.ytd_amount),
        hours: hours && item.hours.trim() ? item.hours.trim() : null,
        rate: hours ? item.rate : null,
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
 * Files line item `index` under the category `uuid`. One whose group doesn't add to gross pay
 * loses its hours and rate, which only such a line item has: hidden, they would still be checked,
 * and never sent.
 */
function fileLineItem(
  index: number,
  uuid: string,
  effect: PaycheckEffect | undefined,
  source: PaycheckLineItemFormData['category_source'],
  setValue: UseFormSetValue<PaycheckFormData>,
) {
  setValue(`line_items.${index}.category_uuid`, uuid, { shouldDirty: true, shouldValidate: false });
  setValue(`line_items.${index}.category_source`, source);
  if (effect !== undefined && !takesHours(effect)) {
    setValue(`line_items.${index}.hours`, '');
    setValue(`line_items.${index}.rate`, null);
  }
}

/** Files line item `index` by its description's rule, if the employer has one and its category wasn't chosen by hand. */
function fileByRule(item: PaycheckLineItemFormData, index: number, rules: readonly PaycheckCategoryRuleResponse[], setValue: UseFormSetValue<PaycheckFormData>) {
  if (item.category_source === 'chosen') return;
  const rule = ruleFor(rules, item.description);
  if (rule && rule.category.uuid !== item.category_uuid) fileLineItem(index, rule.category.uuid, rule.category.group.effect, 'rule', setValue);
}

interface PaycheckFormProps {
  /** The paycheck being edited; left out to add one. */
  paycheck?: PaycheckResponse | undefined;
  /** Where Cancel goes. */
  cancelPath: string;
  /** The form's first values. */
  initial: PaycheckFormData;
  /** Its pay year is closed: the page says so, and the form can't be saved (the server would refuse it). */
  locked?: boolean;
}

/**
 * The add and edit paycheck form: who and from whom, the dates and the day's check number, gross
 * and net pay as printed, and the line items, each under a category of the ledger's tree (a
 * searchable picker, the categories under their groups), as the stub prints it. Beside it the
 * totals worked out from the line items by their groups' effects, which say when gross or net pay
 * doesn't agree with them (the server refuses a paycheck that doesn't). An employer's category
 * rules file a line item by its description; "Copy last paycheck" starts from the person's last
 * one from the employer. A save into a closed pay year (or out of one) is refused, 409
 * PAY_YEAR_CLOSED: the form says so, with the server's words and a link to that year.
 */
const PaycheckForm: React.FC<PaycheckFormProps> = ({ paycheck, cancelPath, initial, locked = false }) => {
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
  /** The last save, refused because a pay year it touches is closed. */
  const [refusal, setRefusal] = useState<PayYearRefusal | null>(null);

  const peopleQuery = useHouseholdPeopleQuery();
  const { data: peopleData, isLoading: peopleLoading } = peopleQuery;
  const people = peopleData?.people ?? EMPTY_LIST;
  const employersQuery = useEmployersQuery(true);
  const { data: allEmployers = EMPTY_LIST, isLoading: employersLoading } = employersQuery;
  const categoriesQuery = usePaycheckCategoriesQuery();
  const tree = categoriesQuery.data;
  const categories = useMemo(() => treeCategories(tree), [tree]);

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
  const lineArray = useFieldArray({ control, name: 'line_items' });
  const lineItems = useWatch({ control, name: 'line_items' });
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
  // When the employer's rules arrive (or another employer is chosen), the line items not filed by hand follow them.
  useEffect(() => {
    if (rules.length > 0) getValues('line_items').forEach((item, index) => fileByRule(item, index, rules, setValue));
  }, [rules, getValues, setValue]);

  const totals = paycheckTotals(signedLineItems(lineItems, categories));
  const byGroup = groupTotals(lineItems, tree);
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
      const started = getValues('line_items').some((item) => item.amount !== null || item.description.trim() !== '');
      if (
        started &&
        !(await confirmAsync({
          title: 'Replace the line items?',
          message: `The line items and the gross and net pay of the ${day(last.pay_date)} paycheck take the place of what is in the form now.`,
          confirmText: 'Copy it',
          variant: 'warning',
        }))
      ) {
        return;
      }
      lineArray.replace([...last.line_items].sort((a, b) => a.position - b.position).map((item) => lineItemFormFrom(item, false)));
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
    // A line item whose category the tree no longer has would be left out of the body, and the
    // save replaces every line item: it would be deleted. Each one is refused, under its category, instead.
    const outside = lineItemsOutsideTree(values.line_items, categories);
    if (outside.length > 0) {
      outside.forEach((index) => setError(`line_items.${index}.category_uuid`, { message: UNKNOWN_CATEGORY_MESSAGE }));
      return;
    }
    const counted = paycheckTotals(signedLineItems(values.line_items, categories));
    let refused = false;
    if (amountCents(values.gross_pay) !== counted.grossCents) {
      setError('gross_pay', { message: `The line items that add to gross pay add up to ${ledgerMoney(centsAmount(counted.grossCents))}.` });
      refused = true;
    }
    if (amountCents(values.net_pay) !== counted.netCents) {
      setError('net_pay', { message: `Gross pay less what comes off it is ${ledgerMoney(centsAmount(counted.netCents))}.` });
      refused = true;
    }
    if (refused) return;
    setRefusal(null);
    try {
      const body = paycheckBody(values, categories);
      const saved = paycheck ? await update.mutateAsync({ uuid: paycheck.uuid, body }) : await create.mutateAsync(body);
      toast.success(paycheck ? 'Paycheck saved' : 'Paycheck added');
      navigate(`/paychecks/${saved.uuid}`);
    } catch (error) {
      logger.error({ err: error, paycheckUuid: paycheck?.uuid }, 'Failed to save paycheck');
      const closed = payYearClosedRefusal(error);
      if (closed) {
        setRefusal(closed);
        return;
      }
      if (errorCode(error) === 'DUPLICATE_PAYCHECK') {
        setError('sequence', { message: 'This person already has a paycheck from this employer on this day with this check number: give a second check 2.' });
        return;
      }
      const code = errorCode(error);
      if (code === 'INVALID_REFERENCE' || code === 'GROUP_NOT_CATEGORY' || code === 'HOURS_NOT_ALLOWED') {
        // Something the form names changed under it (a category merged, moved or deleted, a
        // person or employer removed): load the lists again, and say where, never the API's field.
        const gone = staleReference(error);
        if (gone.kind === 'person') {
          void peopleQuery.refetch();
          setError('person_uuid', { message: 'This person isn’t in the household any more: choose another.' });
        } else if (gone.kind === 'employer') {
          void employersQuery.refetch();
          setError('employer_uuid', { message: 'This employer isn’t there any more: choose another.' });
        } else {
          void categoriesQuery.refetch();
          if (gone.kind === 'line_item') {
            setError(`line_items.${gone.index}.category_uuid`, {
              message: code === 'HOURS_NOT_ALLOWED' ? HOURS_MOVED_MESSAGE : UNKNOWN_CATEGORY_MESSAGE,
            });
          }
        }
        toast.error(
          code === 'HOURS_NOT_ALLOWED'
            ? 'A category has moved to a group that takes no hours since the form loaded. Check the line items and save again.'
            : gone.kind === 'other'
              ? // Nothing to mark: the server named no field of the form's (a category changed under the whole list).
                'A category this paycheck uses changed since the form loaded. Check the line items, and save again.'
              : 'Something this paycheck names isn’t there any more. Check the fields marked, and save again.',
        );
        return;
      }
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
        Each line item is filed under one of them, so the form waits for them. Nothing has been saved.
      </Notice>
    );
  }

  const lineErrors = (errors as FieldErrors<PaycheckFormData>).line_items;
  const saving = create.isPending || update.isPending;

  const comesOff = byGroup.filter(({ group }) => group.effect === paycheckEffect.enum.comes_off_net);
  const onTop = byGroup.filter(({ group }) => group.effect === paycheckEffect.enum.no_effect);
  const totalsCard = (
    <SectionCard label="From the line items" padded>
      <Flex direction="column" gap="3">
        <KeyValueList>
          <KeyValueRow label="Gross pay" value={<Money amount={centsAmount(totals.grossCents)} />} plain />
          {comesOff.map(({ group, cents }) => (
            <KeyValueRow key={group.uuid} label={`Less: ${group.name}`} value={<Money amount={asPrinted(group.effect, centsAmount(cents))} />} />
          ))}
          <KeyValueRow label="Net pay" value={<Money amount={centsAmount(totals.netCents)} />} total />
          {onTop.map(({ group, cents }) => (
            <KeyValueRow key={group.uuid} label={`${group.name} (not in gross or net pay)`} value={<Money amount={centsAmount(cents)} />} />
          ))}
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
            Gross pay is {ledgerMoney(grossEntered)}, but the line items that add to it come to {ledgerMoney(centsAmount(totals.grossCents))}.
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
            Net pay is {ledgerMoney(netEntered)}, but gross pay less what comes off it is {ledgerMoney(centsAmount(totals.netCents))}.
          </Notice>
        )}
        {grossAgrees && netAgrees && <Notice tone="success">Gross and net pay agree with the line items.</Notice>}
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
                Line items
              </Heading>
              <Text as="p" size="1" color="gray">
                Each line item as the stub prints it, under its category. What comes off pay is entered as printed, without a minus sign.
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
            const item = lineItems[index] ?? row;
            const category = categoryByUuid(categories, item.category_uuid);
            const hours = takesHours(category?.group.effect);
            const lineId = (name: string) => id(`line-${index}-${name}`);
            const errorsHere = lineErrors?.[index];
            const rule = employer ? ruleFor(rules, item.description) : undefined;
            const ruleHint =
              !employer || !rulesQuery.data || !item.description.trim()
                ? undefined
                : rule
                  ? rule.category.uuid === item.category_uuid
                    ? `Filed by ${employer.name}’s rule.`
                    : `${employer.name}’s rule files this under ${rule.category.path}; this line item goes under its own category, and the rule stays as it is.`
                  : `No rule for this description yet: saving makes one with this line item’s category.`;
            return (
              <Box key={row.id} p="3" className="border border-[var(--hairline)] rounded-[var(--radius-3)]" role="group" aria-label={`Line item ${index + 1}`}>
                <Flex direction="column" gap="3">
                  <Flex align="center" justify="between" gap="2">
                    <Text size="2" weight="medium" color="gray">
                      Line item {index + 1}
                      {category ? ` · ${category.group.name}` : ''}
                    </Text>
                    <IconButton
                      type="button"
                      variant="ghost"
                      color="gray"
                      aria-label={`Remove line item ${index + 1}`}
                      disabled={lineArray.fields.length === 1}
                      onClick={() => lineArray.remove(index)}
                    >
                      <Trash2 size={15} />
                    </IconButton>
                  </Flex>
                  <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
                    <FormField label="Category" htmlFor={lineId('category')} labelId={lineId('category-label')} required error={errorsHere?.category_uuid?.message}>
                      <Controller
                        control={control}
                        name={`line_items.${index}.category_uuid`}
                        render={({ field }) => (
                          <PaycheckCategoryPicker
                            id={lineId('category')}
                            aria-labelledby={lineId('category-label')}
                            aria-describedby={fieldErrorDescribedBy(lineId('category'), errorsHere?.category_uuid)}
                            categories={categories}
                            value={field.value}
                            onChange={(uuid, chosen) => {
                              field.onChange(uuid);
                              fileLineItem(index, uuid, chosen.group.effect, 'chosen', setValue);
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
                        {...register(`line_items.${index}.description`, { onBlur: () => fileByRule(getValues(`line_items.${index}`), index, rules, setValue) })}
                        {...fieldErrorProps(lineId('description'), errorsHere?.description, ruleHint ? fieldHintId(lineId('description')) : null)}
                      />
                    </FormField>
                    <FormField label="Amount" htmlFor={lineId('amount')} required error={errorsHere?.amount?.message}>
                      <Controller
                        control={control}
                        name={`line_items.${index}.amount`}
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
                        name={`line_items.${index}.ytd_amount`}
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
                    {hours && (
                      <>
                        <FormField label="Hours" htmlFor={lineId('hours')} error={errorsHere?.hours?.message}>
                          <TextField.Root
                            id={lineId('hours')}
                            size="3"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="Optional"
                            {...register(`line_items.${index}.hours`)}
                            {...fieldErrorProps(lineId('hours'), errorsHere?.hours)}
                          />
                        </FormField>
                        <FormField label="Rate" htmlFor={lineId('rate')} error={errorsHere?.rate?.message}>
                          <Controller
                            control={control}
                            name={`line_items.${index}.rate`}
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
            <Button type="button" size="2" variant="soft" onClick={() => lineArray.append(createDefaultPaycheckLineItem())}>
              <Plus size={14} aria-hidden="true" />
              Add line item
            </Button>
          </Flex>
        </Flex>

        <FormSection title="Notes" columns={1}>
          <FormField label="Notes" htmlFor={id('notes')} error={errors.notes?.message}>
            <TextArea id={id('notes')} size="3" rows={3} maxLength={1000} {...register('notes')} {...fieldErrorProps(id('notes'), errors.notes)} />
          </FormField>
        </FormSection>

        {refusal && <PayYearRefusalNotice refusal={refusal} />}

        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(cancelPath)}>
            Cancel
          </Button>
          <Button size="3" type="submit" loading={saving} disabled={locked}>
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
