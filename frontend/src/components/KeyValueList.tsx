import React, { createContext, useContext } from 'react';
import { Flex, Text } from '@radix-ui/themes';
import SectionCard from './SectionCard';
import { TONE_TEXT, classes, type TextTone } from './displayTones';

type Density = 'regular' | 'compact';
const DensityContext = createContext<Density>('regular');
type Labels = 'share' | 'whole';
const LabelsContext = createContext<Labels>('share');
/** The values in semibold ink: a card of a person's or a statement's figures. */
const StrongContext = createContext(false);

export interface KeyValueRowProps {
  /** What the figure is ("Institution", "Less: planned envelopes"). */
  label: React.ReactNode;
  /** The figure or fact (`<Money>`, a name, a date). */
  value: React.ReactNode;
  /** The value's colour. Default: ink. */
  tone?: TextTone;
  /** A total: bold, its label in ink. */
  total?: boolean;
  /** The label in ink instead of muted (a statement's first line), without the bold. */
  plain?: boolean;
  /**
   * The rule under the row. `soft` between ordinary rows (the default in a regular list); `ink`
   * under the last line before a total; `double` under the last line before the final total (an
   * accounting double rule); `none` (the default in a compact list). The list's last row never
   * has one.
   */
  rule?: 'soft' | 'ink' | 'double' | 'none';
  /** The final figure: larger (a statement's bottom line). */
  large?: boolean;
  /** A line under the label, muted ("Reduce next month's transfer by this amount."). */
  note?: React.ReactNode;
  /** A line under the value, right-aligned and muted unless it carries its own colour ("As of Jan 1, 2026"). */
  valueNote?: React.ReactNode;
}

const RULE = { soft: 'kv-rule-soft', ink: 'kv-rule-ink', double: 'kv-rule-double', none: undefined } as const;

/** One line of a KeyValueList: a label on the left, its value on the right. */
export const KeyValueRow: React.FC<KeyValueRowProps> = ({ label, value, tone = 'ink', total = false, plain = false, rule, large = false, note, valueNote }) => {
  const density = useContext(DensityContext);
  const strong = useContext(StrongContext);
  // A label with a note under it keeps sharing the line: the note is a sentence, and wraps.
  const whole = useContext(LabelsContext) === 'whole' && !note;
  const drawn = rule ?? (density === 'compact' ? 'none' : 'soft');
  const size = large ? '4' : '2';
  const weight = total ? 'bold' : 'regular';
  return (
    <Flex justify="between" align="baseline" gap="4" className={classes('kv-row', whole && 'kv-row-whole-label', RULE[drawn])} data-rule={drawn}>
      <Flex asChild direction="column" flexGrow="1" minWidth="0">
        <dt>
          <Text as="span" size={size} weight={weight} className={total || plain ? TONE_TEXT.ink : TONE_TEXT.gray}>
            {label}
          </Text>
          {note && (
            <Text as="span" weight="regular" color="gray" className="note-text">
              {note}
            </Text>
          )}
        </dt>
      </Flex>
      <Text asChild size={size} weight={strong && !total ? 'medium' : weight} align="right" className={classes('tabular-nums', TONE_TEXT[tone])}>
        <dd>
          {valueNote ? <span>{value}</span> : value}
          {valueNote && (
            <Text as="span" weight="regular" color="gray" className="note-text block">
              {valueNote}
            </Text>
          )}
        </dd>
      </Text>
    </Flex>
  );
};

/** A row given as data: KeyValueRow's props, with a key when two rows share a label. */
export interface KeyValueItem extends KeyValueRowProps {
  key?: string;
}

export interface KeyValueListProps {
  /** `<KeyValueRow>`s. Or pass `items`. */
  children?: React.ReactNode;
  /** The rows as data, drawn before any children. */
  items?: readonly KeyValueItem[];
  /**
   * With a title the list is a card of its own: a SectionCard with the title as its label in
   * small capitals and the rows in its padded body (a detail page's side card).
   */
  title?: React.ReactNode;
  /**
   * `regular` (the default): 10px above and below each line, a soft rule between them (a detail
   * card, a statement). `compact`: 6px between lines and no rule unless a row asks for one (the
   * Budget page's side cards).
   */
  density?: 'regular' | 'compact';
  /**
   * How a row's width is shared when both sides can't fit. `share` (the default): the label and
   * the value both wrap, which suits a long label beside a short figure. `whole`: the label
   * stays on one line and the value wraps beside it, for short labels beside values that are
   * sentences ("Rolls over" · "Envelope balances from earlier months").
   */
  labels?: 'share' | 'whole';
  /** The values in semibold ink, a rule under every line: a person's or a statement's figures in a card. */
  strong?: boolean;
  className?: string;
}

/**
 * Labels and their values, one pair per line: an account's details, a period's statement with
 * its rules and totals, the arithmetic under a card's figure. It is a `<dl>`, so each value is
 * read with its label. It has no padding of its own: put it in a padded SectionCard, or give it
 * a `title` and it draws that card itself.
 */
const KeyValueList: React.FC<KeyValueListProps> = ({ children, items, title, density = 'regular', labels = 'share', strong = false, className }) => {
  const list = (
    <StrongContext.Provider value={strong}>
    <LabelsContext.Provider value={labels}>
    <DensityContext.Provider value={density}>
      <dl data-density={density} {...(strong ? { 'data-strong': '' } : {})} className={classes('kv-list', title === undefined && className)}>
        {items?.map(({ key, ...row }, at) => (
          <KeyValueRow key={key ?? at} {...row} />
        ))}
        {children}
      </dl>
    </DensityContext.Provider>
    </LabelsContext.Provider>
    </StrongContext.Provider>
  );
  if (title === undefined) return list;
  return (
    <SectionCard label={title} padded {...(className ? { className } : {})}>
      {list}
    </SectionCard>
  );
};

export default KeyValueList;
