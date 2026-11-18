import React, { createContext, useContext, useId, useState } from 'react';
import { format } from 'date-fns';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight } from 'lucide-react';
import { DayPicker, useDayPicker, type MonthCaptionProps } from 'react-day-picker';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Popover, Box, Button, Flex, IconButton, Select, Text, TextField, VisuallyHidden } from '@radix-ui/themes';
import { calendarDatePart, parseCalendarDate, toCalendarDateString, todayLocal } from '../utils/dateUtils';

/**
 * A date picker that takes a typed date as well as one picked from its calendar.
 *
 * The text field reads, when it loses the focus or on Enter: ISO 'YYYY-MM-DD'; the three numbers
 * in the order the person's locale writes a date (month/day/year in en-US, day/month/year in
 * en-GB, read from `Intl.DateTimeFormat().formatToParts`), separated by / - . or a space; or the
 * form the field shows a date in ("Feb 13, 1975"). The year is written in full (from 1000 on). A
 * real day in the field's limits is given to `onChange` as 'YYYY-MM-DD'; anything else is kept to
 * be corrected, with the problem said under the field (and read with it).
 *
 * **While the typed text isn't a date it can give, the form doesn't keep the old one.** Text that
 * can't be read, or a day outside the limits, is given to `onChange` as `INVALID_TYPED_DATE`
 * (once, until the text changes to a date), so a form that is saved with the field still wrong
 * never saves the date it held before: its schema refuses that value (it isn't a 'YYYY-MM-DD',
 * so `calendarDay`, a `^\d{4}-\d{2}-\d{2}$` check and `isTypedDateValid` all do), and the
 * server's `calendarDay` refuses it if one doesn't. The field keeps showing the text and its
 * problem while it holds that value. Emptied, a clearable field gives back '' and one without
 * clearing puts back the last date it held. A picker that saves nothing as it changes (a list's
 * filter, a report's range) passes `whileInvalid="keep"`: its value stays the last date.
 */
export interface RadixDatePickerProps {
  value?: string; // ISO date string (YYYY-MM-DD)
  onChange: (date: string) => void;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  required?: boolean;
  /**
   * For an optional date: a Clear button under the calendar while a date is chosen, which
   * calls `onChange('')` and closes the calendar.
   */
  clearable?: boolean;
  /** The first and last days the calendar offers ('YYYY-MM-DD'); the others are disabled. Null or left out: no limit. */
  earliest?: string | null | undefined;
  latest?: string | null | undefined;
  /**
   * The month the calendar opens on while there is no date ('YYYY-MM-DD'; today's month without
   * one): a birth date's opens decades back rather than on this month.
   */
  openTo?: string | null | undefined;
  size?: '1' | '2' | '3';
  className?: string | undefined;
  /**
   * The id of this field's visible label, which names the text field; the calendar button is
   * named by it too ("Birth date calendar").
   */
  'aria-labelledby'?: string | undefined;
  /** A name for a picker without a visible label (e.g. "From"). */
  'aria-label'?: string | undefined;
  /** Ids of the field's hint and error messages (fieldErrorProps): read after its name, before a typing problem. */
  'aria-describedby'?: string | undefined;
  /**
   * What `onChange` is given while the typed text isn't a date it can give: `'refuse'` (the
   * default, for a form) `INVALID_TYPED_DATE`; `'keep'` nothing, so the value stays the last date
   * (a filter that applies as it changes and saves nothing).
   */
  whileInvalid?: 'refuse' | 'keep';
  /**
   * The text field's id, for a `focusFirstError` selector or a `fieldErrorProps` field id, so a
   * refused date is focused where it is typed. Without one it makes its own.
   */
  id?: string | undefined;
}

/**
 * What a picker gives `onChange` while its text isn't a date it can give (whileInvalid
 * 'refuse'): no 'YYYY-MM-DD', so every date schema refuses it, and never shown as a date.
 */
export const INVALID_TYPED_DATE = 'invalid-date';

/** Whether a picker's value is a date a form may save: not the picker's INVALID_TYPED_DATE. For a schema's refine. */
export const isTypedDateValid = (value: string | null | undefined): boolean => value !== INVALID_TYPED_DATE;

/** What a form's schema says for INVALID_TYPED_DATE: the picker says what is wrong with the text. */
export const INVALID_TYPED_DATE_MESSAGE = 'Correct the date';

const MONTH_NAMES = Array.from({ length: 12 }, (_, month) => format(new Date(2021, month, 1), 'MMMM'));

/** How the field shows a date: "Feb 13, 1975". */
const SHOWN_FORMAT = 'MMM d, yyyy';
const shownDate = (day: string | null | undefined): string => {
  const part = calendarDatePart(day);
  return part ? format(parseCalendarDate(part), SHOWN_FORMAT) : '';
};

type DatePart = 'year' | 'month' | 'day';
const NUMERIC: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric', numberingSystem: 'latn' };
/** The day every example is of: one whose day can't be read as a month. */
const EXAMPLE_DAY = '1975-02-13';

/**
 * The order the person's locale writes a date's numbers in, and the example a problem shows
 * ("2/13/1975" in en-US, "13/02/1975" in en-GB), from the browser's own locale.
 */
function localeDateOrder(): { order: DatePart[]; example: string } {
  const formatter = new Intl.DateTimeFormat(undefined, NUMERIC);
  const example = parseCalendarDate(EXAMPLE_DAY);
  const order = formatter
    .formatToParts(example)
    .map((part) => part.type)
    .filter((type): type is DatePart => type === 'year' || type === 'month' || type === 'day');
  const complete = order.length === 3 && new Set(order).size === 3;
  return { order: complete ? order : ['month', 'day', 'year'], example: formatter.format(example) };
}

type TypedDate = { day: string } | { problem: 'format' | 'year' | 'day' };

/** The month a name starts ("feb", "February", "Sept."), 1-based; null for none. */
function monthOfName(name: string): number | null {
  const lower = name.toLowerCase().replace(/\.$/, '');
  if (lower.length < 3) return null;
  const at = MONTH_NAMES.findIndex((month) => month.toLowerCase().startsWith(lower));
  return at === -1 ? null : at + 1;
}

/** The 'YYYY-MM-DD' of the year, month and day typed, or what is wrong with them. */
function dayOf(year: string, month: string | number, day: string): TypedDate {
  // In full: four digits, from 1000 on ('0099' is a two-digit year with zeros in front).
  if (!/^[1-9]\d{3}$/.test(year)) return { problem: 'year' };
  const monthText = String(month);
  if (monthText.length > 2 || day.length > 2) return { problem: 'format' };
  const iso = `${year}-${monthText.padStart(2, '0')}-${day.padStart(2, '0')}`;
  // calendarDatePart builds the day in local time and refuses one that rolls over (Feb 30, month 13).
  const real = calendarDatePart(iso);
  return real ? { day: real } : { problem: 'day' };
}

/** Read a typed date: ISO, the locale's numeric order, or the shown form ("Feb 13, 1975"). */
function readTypedDate(text: string, order: DatePart[]): TypedDate {
  const typed = text.trim().replace(/\.$/, '');
  // "Feb 13, 1975" (the shown form) or "13 Feb 1975".
  const named = /^([A-Za-z]+\.?)\s*(\d{1,2}),?\s+(\d+)$/.exec(typed);
  if (named) {
    const month = monthOfName(named[1] ?? '');
    return month ? dayOf(named[3] ?? '', month, named[2] ?? '') : { problem: 'format' };
  }
  const dayFirst = /^(\d{1,2})\s+([A-Za-z]+\.?),?\s+(\d+)$/.exec(typed);
  if (dayFirst) {
    const month = monthOfName(dayFirst[2] ?? '');
    return month ? dayOf(dayFirst[3] ?? '', month, dayFirst[1] ?? '') : { problem: 'format' };
  }
  const parts = typed.split(/[/\-.\s]+/);
  if (parts.length !== 3 || !parts.every((part) => /^\d+$/.test(part))) return { problem: 'format' };
  const [first = '', second = '', third = ''] = parts;
  // A four-digit first number is a year: ISO's order, whatever the locale's.
  if (first.length === 4) return dayOf(first, second, third);
  const at = (part: DatePart): string => parts[order.indexOf(part)] ?? '';
  return dayOf(at('year'), at('month'), at('day'));
}
/** The first of a month; `new Date(45, …)` would be 1945. */
const monthStart = (year: number, month: number): Date => {
  const start = new Date(2000, month, 1);
  start.setFullYear(year);
  return start;
};
/**
 * The years the caption's year list offers around this one when the field sets no limit; the
 * arrows go further. A field that sets `earliest` or `latest` lists every year back or on to it
 * instead (a birth date's list reaches a century back).
 */
const YEARS_BACK = 30;
const YEARS_AHEAD = 10;

/** The field's limits, as years, for the caption's year list (null: the default reach). */
const YearLimits = createContext<{ first: number | null; last: number | null }>({ first: null, last: null });
const yearOf = (day: string | null): number | null => (day ? Number(day.slice(0, 4)) : null);

/**
 * The calendar's caption: the month and the year it shows, each a list to jump with, so a date
 * years back is two choices and a day instead of a click of the arrow per month. The month's
 * name stays in the page for a screen reader, which hears it when the arrows change it.
 */
function JumpCaption({ calendarMonth, displayIndex, children, ...divProps }: MonthCaptionProps): React.JSX.Element {
  // The calendar's own prop, not one a div takes.
  void displayIndex;
  const { goToMonth } = useDayPicker();
  const month = calendarMonth.date.getMonth();
  const year = calendarMonth.date.getFullYear();
  const limits = useContext(YearLimits);
  const thisYear = Number(todayLocal().slice(0, 4));
  // The year shown is always in its list, however far the arrows went.
  const firstYear = Math.min(year, limits.first ?? thisYear - YEARS_BACK);
  const lastYear = Math.max(year, limits.last ?? thisYear + YEARS_AHEAD);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, at) => firstYear + at);
  return (
    <div {...divProps}>
      <VisuallyHidden>{children}</VisuallyHidden>
      <Flex align="center" gap="4">
        <Select.Root size="2" value={String(month)} onValueChange={(chosen) => goToMonth(monthStart(year, Number(chosen)))}>
          <Select.Trigger variant="ghost" color="gray" aria-label="Month" className="font-medium" />
          <Select.Content position="popper">
            {MONTH_NAMES.map((name, at) => (
              <Select.Item key={name} value={String(at)}>
                {name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        <Select.Root size="2" value={String(year)} onValueChange={(chosen) => goToMonth(monthStart(Number(chosen), month))}>
          <Select.Trigger variant="ghost" color="gray" aria-label="Year" className="font-medium tabular-nums" />
          <Select.Content position="popper">
            {years.map((each) => (
              <Select.Item key={each} value={String(each)}>
                {each}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </Flex>
    </div>
  );
}

const RadixDatePicker: React.FC<RadixDatePickerProps> = ({
  value,
  onChange,
  placeholder = 'Pick a date',
  disabled = false,
  required = false,
  clearable = false,
  earliest = null,
  latest = null,
  openTo = null,
  whileInvalid = 'refuse',
  size = '3',
  className = '',
  'aria-labelledby': labelledBy,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  id,
}) => {
  const ownId = useId();
  const inputId = id ?? `${ownId}-date`;
  const buttonId = `${inputId}-calendar`;
  const problemId = `${inputId}-problem`;
  const [open, setOpen] = useState(false);

  const day = calendarDatePart(value);
  const selectedDate = day ? parseCalendarDate(day) : undefined;
  const firstDay = calendarDatePart(earliest);
  const lastDay = calendarDatePart(latest);
  const openMonth = selectedDate ?? (calendarDatePart(openTo) ? parseCalendarDate(openTo) : undefined);

  // What the field shows: the date it holds, formatted, until something else is typed. A new
  // value from outside replaces whatever was typed; INVALID_TYPED_DATE, the picker's own answer
  // to text it couldn't read, keeps the text and its problem.
  const holdsInvalid = value === INVALID_TYPED_DATE;
  /** The value `onChange` last gave the form, as the picker compares it. */
  const current = holdsInvalid ? INVALID_TYPED_DATE : (day ?? '');
  const [text, setText] = useState(() => shownDate(day));
  const [problem, setProblem] = useState<string | null>(() => (holdsInvalid ? `Type a date like ${localeDateOrder().example}` : null));
  const [shownFor, setShownFor] = useState(value);
  // The last day the field held: what a picker without clearing puts back when it is emptied.
  const [heldDay, setHeldDay] = useState(day);
  if (shownFor !== value) {
    setShownFor(value);
    if (!holdsInvalid) {
      setText(shownDate(day));
      setProblem(null);
      setHeldDay(day);
    }
  }

  /** Give `onChange` the day chosen or typed (or '' for none), and show it. */
  const choose = (chosen: string) => {
    setText(shownDate(chosen));
    setProblem(null);
    if (chosen !== current) onChange(chosen);
  };

  /** Say what is wrong with the text, and tell the form the field holds no date it can save. */
  const refuse = (message: string) => {
    setProblem(message);
    if (whileInvalid === 'refuse' && current !== INVALID_TYPED_DATE) onChange(INVALID_TYPED_DATE);
  };

  /** Read what was typed. True when it differed from the date shown (so Enter was the field's). */
  const commit = (): boolean => {
    const typed = text.trim();
    if (!holdsInvalid && typed === shownDate(day)) {
      setProblem(null);
      return false;
    }
    if (typed === '') {
      // An optional date is cleared; a picker without clearing puts back the date it held.
      choose(clearable ? '' : (heldDay ?? ''));
      return true;
    }
    const { order, example } = localeDateOrder();
    const read = readTypedDate(typed, order);
    if ('problem' in read) {
      refuse(
        read.problem === 'year'
          ? `Type the year in full, like ${example}`
          : read.problem === 'day'
            ? `There’s no such day: type a date like ${example}`
            : `Type a date like ${example}`,
      );
    } else if (firstDay && read.day < firstDay) {
      refuse(`Pick a date on or after ${shownDate(firstDay)}`);
    } else if (lastDay && read.day > lastDay) {
      refuse(`Pick a date on or before ${shownDate(lastDay)}`);
    } else {
      choose(read.day);
    }
    return true;
  };

  const handleSelect = (date: Date | undefined) => {
    if (date) {
      choose(toCalendarDateString(date));
      setOpen(false);
    }
  };

  // Days outside earliest..latest can't be picked.
  const outsideLimits = [
    ...(firstDay ? [{ before: parseCalendarDate(firstDay) }] : []),
    ...(lastDay ? [{ after: parseCalendarDate(lastDay) }] : []),
  ];

  const descriptions = [describedBy, problem ? problemId : null].filter(Boolean).join(' ');
  // The calendar button is at least 24px square, inside the field's height.
  const buttonSize = size === '3' ? '2' : '1';

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Box width="100%" minWidth="0">
        {/* The calendar opens under the whole field, not under its button. (The primitive's
            Anchor: Themes' drops its children.) */}
        <PopoverPrimitive.Anchor asChild>
          <TextField.Root
            id={inputId}
            size={size}
            value={text}
            placeholder={placeholder}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            aria-labelledby={labelledBy}
            aria-label={ariaLabel}
            aria-describedby={descriptions || undefined}
            aria-required={required || undefined}
            aria-invalid={problem ? true : undefined}
            className={className || undefined}
            onChange={(event) => setText(event.target.value)}
            onBlur={() => commit()}
            onKeyDown={(event) => {
              // Enter reads the date; on a date left as it is, it submits the form as usual.
              if (event.key === 'Enter' && commit()) event.preventDefault();
            }}
          >
            <TextField.Slot side="right" pr="1">
              <Popover.Trigger>
                <IconButton
                  type="button"
                  id={buttonId}
                  size={buttonSize}
                  variant="ghost"
                  color="gray"
                  disabled={disabled}
                  // Named by the field's label, then "calendar": "Birth date calendar".
                  aria-labelledby={labelledBy ? `${labelledBy} ${buttonId}` : undefined}
                  aria-label={ariaLabel ? `${ariaLabel} calendar` : labelledBy ? 'calendar' : 'Choose a date from the calendar'}
                >
                  <CalendarIcon size={16} aria-hidden />
                </IconButton>
              </Popover.Trigger>
            </TextField.Slot>
          </TextField.Root>
        </PopoverPrimitive.Anchor>
        {problem && (
          <Text as="p" id={problemId} size="1" color="red" mt="1">
            {problem}
          </Text>
        )}
      </Box>
      {/* Radix Themes' Popover (not the standalone @radix-ui/react-popover): it shares
          Themes' Radix internals, so inside a Themes Dialog the two dismissable layers
          know about each other and the calendar stays clickable, and its portal keeps
          the theme's CSS variables. minWidth="0" lets it hug the calendar: Themes makes a
          popover at least as wide as its trigger, which pushed the next-month arrow off to
          the right of a wide field. */}
      <Popover.Content align="start" sideOffset={8} minWidth="0">
          <style>{`
            /* v9 CSS Variables */
            .rdp-custom {
              --rdp-accent-color: var(--accent-9);
              --rdp-accent-background-color: var(--accent-9);
            }

            /* Root container */
            .rdp-custom .rdp-root {
              margin: 0;
            }

            /* Month container */
            .rdp-custom .rdp-month {
              width: 280px;
            }

            /* Month caption (header with month/year) */
            .rdp-custom .rdp-month_caption {
              display: flex;
              justify-content: center;
              align-items: center;
              padding: 0.5rem 0 1rem 0;
              position: relative;
              font-size: 0.875rem;
              font-weight: 500;
              color: var(--gray-12);
            }

            /* Navigation container - hide to allow absolute positioning of buttons */
            .rdp-custom .rdp-nav {
              position: static;
            }
            
            /* Navigation buttons - base styles */
            .rdp-custom .rdp-button_previous,
            .rdp-custom .rdp-button_next {
              width: 28px;
              height: 28px;
              padding: 0;
              background: transparent;
              border: none;
              border-radius: var(--radius-1);
              display: inline-flex;
              align-items: center;
              justify-content: center;
              color: var(--gray-11);
              cursor: pointer;
              transition: background-color 0.15s ease;
              position: absolute;
              top: 0.5rem;
              /* Above the month caption, which is positioned and comes later in the DOM,
                 so it would otherwise cover the buttons and take their clicks. */
              z-index: 1;
            }
            
            /* Position previous button on left with small margin */
            .rdp-custom .rdp-button_previous {
              left: 0.25rem;
            }
            
            /* Position next button on right with small margin */
            .rdp-custom .rdp-button_next {
              right: 0.25rem;
            }
            .rdp-custom .rdp-button_previous:hover:not(:disabled),
            .rdp-custom .rdp-button_next:hover:not(:disabled) {
              background-color: var(--gray-3);
            }
            .rdp-custom .rdp-button_previous:disabled,
            .rdp-custom .rdp-button_next:disabled {
              opacity: 0.3;
              cursor: not-allowed;
            }

            /* The caption's month and year lists sit between the nav buttons, in the caption's ink */
            .rdp-custom .rdp-month_caption .rt-SelectTrigger {
              color: var(--gray-12);
            }

            /* Month grid (table) */
            .rdp-custom .rdp-month_grid {
              width: 100%;
              border-collapse: collapse;
              margin-top: 0.5rem;
            }

            /* Weekday headers */
            .rdp-custom .rdp-weekday {
              width: 40px;
              height: 32px;
              text-align: center;
              font-size: 0.75rem;
              font-weight: 500;
              color: var(--gray-11);
              padding: 0.25rem 0;
            }

            /* Day cell container */
            .rdp-custom .rdp-day {
              width: 40px;
              height: 40px;
              text-align: center;
              padding: 2px;
            }

            /* Day button */
            .rdp-custom .rdp-day_button {
              width: 36px;
              height: 36px;
              padding: 0;
              font-size: 0.875rem;
              border: none;
              background: transparent;
              border-radius: var(--radius-2);
              display: inline-flex;
              align-items: center;
              justify-content: center;
              color: var(--gray-12);
              cursor: pointer;
              transition: background-color 0.15s ease;
            }

            /* Day button hover */
            .rdp-custom .rdp-day_button:hover:not(.rdp-selected):not(.rdp-disabled) {
              background-color: var(--gray-3);
            }

            /* Selected day */
            .rdp-custom .rdp-selected .rdp-day_button {
              background-color: var(--accent-9) !important;
              color: var(--accent-contrast) !important;
              font-weight: 500;
            }

            /* Today */
            .rdp-custom .rdp-today:not(.rdp-selected) .rdp-day_button {
              background-color: var(--gray-4);
              font-weight: 600;
            }


            /* Disabled days */
            .rdp-custom .rdp-disabled .rdp-day_button {
              color: var(--gray-8);
              cursor: not-allowed;
              opacity: 0.3;
            }
          `}</style>
          <Box className="rdp-custom">
            <YearLimits.Provider value={{ first: yearOf(firstDay), last: yearOf(lastDay) }}>
              <DayPicker
                mode="single"
                selected={selectedDate}
                onSelect={handleSelect}
                // Open on the chosen date's month (else openTo's), not on today's.
                {...(openMonth ? { defaultMonth: openMonth } : {})}
                disabled={disabled ? { before: new Date(0) } : outsideLimits}
                required={required}
                components={{
                  MonthCaption: JumpCaption,
                  Chevron: ({ orientation }) =>
                    orientation === 'left' ?
                      <ChevronLeft size={16} /> :
                      <ChevronRight size={16} />
                }}
              />
            </YearLimits.Provider>
            {clearable && day && (
              <Flex justify="end" pt="2">
                <Button
                  type="button"
                  size="1"
                  variant="ghost"
                  color="gray"
                  onClick={() => {
                    choose('');
                    setOpen(false);
                  }}
                >
                  Clear
                </Button>
              </Flex>
            )}
          </Box>
      </Popover.Content>
    </Popover.Root>
  );
};

export default RadixDatePicker;
