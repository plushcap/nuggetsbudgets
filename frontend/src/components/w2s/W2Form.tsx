import React, { useId, useMemo, useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type Control, type FieldError, type Path } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate } from 'react-router-dom';
import { Box, Button, Flex, Grid, Heading, IconButton, Link as TextLink, Select, Text, TextArea, TextField } from '@radix-ui/themes';
import { Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { W2_BOX12_CODES, W2_BOX13_FLAGS, W2_LINES_MAX, type EmployerResponse, type W2AmountBox, type W2Response } from '@nuggets/shared';
import { useCreateW2Mutation, useEmployersQuery, useHouseholdPeopleQuery, useUpdateW2Mutation } from '../../hooks/queries';
import { createDefaultW2Box12Line, createDefaultW2Box14Line, createDefaultW2StateLocalLine, type W2FormData } from '../../types/forms';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage, errorCode, errorResponseData } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { W2_BOX13_NAMES, W2_OTHER_BOXES, W2_WAGE_AND_TAX_BOXES, box12CodeLabel, boxLabel, formLineCount, formLineOf, w2Body } from '../../utils/w2s';
import { payYearClosedRefusal, type PayYearRefusal } from '../../utils/payYears';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import FormCard from '../FormCard';
import FormSection, { FORM_GRID, FormField, fieldHintId } from '../FormSection';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import SettingsCheckField from '../SettingsCheckField';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';
import { UNREADABLE_AMOUNT_MESSAGE, nullableAmountInput, refuseAmountPastColumn } from '../forms/optionalAmount';
import { SMALL_TEXT } from '../templateStyles';
import EmployerDialog from '../paychecks/EmployerDialog';
import { PayYearRefusalNotice } from '../payYears/PayYearLock';

/** An EIN as the form takes it: blank, "12-3456789" as printed, or its nine digits. */
const EIN_TEXT = /^(?:[0-9]{2}-?[0-9]{7})?$/;
export const EIN_MESSAGE = 'An EIN is 9 digits, as printed: 12-3456789.';

/** Under a W-2 the server says is recorded already: where the sequence field points. */
export const SECOND_W2_MESSAGE = 'Or, for a second W-2 from this employer for the year, make this one 2.';

/** A box that may be blank (0). Text CurrencyInput can't read is NaN, refused here. */
const NEVER_NEGATIVE = 'A box is never negative: enter it as the W-2 prints it.';
const boxAmount = z
  .number({ error: UNREADABLE_AMOUNT_MESSAGE })
  .nullable()
  .refine((amount) => amount === null || amount >= 0, NEVER_NEGATIVE)
  .superRefine(refuseAmountPastColumn);
/** A line's amount: a box 12 or 14 line has one. */
const lineAmount = z
  .number({ error: 'Enter the amount as printed, like 1,234.56.' })
  .refine((amount) => amount >= 0, NEVER_NEGATIVE)
  .superRefine(refuseAmountPastColumn);

const amountBoxes = Object.fromEntries([...W2_WAGE_AND_TAX_BOXES, ...W2_OTHER_BOXES].map((field) => [field, boxAmount])) as Record<W2AmountBox, typeof boxAmount>;

/** The form's own checks, before anything is sent; the server checks the same and more. */
export const w2FormSchema = z.object({
  person_uuid: z.string().min(1, 'Choose whose W-2 it is.'),
  employer_uuid: z.string().min(1, 'Choose the employer.'),
  tax_year: z.string().refine((value) => /^\d{4}$/.test(value.trim()) && Number(value) >= 1970 && Number(value) <= 2100, 'Enter the tax year, such as 2025.'),
  sequence: z.string().refine((value) => /^\d{1,2}$/.test(value.trim()) && Number(value) >= 1, 'A W-2 number from 1 to 99: 2 for a second W-2 from the employer for the year.'),
  employer_ein: z.string().refine((value) => EIN_TEXT.test(value.trim()), EIN_MESSAGE),
  corrected: z.boolean(),
  ...amountBoxes,
  statutory_employee: z.boolean(),
  retirement_plan: z.boolean(),
  third_party_sick_pay: z.boolean(),
  box12: z.array(
    z.object({
      code: z.string().refine((code) => code !== '', 'Choose the box 12 code.'),
      amount: lineAmount,
    }),
  ),
  box14: z.array(
    z.object({
      label: z
        .string()
        .refine((label) => label.trim() !== '', 'Enter the label as printed, such as SDI.')
        .refine((label) => label.trim().length <= 100, 'A label must be 100 characters or fewer.'),
      amount: lineAmount,
    }),
  ),
  state_local: z.array(
    z
      .object({
        state: z.string().refine((state) => /^(?:[A-Za-z]{2})?$/.test(state.trim()), 'A state is its two-letter code, such as CA.'),
        employer_state_id: z.string().refine((id) => id.trim().length <= 30, 'The employer’s state ID number must be 30 characters or fewer.'),
        state_wages: boxAmount,
        state_income_tax: boxAmount,
        local_wages: boxAmount,
        local_income_tax: boxAmount,
        locality: z.string().refine((name) => name.trim().length <= 60, 'A locality’s name must be 60 characters or fewer.'),
      })
      .refine((line) => line.state.trim() !== '' || line.locality.trim() !== '', {
        message: 'Name the state (box 15), the locality (box 20), or both.',
        path: ['state'],
      }),
  ),
  notes: z.string().max(1000, 'Notes must be 1000 characters or fewer.'),
});

/** An amount box: CurrencyInput for a field holding a number, or null for blank. */
const AmountInput: React.FC<{
  control: Control<W2FormData>;
  name: Path<W2FormData>;
  id: string;
  error: FieldError | undefined;
}> = ({ control, name, id, error }) => (
  <Controller
    control={control}
    name={name}
    render={({ field }) => (
      <CurrencyInput
        id={id}
        ref={field.ref}
        hideOwnHint
        {...nullableAmountInput(field.value as number | null, field.onChange)}
        onBlur={field.onBlur}
        {...fieldErrorProps(id, error)}
      />
    )}
  />
);

/** A repeating box's heading, the sentence under it, its lines and the button that adds one. */
const LineSection: React.FC<{
  title: string;
  description: string;
  addLabel: string;
  onAdd: () => void;
  full: boolean;
  children: React.ReactNode;
}> = ({ title, description, addLabel, onAdd, full, children }) => (
  <Flex direction="column" gap="3">
    <Flex direction="column" gap="1">
      <Heading as="h3" className="caps-label text-[var(--gold-label)]">
        {title}
      </Heading>
      <Text as="p" color="gray" className={SMALL_TEXT}>
        {description}
      </Text>
    </Flex>
    {children}
    <Flex align="center" gap="3" wrap="wrap">
      <Button type="button" size="2" variant="soft" onClick={onAdd} disabled={full}>
        <Plus size={14} aria-hidden="true" />
        {addLabel}
      </Button>
      {full && (
        <Text size="1" color="gray">
          A W-2 has at most {W2_LINES_MAX} lines here.
        </Text>
      )}
    </Flex>
  </Flex>
);

/** One line of a repeating box: a bordered group with its name and a remove button. */
const LineBox: React.FC<{
  name: string;
  onRemove: () => void;
  children: React.ReactNode;
}> = ({ name, onRemove, children }) => (
  <Box p="3" className="border border-[var(--hairline)] rounded-[var(--radius-3)]" role="group" aria-label={name}>
    <Flex direction="column" gap="3">
      <Flex align="center" justify="between" gap="2">
        <Text size="2" weight="medium" color="gray">
          {name}
        </Text>
        <IconButton type="button" variant="ghost" color="gray" aria-label={`Remove ${name.toLowerCase()}`} onClick={onRemove}>
          <Trash2 size={15} />
        </IconButton>
      </Flex>
      <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="3" className={FORM_GRID}>
        {children}
      </Grid>
    </Flex>
  </Box>
);

interface W2FormProps {
  /** The W-2 being edited; left out to add one. */
  w2?: W2Response | undefined;
  /** Where Cancel goes. */
  cancelPath: string;
  /** The form's first values. */
  initial: W2FormData;
  /** Its pay year is closed: the page says so, and the form can't be saved (the server would refuse it). */
  locked?: boolean;
}

/**
 * The add and edit W-2 form, laid out as the W-2 reads: who and from whom, the tax year, box b
 * and whether it is a W-2c; boxes 1-6 in their pairs, then 7, 8, 10 and 11; box 12's codes, box
 * 13's checkboxes, box 14's lines, and the lines of boxes 15-20; notes. Each box as printed (never
 * negative), a blank box 0. Saving replaces every field and line. A save into a closed pay year
 * (or out of one) is refused, 409 PAY_YEAR_CLOSED: the form says so, with the server's words and
 * a link to that year.
 */
const W2Form: React.FC<W2FormProps> = ({ w2, cancelPath, initial, locked = false }) => {
  const navigate = useNavigate();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const create = useCreateW2Mutation();
  const update = useUpdateW2Mutation();
  const [addingEmployer, setAddingEmployer] = useState(false);
  const [sequenceShown, setSequenceShown] = useState(initial.sequence.trim() !== '1');
  /** The W-2 the server says this one is already (its uuid), after a refused save. */
  const [recorded, setRecorded] = useState<string | null>(null);
  /** The last save, refused because a pay year it touches is closed. */
  const [refusal, setRefusal] = useState<PayYearRefusal | null>(null);

  const peopleQuery = useHouseholdPeopleQuery();
  const people = peopleQuery.data?.people ?? EMPTY_LIST;
  const employersQuery = useEmployersQuery(true);
  const allEmployers = employersQuery.data ?? EMPTY_LIST;

  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    setError,
    formState: { errors },
  } = useForm<W2FormData>({
    defaultValues: initial,
    resolver: zodResolver(w2FormSchema) as never,
  });
  const box12 = useFieldArray({ control, name: 'box12' });
  const box14 = useFieldArray({ control, name: 'box14' });
  const stateLocal = useFieldArray({ control, name: 'state_local' });
  const employerUuid = useWatch({ control, name: 'employer_uuid' });
  const sequence = useWatch({ control, name: 'sequence' });

  // An archived employer is offered only to the W-2 that has it already.
  const employers = useMemo(() => allEmployers.filter((e) => !e.archived || e.uuid === employerUuid), [allEmployers, employerUuid]);
  const lineCount = box12.fields.length + box14.fields.length + stateLocal.fields.length;
  const full = lineCount >= W2_LINES_MAX;
  const showSequence = sequenceShown || sequence.trim() !== '1' || errors.sequence !== undefined;

  /** The employer chosen: its EIN goes in box b when box b is blank. */
  const chooseEmployer = (employer: EmployerResponse | undefined) => {
    if (employer?.ein && getValues('employer_ein').trim() === '') setValue('employer_ein', employer.ein, { shouldDirty: true });
  };

  const save = async (values: W2FormData) => {
    setRecorded(null);
    setRefusal(null);
    if (formLineCount(values) > W2_LINES_MAX) {
      toast.error(`A W-2 has at most ${W2_LINES_MAX} lines here: remove some.`);
      return;
    }
    try {
      const body = w2Body(values);
      const saved = w2 ? await update.mutateAsync({ uuid: w2.uuid, body }) : await create.mutateAsync(body);
      toast.success(w2 ? 'W-2 saved' : 'W-2 added');
      navigate(`/paychecks/w2s/${saved.uuid}`);
    } catch (error) {
      logger.error({ err: error, w2Uuid: w2?.uuid }, 'Failed to save W-2');
      const code = errorCode(error);
      const data = errorResponseData(error);
      const closed = payYearClosedRefusal(error);
      if (closed) {
        setRefusal(closed);
        return;
      }
      if (code === 'W2_ALREADY_RECORDED') {
        setRecorded(typeof data?.uuid === 'string' ? data.uuid : '');
        setError('sequence', { message: SECOND_W2_MESSAGE });
        return;
      }
      const field = typeof data?.field === 'string' ? data.field : '';
      if (code === 'INVALID_REFERENCE' && field === 'person_uuid') {
        void peopleQuery.refetch();
        setError('person_uuid', {
          message: 'This person isn’t in the household any more: choose another.',
        });
        return;
      }
      if (code === 'INVALID_REFERENCE' && field === 'employer_uuid') {
        void employersQuery.refetch();
        setError('employer_uuid', {
          message: 'This employer isn’t there any more: choose another.',
        });
        return;
      }
      if (code === 'INVALID_AMOUNT') {
        const message = apiErrorMessage(error, 'This amount can’t be kept.');
        const line = formLineOf(values, field);
        if (line && line.key) {
          setError(`${line.list}.${line.index}.${line.key}` as Path<W2FormData>, { message });
          return;
        }
        if ((W2_WAGE_AND_TAX_BOXES as readonly string[]).includes(field) || (W2_OTHER_BOXES as readonly string[]).includes(field)) {
          setError(field as W2AmountBox, { message });
          return;
        }
      }
      toast.error(apiErrorMessage(error, 'Failed to save the W-2'));
    }
  };

  if (peopleQuery.isLoading || employersQuery.isLoading) return <PageLoader label="Loading the form…" />;

  const saving = create.isPending || update.isPending;
  const amountField = (field: W2AmountBox) => (
    <FormField key={field} label={boxLabel(field)} htmlFor={id(field)} error={errors[field]?.message}>
      <AmountInput control={control} name={field} id={id(field)} error={errors[field]} />
    </FormField>
  );

  return (
    <>
      <FormCard onSubmit={(event) => void handleSubmit(save)(event)} label={w2 ? 'Edit W-2' : 'Add W-2'}>
        <Notice tone="neutral">Enter the boxes as printed. Never enter the Social Security number (box a).</Notice>

        <FormSection title="The W-2">
          {people.length === 0 && (
            <Box gridColumn="1 / -1">
              <Notice tone="warn" title="No household people yet">
                A W-2 is a household person&apos;s. Add the earners in{' '}
                <TextLink asChild>
                  <Link to="/settings/household-people">Settings → Household people</Link>
                </TextLink>{' '}
                first.
              </Notice>
            </Box>
          )}
          <FormField label="Person (the employee)" htmlFor={id('person')} required error={errors.person_uuid?.message}>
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
                <FormSelectRoot
                  size="3"
                  value={field.value}
                  onValueChange={(uuid) => {
                    field.onChange(uuid);
                    chooseEmployer(allEmployers.find((e) => e.uuid === uuid));
                  }}
                >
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
          <FormField
            label="Tax year"
            htmlFor={id('tax-year')}
            required
            error={errors.tax_year?.message}
            hint={
              showSequence ? undefined : (
                <Button type="button" size="1" variant="ghost" onClick={() => setSequenceShown(true)}>
                  A second W-2 from this employer for the year?
                </Button>
              )
            }
          >
            <TextField.Root
              id={id('tax-year')}
              size="3"
              inputMode="numeric"
              maxLength={4}
              autoComplete="off"
              {...register('tax_year')}
              {...fieldErrorProps(id('tax-year'), errors.tax_year)}
            />
          </FormField>
          {showSequence && (
            <FormField
              label="W-2 number"
              htmlFor={id('sequence')}
              required
              error={errors.sequence?.message}
              hint="1 for the employer’s W-2 of the year; 2 for a second one (more than four box 12 codes, or a second EIN)."
            >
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
          )}
          <FormField label="b · Employer identification number (EIN)" htmlFor={id('ein')} error={errors.employer_ein?.message} hint="As printed in box b: 12-3456789.">
            <TextField.Root
              id={id('ein')}
              size="3"
              maxLength={10}
              autoComplete="off"
              placeholder="12-3456789"
              {...register('employer_ein')}
              {...fieldErrorProps(id('ein'), errors.employer_ein, fieldHintId(id('ein')))}
            />
          </FormField>
          <Controller
            control={control}
            name="corrected"
            render={({ field }) => (
              <SettingsCheckField
                id={id('corrected')}
                label="Corrected (W-2c)"
                hint="These are a W-2c’s corrected figures."
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            )}
          />
        </FormSection>

        <FormSection title="Wages and taxes">{W2_WAGE_AND_TAX_BOXES.map(amountField)}</FormSection>

        <FormSection
          title="Other boxes"
          description="Boxes 7, 8, 10 and 11, when the W-2 prints them."
          collapsible
          defaultOpen={W2_OTHER_BOXES.some((field) => initial[field] !== null)}
          forceOpen={W2_OTHER_BOXES.some((field) => errors[field] !== undefined)}
        >
          {W2_OTHER_BOXES.map(amountField)}
        </FormSection>

        <LineSection
          title="Box 12"
          description="Each code and its amount, as printed: D is a 401(k)’s elective deferrals, DD the cost of health coverage."
          addLabel="Add a box 12 code"
          onAdd={() => box12.append(createDefaultW2Box12Line())}
          full={full}
        >
          {box12.fields.map((row, index) => {
            const lineId = (name: string) => id(`box12-${index}-${name}`);
            const lineErrors = errors.box12?.[index];
            return (
              <LineBox key={row.id} name={`Box 12 line ${index + 1}`} onRemove={() => box12.remove(index)}>
                <FormField label="Code" htmlFor={lineId('code')} required error={lineErrors?.code?.message}>
                  <Controller
                    control={control}
                    name={`box12.${index}.code`}
                    render={({ field }) => (
                      <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                        <Select.Trigger id={lineId('code')} placeholder="Choose a code" {...fieldErrorProps(lineId('code'), lineErrors?.code)} />
                        <Select.Content>
                          {W2_BOX12_CODES.map((code) => (
                            <Select.Item key={code} value={code}>
                              {box12CodeLabel(code)}
                            </Select.Item>
                          ))}
                        </Select.Content>
                      </FormSelectRoot>
                    )}
                  />
                </FormField>
                <FormField label="Amount" htmlFor={lineId('amount')} required error={lineErrors?.amount?.message}>
                  <AmountInput control={control} name={`box12.${index}.amount`} id={lineId('amount')} error={lineErrors?.amount} />
                </FormField>
              </LineBox>
            );
          })}
        </LineSection>

        <FormSection title="Box 13" columns={1}>
          {W2_BOX13_FLAGS.map((flag) => (
            <Controller
              key={flag}
              control={control}
              name={flag}
              render={({ field }) => <SettingsCheckField id={id(flag)} label={W2_BOX13_NAMES[flag]} checked={field.value} onCheckedChange={field.onChange} />}
            />
          ))}
        </FormSection>

        <LineSection
          title="Box 14 · Other"
          description="Each line the employer printed, with its own label (SDI, UNION DUES) and amount."
          addLabel="Add a box 14 line"
          onAdd={() => box14.append(createDefaultW2Box14Line())}
          full={full}
        >
          {box14.fields.map((row, index) => {
            const lineId = (name: string) => id(`box14-${index}-${name}`);
            const lineErrors = errors.box14?.[index];
            return (
              <LineBox key={row.id} name={`Box 14 line ${index + 1}`} onRemove={() => box14.remove(index)}>
                <FormField label="Label" htmlFor={lineId('label')} required error={lineErrors?.label?.message}>
                  <TextField.Root
                    id={lineId('label')}
                    size="3"
                    maxLength={100}
                    autoComplete="off"
                    placeholder="e.g. SDI"
                    {...register(`box14.${index}.label`)}
                    {...fieldErrorProps(lineId('label'), lineErrors?.label)}
                  />
                </FormField>
                <FormField label="Amount" htmlFor={lineId('amount')} required error={lineErrors?.amount?.message}>
                  <AmountInput control={control} name={`box14.${index}.amount`} id={lineId('amount')} error={lineErrors?.amount} />
                </FormField>
              </LineBox>
            );
          })}
        </LineSection>

        <LineSection
          title="State and local · Boxes 15–20"
          description="Each printed line: its state or its locality, or both, with what the line shows."
          addLabel="Add a state or local line"
          onAdd={() => stateLocal.append(createDefaultW2StateLocalLine())}
          full={full}
        >
          {stateLocal.fields.map((row, index) => {
            const lineId = (name: string) => id(`state-${index}-${name}`);
            const lineErrors = errors.state_local?.[index];
            return (
              <LineBox key={row.id} name={`State and local line ${index + 1}`} onRemove={() => stateLocal.remove(index)}>
                <FormField label="15 · State" htmlFor={lineId('state')} error={lineErrors?.state?.message}>
                  <TextField.Root
                    id={lineId('state')}
                    size="3"
                    maxLength={2}
                    autoComplete="off"
                    placeholder="e.g. CA"
                    {...register(`state_local.${index}.state`)}
                    {...fieldErrorProps(lineId('state'), lineErrors?.state)}
                  />
                </FormField>
                <FormField label="15 · Employer’s state ID number" htmlFor={lineId('state-id')} error={lineErrors?.employer_state_id?.message}>
                  <TextField.Root
                    id={lineId('state-id')}
                    size="3"
                    maxLength={30}
                    autoComplete="off"
                    {...register(`state_local.${index}.employer_state_id`)}
                    {...fieldErrorProps(lineId('state-id'), lineErrors?.employer_state_id)}
                  />
                </FormField>
                <FormField label="16 · State wages, tips, etc." htmlFor={lineId('state-wages')} error={lineErrors?.state_wages?.message}>
                  <AmountInput control={control} name={`state_local.${index}.state_wages`} id={lineId('state-wages')} error={lineErrors?.state_wages} />
                </FormField>
                <FormField label="17 · State income tax" htmlFor={lineId('state-tax')} error={lineErrors?.state_income_tax?.message}>
                  <AmountInput control={control} name={`state_local.${index}.state_income_tax`} id={lineId('state-tax')} error={lineErrors?.state_income_tax} />
                </FormField>
                <FormField label="18 · Local wages, tips, etc." htmlFor={lineId('local-wages')} error={lineErrors?.local_wages?.message}>
                  <AmountInput control={control} name={`state_local.${index}.local_wages`} id={lineId('local-wages')} error={lineErrors?.local_wages} />
                </FormField>
                <FormField label="19 · Local income tax" htmlFor={lineId('local-tax')} error={lineErrors?.local_income_tax?.message}>
                  <AmountInput control={control} name={`state_local.${index}.local_income_tax`} id={lineId('local-tax')} error={lineErrors?.local_income_tax} />
                </FormField>
                <FormField label="20 · Locality name" htmlFor={lineId('locality')} error={lineErrors?.locality?.message}>
                  <TextField.Root
                    id={lineId('locality')}
                    size="3"
                    maxLength={60}
                    autoComplete="off"
                    {...register(`state_local.${index}.locality`)}
                    {...fieldErrorProps(lineId('locality'), lineErrors?.locality)}
                  />
                </FormField>
              </LineBox>
            );
          })}
        </LineSection>

        <FormSection title="Notes" columns={1}>
          <FormField label="Notes" htmlFor={id('notes')} error={errors.notes?.message}>
            <TextArea id={id('notes')} size="3" rows={3} maxLength={1000} {...register('notes')} {...fieldErrorProps(id('notes'), errors.notes)} />
          </FormField>
        </FormSection>

        {recorded !== null && (
          <Notice
            tone="danger"
            title="This W-2 is already recorded"
            actions={
              recorded ? (
                <Button asChild size="2" variant="soft" color="gray">
                  <Link to={`/paychecks/w2s/${recorded}`}>Open that W-2</Link>
                </Button>
              ) : undefined
            }
          >
            A W-2 from this employer for this person and tax year is already recorded. Change that one (a W-2c replaces its figures), or, for a second W-2 from the employer for the
            year, make this one 2.
          </Notice>
        )}

        {refusal && <PayYearRefusalNotice refusal={refusal} />}

        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(cancelPath)}>
            Cancel
          </Button>
          <Button size="3" type="submit" loading={saving} disabled={locked}>
            {w2 ? 'Save changes' : 'Add W-2'}
          </Button>
        </FormActions>
      </FormCard>
      {/* Outside the form: a submit in the dialog's own form would reach this one through React's tree. */}
      <EmployerDialog
        open={addingEmployer}
        employer={null}
        onClose={() => setAddingEmployer(false)}
        onSaved={(saved) => {
          setValue('employer_uuid', saved.uuid, {
            shouldDirty: true,
            shouldValidate: true,
          });
          chooseEmployer(saved);
        }}
      />
    </>
  );
};

export default W2Form;
