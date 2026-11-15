import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Controller, useForm, useWatch, type Control, type DefaultValues, type FieldValues, type Path, type PathValue } from 'react-hook-form';
import { Box, Button, Flex, Select, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import PageHeader from '../PageHeader';
import { PageStack } from '../PageContainer';
import InvestmentEventTabs from '../InvestmentEventTabs';
import FormCard from '../FormCard';
import FormSection, { FormField, ToggleField } from '../FormSection';
import FormActions from '../FormActions';
import CurrencyInput from '../CurrencyInput';
import RadixDatePicker from '../RadixDatePicker';
import FieldError, { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { optionalAmountInput, nullableAmountInput } from '../forms/optionalAmount';
import { useAccountsQuery } from '../../hooks/queries/accounts';
import { useSecuritiesQuery } from '../../hooks/queries/investments';
import { logger } from '../../utils/logger';
import { apiErrorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import {
  formProblemId,
  investmentEventProblems,
  investmentEventResolver,
  shownFields,
  textFor,
  type AmountSpec,
  type DecimalSpec,
  type FieldSpec,
  type InvestmentEventConfig,
  type OptionLists,
  type SelectSpec,
  type ValueFieldSpec,
} from './investmentEventForm';

/**
 * The investment event pages' one form: the header, the event-type tabs (links between the
 * six pages, InvestmentEventTabs) and a card of the fields the config lists
 * (investmentEventConfigs.tsx), on react-hook-form. See investmentEventForm.ts for how a
 * submit is checked. A page renders it inside its PageContainer.
 */

/** Where the six pages sit, above each one's title. */
const EYEBROW = 'Investments · Record event';

/**
 * A segmented choice's buttons, the chosen one in the primary fill and the others secondary
 * (as a pill's are, templateStyles' pillProps, with a field's corners): apart, and wrapping, on
 * a narrow screen; joined into one bar (square inner corners, one hairline between two) where
 * the form is wide enough for all six of an action's kinds.
 */
const CHOSEN_SEGMENT = { variant: 'solid' } as const;
const OTHER_SEGMENT = { variant: 'soft', color: 'gray' } as const;
const SEGMENT =
  'lg:rounded-none! lg:first:rounded-l-[var(--radius-2)]! lg:last:rounded-r-[var(--radius-2)]! lg:not-first:-ml-px lg:aria-pressed:z-1';

/** Focuses a control by id, or the first focusable control inside it (a date picker's button). */
const focusControl = (id: string) => {
  const element = document.getElementById(id);
  if (!element) return;
  const target = element.matches('input, button, textarea, [tabindex]')
    ? element
    : element.querySelector<HTMLElement>('input, button, textarea, [tabindex]');
  (target ?? element).focus();
};

interface FieldProps<T extends FieldValues, C> {
  control: Control<T>;
  values: T;
  context: C;
  lists: OptionLists;
  shown: (id: string) => string | null;
}

const noteFor = <T,>(spec: { note?: string | ((values: T) => string) }, values: T): { hint?: string } =>
  spec.note === undefined ? {} : { hint: textFor(spec.note, values) };

/** A share count or ratio box: text, sent as typed. */
function DecimalControl<T extends FieldValues, C>({ spec, control, values, problem }: { spec: DecimalSpec<T, C>; control: Control<T>; values: T; problem: string | null }) {
  return (
    <Controller
      control={control}
      name={spec.name}
      render={({ field }) => (
        <TextField.Root
          id={spec.id}
          size="3"
          type="number"
          min="0"
          step={spec.step}
          {...(spec.max !== undefined ? { max: spec.max } : {})}
          {...(spec.placeholder !== undefined ? { placeholder: spec.placeholder } : {})}
          {...(spec.labelHidden ? { 'aria-label': textFor(spec.label, values) } : {})}
          value={(field.value as string | undefined) ?? ''}
          onChange={(e) => field.onChange(e.target.value)}
          onBlur={field.onBlur}
          {...fieldErrorProps(spec.id, problem)}
        />
      )}
    />
  );
}

/** An amount or a price, in CurrencyInput: NaN when unreadable; an optional one is 0 when empty, a required one null. */
function AmountControl<T extends FieldValues, C>({ spec, control, problem }: { spec: AmountSpec<T, C>; control: Control<T>; problem: string | null }) {
  return (
    <Controller
      control={control}
      name={spec.name}
      render={({ field }) =>
        spec.optional ? (
          <CurrencyInput id={spec.id} decimals={spec.decimals} {...optionalAmountInput(field)} {...fieldErrorProps(spec.id, problem)} />
        ) : (
          <CurrencyInput
            id={spec.id}
            ref={field.ref}
            decimals={spec.decimals}
            {...nullableAmountInput(field.value as number | null, (amount) => field.onChange(amount))}
            onBlur={field.onBlur}
            {...fieldErrorProps(spec.id, problem)}
          />
        )
      }
    />
  );
}

/**
 * A select's few choices as a row of buttons, the chosen one filled: every choice in sight,
 * wrapping on a narrow screen (an action's six kinds don't fit a phone as one bar).
 */
function SegmentedChoice<T extends FieldValues, C>({ spec, control, values, lists }: FieldProps<T, C> & { spec: SelectSpec<T, C> }) {
  return (
    <Controller
      control={control}
      name={spec.name}
      render={({ field }) => (
        <Flex id={spec.id} role="group" aria-labelledby={`${spec.id}-label`} gap={{ initial: '1', lg: '0' }} wrap="wrap">
          {spec.options(lists, values).map((option) => (
            <Button
              key={option.value}
              type="button"
              size="3"
              {...(option.value === field.value ? CHOSEN_SEGMENT : OTHER_SEGMENT)}
              className={SEGMENT}
              aria-pressed={option.value === field.value}
              onClick={() => field.onChange(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </Flex>
      )}
    />
  );
}

function ValueField<T extends FieldValues, C>(props: FieldProps<T, C> & { spec: ValueFieldSpec<T, C> }) {
  const { spec, control, values, lists, shown } = props;
  const label = textFor(spec.label, values);
  const problem = shown(spec.id);
  const required = spec.required === true;

  switch (spec.kind) {
    case 'select':
      if (spec.segmented) {
        return (
          <FormField label={label} htmlFor={spec.id} labelId={`${spec.id}-label`} span="full" required={required} error={problem} {...noteFor(spec, values)}>
            <SegmentedChoice {...props} spec={spec} />
          </FormField>
        );
      }
      return (
        <FormField label={label} htmlFor={spec.id} required={required} error={problem} {...noteFor(spec, values)}>
          <Controller
            control={control}
            name={spec.name}
            render={({ field }) => (
              <Select.Root size="3" value={field.value as string} onValueChange={field.onChange}>
                <Select.Trigger
                  id={spec.id}
                  {...(spec.placeholder !== undefined ? { placeholder: spec.placeholder } : {})}
                  {...fieldErrorProps(spec.id, problem)}
                />
                <Select.Content>
                  {spec.options(lists, values).map((option) => <Select.Item key={option.value} value={option.value}>{option.label}</Select.Item>)}
                </Select.Content>
              </Select.Root>
            )}
          />
        </FormField>
      );
    case 'date': {
      const describedBy = fieldErrorDescribedBy(spec.id, problem);
      return (
        <FormField label={label} htmlFor={spec.id} labelId={`${spec.id}-label`} required={required} error={problem}>
          <Controller
            control={control}
            name={spec.name}
            render={({ field }) => (
              <RadixDatePicker
                id={spec.id}
                size="3"
                aria-labelledby={`${spec.id}-label`}
                value={field.value as string}
                onChange={field.onChange}
                {...(describedBy !== undefined ? { 'aria-describedby': describedBy } : {})}
              />
            )}
          />
        </FormField>
      );
    }
    case 'decimal':
      return (
        <FormField label={label} htmlFor={spec.id} required={required} error={problem} {...noteFor(spec, values)}>
          <DecimalControl spec={spec} control={control} values={values} problem={problem} />
        </FormField>
      );
    case 'amount':
      return (
        <FormField label={label} htmlFor={spec.id} required={required} error={problem} {...noteFor(spec, values)}>
          <AmountControl spec={spec} control={control} problem={problem} />
        </FormField>
      );
    case 'switch':
      return (
        <Controller
          control={control}
          name={spec.name}
          render={({ field }) => (
            <ToggleField id={spec.id} label={label} checked={field.value as boolean} onCheckedChange={field.onChange} {...noteFor(spec, values)} />
          )}
        />
      );
    case 'text':
      return (
        <FormField label={label} htmlFor={spec.id} required={required} error={problem}>
          <Controller
            control={control}
            name={spec.name}
            render={({ field }) => (
              <TextField.Root
                id={spec.id}
                size="3"
                value={field.value as string}
                onChange={(e) => field.onChange(e.target.value)}
                onBlur={field.onBlur}
                {...(spec.placeholder !== undefined ? { placeholder: spec.placeholder } : {})}
                {...fieldErrorProps(spec.id, problem)}
              />
            )}
          />
        </FormField>
      );
  }
}

function Field<T extends FieldValues, C>(props: FieldProps<T, C> & { spec: FieldSpec<T, C> }) {
  const { spec, control, values, context, shown } = props;
  if (spec.kind === 'custom') {
    const drawn = spec.render({ control, values, context, shown });
    return spec.cell ? <>{drawn}</> : <Box gridColumn="1 / -1" minWidth="0">{drawn}</Box>;
  }
  if (spec.kind === 'ratio') {
    const parts = spec.parts.filter((part) => part.when?.(values) ?? true);
    return (
      <FormField label={spec.label} htmlFor={spec.id} labelId={`${spec.id}-label`} {...(spec.note !== undefined ? { hint: spec.note } : {})}>
        <Flex align="center" gap="2" role="group" aria-labelledby={`${spec.id}-label`}>
          {parts.map((part, index) => (
            <React.Fragment key={part.id}>
              {index > 0 && <Text size="4" color="gray" aria-hidden="true">:</Text>}
              <Box flexGrow="1" flexBasis="0" minWidth="0">
                <DecimalControl spec={part} control={control} values={values} problem={shown(part.id)} />
              </Box>
            </React.Fragment>
          ))}
        </Flex>
        {parts.map((part) => <FieldError key={part.id} fieldId={part.id} message={shown(part.id)} />)}
      </FormField>
    );
  }
  return <ValueField {...props} spec={spec} />;
}

export function InvestmentEventForm<T extends FieldValues, C, B>({ config }: { config: InvestmentEventConfig<T, C, B> }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const accountsQuery = useAccountsQuery(false, { enabled: config.accounts === true });
  const securitiesQuery = useSecuritiesQuery(config.allSecurities ?? false);
  const accounts = accountsQuery.data ?? EMPTY_LIST;
  const securities = securitiesQuery.data ?? EMPTY_LIST;
  const lists = useMemo<OptionLists>(() => ({ accounts, securities }), [accounts, securities]);
  const listsLoaded = securitiesQuery.isSuccess && (config.accounts !== true || accountsQuery.isSuccess);
  const send = config.useSend();

  const [defaultValues] = useState(() => config.defaults(params));
  const { control, handleSubmit, getValues, setValue, formState: { submitCount, isSubmitting } } = useForm<T, C>({
    defaultValues: defaultValues as DefaultValues<T>,
    // Given anew each render (react-hook-form reads the latest), with this render's lookups
    // (below) as its context: it runs only when a submit or a change is checked, after them.
    resolver: (submitted) => investmentEventResolver(config)(submitted, lookups),
    // The first field with a problem is focused by its id, after the render that shows it.
    shouldFocusError: false,
  });
  // Every value, from the first render on (the default values until a field changes).
  const values = useWatch({ control }) as T;
  // What else the form reads for its values (a sale's open lots).
  const lookups = config.useLookups(values);

  // A choice the address carried that this form's lists don't offer (a security no longer held,
  // from the price form's longer list; an account that isn't an investment account) is dropped
  // once the lists are in: its select would show nothing chosen while the form sent it.
  const carriedChecked = useRef(false);
  useEffect(() => {
    if (!listsLoaded || carriedChecked.current) return;
    carriedChecked.current = true;
    const current = getValues();
    for (const spec of shownFields(config.fields, current)) {
      if (spec.kind !== 'select') continue;
      const chosen = (current as Record<string, unknown>)[spec.name];
      if (typeof chosen !== 'string' || chosen === '') continue;
      if (!spec.options(lists, current).some((option) => option.value === chosen)) setValue(spec.name, '' as PathValue<T, Path<T>>);
    }
  }, [listsLoaded, config, lists, getValues, setValue]);

  // The account and security chosen stay in the address, so the event-type tabs (which keep the
  // query string) open the next form with them.
  const address = config.address?.(values);
  const account = address?.account;
  const security = address?.security;
  useEffect(() => {
    const next = new URLSearchParams(params);
    let changed = false;
    for (const [key, value] of [['account', account], ['security', security]] as const) {
      if (value === undefined || (next.get(key) ?? '') === value) continue;
      if (value) next.set(key, value);
      else next.delete(key);
      changed = true;
    }
    if (changed) setParams(next, { replace: true });
  }, [account, security, params, setParams]);

  const problems = useMemo(() => new Map(investmentEventProblems(config, values, lookups)), [config, values, lookups]);
  const live = useMemo(
    () => new Set(shownFields(config.fields, values).filter((spec) => spec.kind !== 'custom' && spec.live).map((spec) => spec.id)),
    [config, values],
  );
  // None until a submit is tried (a live field's from the start); then they follow the fields.
  const shown = (id: string): string | null => (submitCount > 0 || live.has(id) ? problems.get(id) ?? null : null);

  // Focus after the render that shows the messages, so the field is read with its own.
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (focusRequest) focusControl(focusRequest.id);
  }, [focusRequest]);

  const onValid = async (submitted: T) => {
    try {
      await send(config.toRequest(submitted, lookups), submitted);
      toast.success(config.successMessage);
      navigate(config.backPath);
    } catch (err) {
      logger.error({ err }, config.failureMessage);
      toast.error(apiErrorMessage(err, config.failureMessage));
    }
  };
  const onInvalid = () => {
    const first = investmentEventProblems(config, getValues(), lookups)[0];
    if (first) setFocusRequest({ id: first[0] });
  };

  const formId = formProblemId(config.id);
  const fieldProps = { control, values, context: lookups, lists, shown };
  return (
    <>
      <PageHeader
        eyebrow={EYEBROW}
        title={config.title}
        {...(config.subtitle !== undefined ? { subtitle: config.subtitle } : {})}
        backPath={config.backPath}
      />
      <PageStack>
        <InvestmentEventTabs />
        <FormCard onSubmit={handleSubmit(onValid, onInvalid)}>
          <FormSection>
            {config.fields.filter((spec) => spec.when?.(values) ?? true).map((spec) => <Field key={spec.id} {...fieldProps} spec={spec} />)}
          </FormSection>
          {shown(formId) && (
            <Box id={formId} tabIndex={-1}>
              <FieldError fieldId={formId} message={shown(formId)} />
            </Box>
          )}
          <FormActions>
            <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(config.backPath)}>Cancel</Button>
            <Button size="3" type="submit" disabled={isSubmitting}>{config.submitLabel}</Button>
          </FormActions>
        </FormCard>
      </PageStack>
    </>
  );
}

export default InvestmentEventForm;
