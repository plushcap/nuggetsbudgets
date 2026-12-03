import React from 'react';
import type { FieldError } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { Box, Button, Link as TextLink, Select } from '@radix-ui/themes';
import { Plus } from 'lucide-react';
import type { EmployerResponse } from '@nuggets/shared';
import { FormField } from '../FormSection';
import Notice from '../Notice';
import FormSelectRoot from '../forms/FormSelectRoot';
import { fieldErrorProps } from '../forms/FieldError';

// The fields a paycheck and a W-2 share: whose it is and who paid it. Each form puts the field in
// its own Controller and passes the value, its change and its error.

/** Across a form's whole row: a pay record is a household person's, and the ledger has none yet. */
export const NoHouseholdPeopleNotice: React.FC<{
  /** What the form records, as the sentence names it: "paycheck", "W-2". */
  record: string;
}> = ({ record }) => (
  <Box gridColumn="1 / -1">
    <Notice tone="warn" title="No household people yet">
      {`A ${record} is a household person's. Add the earners in`}{' '}
      <TextLink asChild>
        <Link to="/settings/household-people">Settings → Household people</Link>
      </TextLink>{' '}
      first.
    </Notice>
  </Box>
);

interface ChoiceFieldProps {
  /** The select's id: the label points at it, and its error takes its id from it. */
  id: string;
  /** The uuid chosen, or '' for none. */
  value: string;
  onValueChange: (uuid: string) => void;
  error?: FieldError | undefined;
}

/** The household person a pay record is for, by name. */
export const PersonField: React.FC<
  ChoiceFieldProps & {
    label: string;
    people: readonly { uuid: string; name: string }[];
  }
> = ({ id, label, people, value, onValueChange, error }) => (
  <FormField label={label} htmlFor={id} required error={error?.message}>
    <FormSelectRoot size="3" value={value} onValueChange={onValueChange}>
      <Select.Trigger id={id} placeholder="Choose a person" {...fieldErrorProps(id, error)} />
      <Select.Content>
        {people.map((p) => (
          <Select.Item key={p.uuid} value={p.uuid}>
            {p.name}
          </Select.Item>
        ))}
      </Select.Content>
    </FormSelectRoot>
  </FormField>
);

/** The employer that paid it, an archived one marked so, with a button under it to add one. */
export const EmployerField: React.FC<
  ChoiceFieldProps & {
    /** The employers to offer: the ones not archived, and the one chosen. */
    employers: readonly Pick<EmployerResponse, 'uuid' | 'name' | 'archived'>[];
    onAddEmployer: () => void;
  }
> = ({ id, employers, value, onValueChange, error, onAddEmployer }) => (
  <FormField
    label="Employer"
    htmlFor={id}
    required
    error={error?.message}
    hint={
      <Button type="button" size="1" variant="ghost" onClick={onAddEmployer}>
        <Plus size={12} aria-hidden="true" />
        Add employer
      </Button>
    }
  >
    <FormSelectRoot size="3" value={value} onValueChange={onValueChange}>
      <Select.Trigger
        id={id}
        placeholder={employers.length === 0 ? 'No employers yet: add one' : 'Choose an employer'}
        {...fieldErrorProps(id, error)}
      />
      <Select.Content>
        {employers.map((e) => (
          <Select.Item key={e.uuid} value={e.uuid}>
            {e.archived ? `${e.name} (archived)` : e.name}
          </Select.Item>
        ))}
      </Select.Content>
    </FormSelectRoot>
  </FormField>
);
