import React, { useId, useState } from 'react';
import { Box, Button, Flex, Grid, Heading, Switch, Text } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import FieldError from './forms/FieldError';
import { LABEL_INK, SMALL_TEXT, cx } from './templateStyles';

/**
 * The class a grid of `FormField`s carries so each field sits on a subgrid of it (label, control,
 * hint and error: three rows a field), and a label that wraps can't push its box below the box
 * beside it. FormSection's grid has it; another grid of fields (a dialog's two columns) adds it.
 */
export const FORM_GRID = 'form-grid';

/** The id of a field's hint, for the control's `aria-describedby` (pass it to `fieldErrorProps`). */
export const fieldHintId = (fieldId: string): string => `${fieldId}-hint`;

interface FormSectionProps {
  /** The group's caps heading ("The account", "Starting point", "More (optional)"). */
  title?: string;
  /** A sentence under the heading. */
  description?: React.ReactNode;
  /** The fields' columns from the `sm` breakpoint: two (the default) or one. A phone always has one. */
  columns?: 1 | 2;
  /** Fold the group away behind its heading: for the fields a form rarely needs. */
  collapsible?: boolean;
  /** Whether a collapsible group starts open (it should when one of its fields already has a value). */
  defaultOpen?: boolean;
  /** Hold a collapsible group open whatever its state: pass whether one of its fields has an error. */
  forceOpen?: boolean;
  /** `FormField`s and `ToggleField`s. */
  children: React.ReactNode;
  /**
   * `caps` (the default): the small gold caps heading. `title`: the heading as a card's title
   * ("Inflation"), bold ink in sentence case, with the description under it: the retirement plan's forms.
   */
  heading?: 'caps' | 'title';
}

/**
 * A group of fields in a form or a settings section, under a small gold caps heading (a real
 * `h3`). The fields sit two to a row on a wide screen and one to a row on a phone; a
 * `FormField` with `span="full"` takes the whole row.
 *
 * `collapsible` makes the heading a button that folds the group ("More"): its fields stay
 * mounted while folded, so a form keeps their values and its validation still sees them.
 */
const FormSection: React.FC<FormSectionProps> = ({ title, description, columns = 2, collapsible = false, defaultOpen = false, forceOpen = false, children, heading = 'caps' }) => {
  const [open, setOpen] = useState(defaultOpen);
  const baseId = useId();
  const bodyId = `${baseId}-fields`;
  const shown = !collapsible || open || forceOpen;
  return (
    <Flex direction="column" gap="3" minWidth="0">
      {title && (
        <Flex direction="column" gap="1">
          <Heading as="h3" {...(heading === 'title' ? { size: '3' as const, weight: 'bold' as const } : { className: 'caps-label text-[var(--gold-label)]' })}>
            {collapsible ? (
              <Button
                type="button"
                variant="ghost"
                color="gold"
                aria-expanded={shown}
                aria-controls={bodyId}
                onClick={() => setOpen((was) => !was)}
                className="[font:inherit] tracking-[inherit] uppercase text-[var(--gold-label)]"
              >
                {title}
                <ChevronDown size={14} aria-hidden="true" className={cx('transition-transform', shown && 'rotate-180')} />
              </Button>
            ) : (
              title
            )}
          </Heading>
          {description && shown && (
            <Text as="p" color="gray" className={SMALL_TEXT}>
              {description}
            </Text>
          )}
        </Flex>
      )}
      <Box id={bodyId} hidden={!shown}>
        <Grid columns={{ initial: '1', sm: columns === 2 ? '2' : '1' }} gapX="4" gapY="3" className={FORM_GRID}>
          {children}
        </Grid>
      </Box>
    </Flex>
  );
};

export default FormSection;

interface FormFieldProps {
  /** The field's label. */
  label: string;
  /** The control's id: the label points at it, and its error and hint take their ids from it. */
  htmlFor: string;
  /**
   * For a custom picker, which takes its name through `aria-labelledby`: the id to give the
   * label. The label is then plain text, not a `<label>`.
   */
  labelId?: string;
  /** Mark the label with the red asterisk. */
  required?: boolean;
  /** A line of help under the control; its id is `fieldHintId(htmlFor)`. */
  hint?: React.ReactNode;
  /** The validation message (`errors.name?.message`); spread `fieldErrorProps(htmlFor, error)` on the control too. */
  error?: string | null | undefined;
  /** Take the whole row of a two-column group (a text area, a segmented control, a file picker). */
  span?: 'full';
  /** The control: size 3 in a form (`TextField.Root`, `Select.Trigger`, `CurrencyInput`, a picker). */
  children: React.ReactNode;
}

/**
 * One field of a form: its label, the control, then its error and its hint. In a grid of fields
 * (FORM_GRID: FormSection's) it takes three of the grid's rows on a subgrid, so the labels, the
 * boxes and the hints of a row line up across its columns, and the row under it starts level
 * however long a label or a hint beside it is (display.css, `.form-field`). Anywhere else it is a
 * plain column.
 */
export const FormField: React.FC<FormFieldProps> = ({ label, htmlFor, labelId, required = false, hint, error, span, children }) => {
  const mark = required && (
    // The label's own line height: left to Text's default the mark makes a required label taller
    // than an optional one beside it, and its field sits lower.
    <Text color="red" aria-hidden="true" className="[line-height:inherit]">
      {' *'}
    </Text>
  );
  return (
    <Box className="form-field" minWidth="0" {...(span === 'full' ? { gridColumn: '1 / -1' } : {})}>
      {labelId ? (
        <Text as="div" id={labelId} weight="medium" className={cx(SMALL_TEXT, LABEL_INK)}>
          {label}
          {mark}
        </Text>
      ) : (
        <Text as="label" htmlFor={htmlFor} weight="medium" className={cx(SMALL_TEXT, LABEL_INK)}>
          {label}
          {mark}
        </Text>
      )}
      {/* One row for the control, whatever it renders (CurrencyInput adds a hint of its own under its box). */}
      <Box className="form-field-control" minWidth="0">
        {children}
      </Box>
      {/* The error and the hint share the third row: it is there, empty, when there are neither. */}
      <Box className="form-field-foot" minWidth="0">
        <FieldError fieldId={htmlFor} message={error} />
        {hint && (
          <Text as="p" id={fieldHintId(htmlFor)} size="1" color="gray">
            {hint}
          </Text>
        )}
      </Box>
    </Box>
  );
};

interface ToggleFieldProps {
  /** What the switch turns on ("Automatic import"). */
  label: string;
  /** A line under the label saying what it does. */
  hint?: React.ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** The switch's id; one is made when left out. */
  id?: string;
}

/**
 * A setting that is on or off: a bordered row with the label at the left and the switch at the
 * right, the whole row its label. It takes the whole row of a two-column group.
 */
export const ToggleField: React.FC<ToggleFieldProps> = ({ label, hint, checked, onCheckedChange, disabled = false, id }) => {
  const madeId = useId();
  const switchId = id ?? madeId;
  const hintId = fieldHintId(switchId);
  return (
    <Flex asChild align="center" justify="between" gap="3" px="3" py="2" gridColumn="1 / -1" className="border border-[var(--hairline)] rounded-[var(--radius-2)] cursor-pointer">
      <label htmlFor={switchId}>
        <Flex direction="column" minWidth="0">
          <Text size="2" weight="medium">
            {label}
          </Text>
          {hint && (
            <Text id={hintId} size="1" color="gray">
              {hint}
            </Text>
          )}
        </Flex>
        <Switch
          id={switchId}
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled}
          {...(hint ? { 'aria-describedby': hintId } : {})}
        />
      </label>
    </Flex>
  );
};
