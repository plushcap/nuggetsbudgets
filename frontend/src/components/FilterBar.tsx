import React from 'react';
import { Box, Button, Card, DropdownMenu, Flex, Text, TextField } from '@radix-ui/themes';
import { Search } from 'lucide-react';
import { SMALL_TEXT, cx, pillProps } from './templateStyles';

interface FilterBarProps {
  /** The group's name, read before its controls ("Filter merchants"). */
  label?: string;
  /** Controls kept at the right end of the bar (Clear filters, a view switch). */
  actions?: React.ReactNode;
  /**
   * `card` (the default): a card of its own, above a table or a card grid. `row`: a bare row
   * for a `TableCard`'s `toolbar`, with a hairline under it. `tinted`: the same row on the subtle
   * fill, for a second row of selects under the first.
   */
  variant?: 'card' | 'row' | 'tinted';
  /** `FilterSearch`, `FilterField`s, `FilterChoice` or `FilterChip`s, in that order. */
  children: React.ReactNode;
}

/**
 * The bar of filters above a table or a card grid: one card, its controls in a row that wraps
 * on a narrow screen. The search box comes first and takes the spare width; labelled selects
 * and chips follow. Inside a `TableCard` (its `toolbar`) it is a `row`, and a second `tinted`
 * row holds the selects.
 */
const FilterBar: React.FC<FilterBarProps> = ({ label = 'Filters', actions, variant = 'card', children }) => {
  const controls = (
    <Flex role="group" aria-label={label} align="center" gap="2" wrap="wrap">
      {children}
      {actions && (
        <Flex align="center" gap="2" ml="auto">
          {actions}
        </Flex>
      )}
    </Flex>
  );
  if (variant === 'card') return <Card className="[--card-padding:var(--space-3)]">{controls}</Card>;
  return (
    <Box px="4" py="3" className={cx('border-b border-[var(--hairline)]', variant === 'tinted' && 'bg-[var(--surface-subtle)]')} data-filter-row={variant}>
      {controls}
    </Box>
  );
};

export default FilterBar;

interface FilterSearchProps {
  /** The box's name and its placeholder ("Search merchants"). */
  label: string;
  value: string;
  onChange: (value: string) => void;
  id?: string;
}

/** The search box of a filter bar: it grows to fill the row, and never shrinks under a word or two. */
export const FilterSearch: React.FC<FilterSearchProps> = ({ label, value, onChange, id }) => (
  <Box flexGrow="1" flexShrink="1" flexBasis="220px" minWidth="0">
    <TextField.Root
      type="search"
      size="2"
      placeholder={label}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      {...(id ? { id } : {})}
    >
      <TextField.Slot>
        <Search size={14} aria-hidden="true" />
      </TextField.Slot>
    </TextField.Root>
  </Box>
);

interface FilterFieldProps {
  /** The control's label, shown before it ("Sort", "Account"). */
  label: string;
  /** The id of the control inside (a `Select.Trigger`'s, a `TextField.Root`'s). */
  htmlFor: string;
  children: React.ReactNode;
}

/** A labelled control in a filter bar: the muted label, then the control (size 2). */
export const FilterField: React.FC<FilterFieldProps> = ({ label, htmlFor, children }) => (
  <Flex align="center" gap="2">
    <Text as="label" color="gray" htmlFor={htmlFor} className={SMALL_TEXT}>
      {label}
    </Text>
    {children}
  </Flex>
);

interface FilterChipProps {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  children: React.ReactNode;
}

/** A filter that is on or off: a pill, filled while on (`aria-pressed`). */
export const FilterChip: React.FC<FilterChipProps> = ({ pressed, onPressedChange, children }) => (
  <Button type="button" {...pillProps(pressed)} aria-pressed={pressed} onClick={() => onPressedChange(!pressed)}>
    {children}
  </Button>
);

interface FilterChoiceProps<Value extends string> {
  /** What is being chosen ("Show", "Status"): the group's name. */
  label: string;
  value: Value;
  onValueChange: (value: Value) => void;
  /** `count` stands after the label, lighter. */
  options: readonly { value: Value; label: string; count?: number | undefined }[];
  /** `pill` (the default) for a filter beside a search box; `square` for a table's views (All, Needs review, Expenses). */
  shape?: 'pill' | 'square';
}

/** A row of pills of which one is chosen (All, No logo, No rules, Unused): the filter-bar form of a radio group. */
export function FilterChoice<Value extends string>({ label, value, onValueChange, options, shape = 'pill' }: FilterChoiceProps<Value>) {
  return (
    <Flex role="group" aria-label={label} align="center" gap={shape === 'pill' ? '2' : '1'} wrap="wrap">
      {options.map((option) => (
        <Button
          key={option.value}
          type="button"
          {...pillProps(option.value === value)}
          {...(shape === 'square' ? { radius: 'small' as const } : {})}
          aria-pressed={option.value === value}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
          {option.count !== undefined && (
            <>
              {' '}
              <Text as="span" weight="regular" className="opacity-75">
                {option.count}
              </Text>
            </>
          )}
        </Button>
      ))}
    </Flex>
  );
}

interface FilterMultiSelectProps<Value extends string> {
  /** What is chosen ("Status"): shown before the control, and the start of its name. */
  label: string;
  /** The trigger's id, for the label. */
  id: string;
  /** What the trigger says with nothing chosen ("All statuses"). */
  allLabel: string;
  options: readonly { value: Value; label: string }[];
  value: readonly Value[];
  /** The choices, in `options`' order. */
  onValueChange: (value: Value[]) => void;
}

/**
 * A labelled filter of several choices at once, beside a filter bar's selects: a menu of
 * checkboxes that stays open while they are ticked. The trigger says what is chosen ("All
 * statuses", "Over budget", "Over budget +1"); nothing chosen is no filter.
 */
export function FilterMultiSelect<Value extends string>({ label, id, allLabel, options, value, onValueChange }: FilterMultiSelectProps<Value>) {
  const chosen = options.filter((option) => value.includes(option.value));
  const first = chosen[0];
  const summary = first === undefined ? allLabel : chosen.length === 1 ? first.label : `${first.label} +${chosen.length - 1}`;
  const toggle = (option: Value, checked: boolean) => {
    const next = new Set(value);
    if (checked) next.add(option);
    else next.delete(option);
    onValueChange(options.filter((one) => next.has(one.value)).map((one) => one.value));
  };
  return (
    <FilterField label={label} htmlFor={id}>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <Button id={id} type="button" size="2" variant="surface" color="gray" highContrast aria-label={`${label}: ${summary}`} className="font-normal">
            {summary}
            <DropdownMenu.TriggerIcon />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="start">
          {options.map((option) => (
            <DropdownMenu.CheckboxItem
              key={option.value}
              checked={value.includes(option.value)}
              onCheckedChange={(checked) => toggle(option.value, checked === true)}
              // Kept open: several are ticked in a row.
              onSelect={(event) => event.preventDefault()}
            >
              {option.label}
            </DropdownMenu.CheckboxItem>
          ))}
          {chosen.length > 0 && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => onValueChange([])}>{allLabel}</DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </FilterField>
  );
}
