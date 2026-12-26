import React from 'react';
import { Controller, type Control, type FieldError, type FieldPath, type FieldValues } from 'react-hook-form';
import { Select, Text, TextField } from '@radix-ui/themes';
import { z } from 'zod';
import FormSelectRoot from '../forms/FormSelectRoot';
import CurrencyInput from '../CurrencyInput';
import RadixDatePicker from '../RadixDatePicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { nullableAmountInput } from '../forms/optionalAmount';
import { FormField } from '../FormSection';
import { retirementAmountProblem, type RetirementModelPerson } from '@nuggets/shared';

/** The retirement dialogs' fields: numbers typed as text, choices, amounts. */

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/**
 * A number typed as text, from `min` to `max` with at most `decimals` places; `optional` takes ''
 * for none. The message names the field, as the server's would.
 */
export function numberText(label: string, min: number, max: number, { decimals = 2, optional = false }: { decimals?: number; optional?: boolean } = {}) {
  const message = decimals === 0 ? `${label}: a whole number from ${min} to ${max}` : `${label}: a number from ${min} to ${max}`;
  return z
    .string()
    .trim()
    .refine((value) => {
      if (value === '') return optional;
      if (!DECIMAL.test(value)) return false;
      const places = value.split('.')[1]?.length ?? 0;
      const n = Number(value);
      return places <= decimals && n >= min && n <= max;
    }, message);
}

/** A number text as a number, or null for ''. */
export const numberOf = (value: string): number | null => (value.trim() === '' ? null : Number(value));

/** An amount box's value: a number, refused when unreadable (NaN) and, unless optional, when empty. */
export function amountValue(label: string, { optional = false }: { optional?: boolean } = {}) {
  return z
    .number({ error: `${label}: enter an amount like 1,234.56` })
    .nullable()
    .refine((value) => optional || value !== null, `${label} is required`)
    .superRefine((value, context) => {
      // As the server says it: below zero, or more than a plan's money column holds.
      const problem = retirementAmountProblem(label, value === null || Number.isNaN(value) ? null : value);
      if (problem) context.addIssue({ code: 'custom', message: problem });
    });
}

/** An amount as the API takes it: text with 2 decimals, never a float's tail. */
export const amountText = (value: number | null): string | null => (value === null ? null : value.toFixed(2));

export interface Choice {
  value: string;
  label: string;
}

interface TextNumberFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: FieldPath<T>;
  id: string;
  label: string;
  error?: FieldError | undefined;
  hint?: React.ReactNode;
  /** After the box: "%", "years". */
  unit?: string;
  placeholder?: string;
}

/** A number typed into a text box (never type="number", whose wheel and locale change it). */
export function TextNumberField<T extends FieldValues>({ control, name, id, label, error, hint, unit, placeholder }: TextNumberFieldProps<T>) {
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error?.message}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <TextField.Root
            id={id}
            size="3"
            inputMode="decimal"
            value={String(field.value ?? '')}
            onChange={(event) => field.onChange(event.target.value)}
            onBlur={field.onBlur}
            ref={field.ref}
            {...(placeholder ? { placeholder } : {})}
            {...fieldErrorProps(id, error)}
            // A figure with its unit beside it reads right to left into the unit: "62 years", "2.5 % / year".
            {...(unit ? { className: 'tabular-nums [&_input]:text-right' } : {})}
          >
            {unit && (
              <TextField.Slot side="right">
                <Text size="2" color="gray">
                  {unit}
                </Text>
              </TextField.Slot>
            )}
          </TextField.Root>
        )}
      />
    </FormField>
  );
}

interface SelectFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: FieldPath<T>;
  id: string;
  label: string;
  choices: readonly Choice[];
  error?: FieldError | undefined;
  hint?: React.ReactNode;
}

/** A choice from a list, in a form. */
export function SelectField<T extends FieldValues>({ control, name, id, label, choices, error, hint }: SelectFieldProps<T>) {
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error?.message}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <FormSelectRoot size="3" value={String(field.value)} onValueChange={field.onChange}>
            <Select.Trigger id={id} {...fieldErrorProps(id, error)} className="w-full" />
            <Select.Content>
              {choices.map((choice) => (
                <Select.Item key={choice.value} value={choice.value}>
                  {choice.label}
                </Select.Item>
              ))}
            </Select.Content>
          </FormSelectRoot>
        )}
      />
    </FormField>
  );
}

interface AmountFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: FieldPath<T>;
  id: string;
  label: string;
  error?: FieldError | undefined;
  hint?: React.ReactNode;
  /** Shown but not editable (the figure comes from elsewhere: the hint says where). */
  disabled?: boolean;
  /** After the amount, in the box: "/ month", "/ year". */
  unit?: string;
}

/** Money, in a CurrencyInput: null for an empty box, NaN for text it can't read. */
export function AmountField<T extends FieldValues>({ control, name, id, label, error, hint, disabled = false, unit }: AmountFieldProps<T>) {
  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error?.message}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <CurrencyInput
            id={id}
            {...nullableAmountInput(field.value as number | null, field.onChange)}
            onBlur={field.onBlur}
            hideOwnHint
            disabled={disabled}
            placeholder="0.00"
            {...(unit ? { unit, className: 'tabular-nums [&_input]:text-right' } : {})}
            {...fieldErrorProps(id, error)}
          />
        )}
      />
    </FormField>
  );
}

/** The plan's people as choices, by uuid. `household` adds the household's retirement ("When the last of us retires"); `none` adds "No one". */
export function personChoices(people: readonly RetirementModelPerson[], { household = false, none = false, inPlanOnly = false } = {}): Choice[] {
  return [
    ...(household ? [{ value: 'household', label: 'When the last of us retires' }] : []),
    ...(none ? [{ value: 'none', label: 'No one' }] : []),
    ...people.filter((p) => !inPlanOnly || p.in_plan).map((p) => ({ value: p.uuid, label: p.name })),
  ];
}

/** Choices from a label table, in its order. */
export const choicesOf = <K extends string>(labels: Record<K, string>, keys?: readonly K[]): Choice[] =>
  (keys ?? (Object.keys(labels) as K[])).map((key) => ({ value: key, label: labels[key] }));

interface DateFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: FieldPath<T>;
  id: string;
  label: string;
  error?: FieldError | undefined;
  hint?: React.ReactNode;
  earliest?: string;
  latest?: string;
  /** The month the calendar opens on while the field is empty ('YYYY-MM-DD'). */
  openTo?: string;
  /** An optional day: the calendar has a Clear button. */
  clearable?: boolean;
}

/** A calendar day ('YYYY-MM-DD'), in the app's date picker. */
export function DateField<T extends FieldValues>({ control, name, id, label, error, hint, earliest, latest, openTo, clearable = false }: DateFieldProps<T>) {
  return (
    <FormField label={label} htmlFor={id} labelId={`${id}-label`} hint={hint} error={error?.message}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <RadixDatePicker
            id={id}
            value={String(field.value ?? '')}
            onChange={field.onChange}
            aria-labelledby={`${id}-label`}
            clearable={clearable}
            aria-describedby={fieldErrorDescribedBy(id, error)}
            {...(earliest ? { earliest } : {})}
            {...(latest ? { latest } : {})}
            {...(openTo ? { openTo } : {})}
          />
        )}
      />
    </FormField>
  );
}
