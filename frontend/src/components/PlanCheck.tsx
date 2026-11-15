import React from 'react';
import { Text } from '@radix-ui/themes';
import { ledgerMoney } from './LedgerMoneyFormat';
import { Stat, type StatProps } from './StatBand';
import { TONE_TEXT, classes, type TextTone } from './displayTones';

/**
 * The plan check: does the plan give every planned dollar a job? Planned income, less
 * everything the plan assigns (planned expenses and planned savings: the Budget page's plan
 * balance). It is about the plan, never about what has actually come in or gone out: that
 * figure is "left this month" (calculateActualRemaining in @nuggets/shared), and the two are
 * never called by each other's name.
 */
export type PlanCheckState = 'over' | 'unassigned' | 'balanced';

export interface PlanCheckResult {
  state: PlanCheckState;
  /** How far from balanced, in whole cents, never negative. */
  differenceCents: number;
  /** The verdict: "Over by $392.25", "$250.00 unassigned" or "Balanced". */
  text: string;
  /** What the verdict means, in a sentence. */
  detail: string;
  /** What to do about it, for a hint beside the allocation bar ("Plan: assign $392.25 less to balance it"). */
  advice: string;
  /** The verdict's colour: amber over, gold unassigned, green balanced. */
  tone: TextTone;
}

/**
 * The plan's verdict from its two totals in whole cents (integers: add the plan's amounts with
 * amountCents from @nuggets/shared, never as floats). `assignedCents` is everything the plan
 * assigns: planned expenses plus planned savings.
 */
export function planCheck(plannedIncomeCents: number, assignedCents: number): PlanCheckResult {
  const difference = Math.round(plannedIncomeCents) - Math.round(assignedCents);
  const differenceCents = Math.abs(difference);
  // Whole cents to an amount: 39225 is 392.25, the double nearest it, which formats exactly.
  const amount = ledgerMoney(differenceCents / 100);
  if (difference < 0) {
    return {
      state: 'over',
      differenceCents,
      text: `Over by ${amount}`,
      detail: 'The plan assigns more than planned income',
      advice: `Plan: assign ${amount} less to balance it`,
      tone: 'amber',
    };
  }
  if (difference > 0) {
    return {
      state: 'unassigned',
      differenceCents,
      text: `${amount} unassigned`,
      detail: 'Planned income the plan has not given a job yet',
      advice: `Plan: ${amount} of planned income is still to assign`,
      tone: 'gold',
    };
  }
  return {
    state: 'balanced',
    differenceCents: 0,
    text: 'Balanced',
    detail: 'Every planned dollar is assigned',
    advice: 'Plan: every planned dollar is assigned',
    tone: 'green',
  };
}

export interface PlanCheckProps {
  /** The plan's income, in whole cents. */
  plannedIncomeCents: number;
  /** Everything the plan assigns (planned expenses plus planned savings), in whole cents. */
  assignedCents: number;
  /**
   * `stat` (the default): a `<Stat>` for a StatBand, labelled "Plan check" in gold, the verdict
   * as its figure and the sentence as its note. `text`: the verdict alone, in its colour, for a
   * line of running text or a card's own figure.
   */
  as?: 'stat' | 'text';
  /** The stat's label. Default "Plan check". */
  label?: React.ReactNode;
  /** Where the stat leads (the Budget page). */
  to?: string;
  /** For `as="text"`: classes for the verdict (a figure size: `figure-2`). */
  className?: string;
  /** For `as="stat"`: anything else a Stat takes. */
  statProps?: Partial<Omit<StatProps, 'label' | 'value' | 'note' | 'tone' | 'to'>>;
}

/**
 * "Every dollar assigned?": says "Over by $x", "$x unassigned" or "Balanced" for a plan's
 * income and what it assigns. `planCheck()` gives the same verdict as data.
 */
const PlanCheck: React.FC<PlanCheckProps> = ({ plannedIncomeCents, assignedCents, as = 'stat', label = 'Plan check', to, className, statProps }) => {
  const result = planCheck(plannedIncomeCents, assignedCents);
  if (as === 'text') {
    return (
      <Text as="span" data-plan-check={result.state} className={classes('tabular-nums', TONE_TEXT[result.tone], className)}>
        {result.text}
      </Text>
    );
  }
  return (
    <Stat
      label={label}
      labelTone="gold"
      value={<span data-plan-check={result.state}>{result.text}</span>}
      tone={result.tone}
      note={result.detail}
      {...(to ? { to } : {})}
      {...statProps}
    />
  );
};

export default PlanCheck;
