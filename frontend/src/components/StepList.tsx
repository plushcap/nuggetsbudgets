import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Card, Flex, Grid, Link, Text, VisuallyHidden } from '@radix-ui/themes';
import { Check } from 'lucide-react';
import { CARD_FLUSH, cx, scaled } from './templateStyles';

export interface Step {
  /** The step's name ("Balance accounts"). */
  title: string;
  /** Where it stands: finished, the one in hand, still to come, or passed over (not checked, shown muted). */
  status: 'done' | 'current' | 'todo' | 'skipped';
  /** A short line under the name: a count, a progress ("Month 18 of 32"), what is missing. */
  note?: React.ReactNode;
  /** What of the note leads somewhere, after the rest of it and a comma: "3 transactions to review", to them. */
  noteLink?: { text: string; to: string };
}

const CIRCLE: Record<Step['status'], string> = {
  // Done is the gold fill, the step in hand is ink (near white on navy), one to come is an outline.
  done: 'bg-[var(--accent-9)] text-[var(--accent-contrast)]',
  current: 'bg-[var(--gray-12)] text-[var(--gray-1)]',
  todo: 'border border-[var(--gray-7)] text-[var(--gray-11)]',
  // Passed over: a dashed outline, quieter than one to come.
  skipped: 'border border-dashed border-[var(--gray-6)] text-[var(--gray-9)]',
};

const STATUS_WORD: Record<Step['status'], string> = { done: 'Done', current: 'In progress', todo: 'To do', skipped: 'Not checked' };

interface StepListProps {
  /** What the steps are for ("Close-out steps"): the list's name. */
  label: string;
  steps: readonly Step[];
}

/**
 * The steps of a job in order, in one card: a numbered circle, the step's name and a note. A
 * finished step shows a tick on gold, the step in hand is filled and its note is amber, and the
 * rest are outlined; one passed over (not checked) is a dashed outline, its name and note muted. Side by side on a wide screen, stacked on a phone. It shows progress; only a
 * note's link (`noteLink`) navigates.
 */
const StepList: React.FC<StepListProps> = ({ label, steps }) => (
  <Card className={CARD_FLUSH}>
    <Grid asChild columns={`repeat(auto-fit, minmax(min(100%, ${scaled(190)}), 1fr))`}>
      <ol aria-label={label}>
        {steps.map((step, index) => (
          <Flex
            asChild
            key={step.title}
            align="center"
            gap="3"
            px={scaled(18)}
            py={scaled(14)}
            className="shadow-[1px_0_0_0_var(--hairline-soft),0_1px_0_0_var(--hairline-soft)]"
          >
            <li {...(step.status === 'current' ? { 'aria-current': 'step' as const } : {})}>
              <Flex
                align="center"
                justify="center"
                flexShrink="0"
                width={scaled(30)}
                height={scaled(30)}
                className={cx('rounded-full text-[length:var(--font-size-2)] font-bold', CIRCLE[step.status])}
                aria-hidden="true"
              >
                {step.status === 'done' ? <Check size={16} strokeWidth={3} /> : index + 1}
              </Flex>
              <Flex direction="column" minWidth="0">
                <Text size="2" weight="medium" {...(step.status === 'skipped' ? { color: 'gray' as const } : {})}>
                  {step.title}
                  <VisuallyHidden>{` (${STATUS_WORD[step.status]})`}</VisuallyHidden>
                </Text>
                {(step.note || step.noteLink) && (
                  <Text size="2" color={step.status === 'current' ? 'amber' : 'gray'}>
                    {step.note}
                    {step.noteLink && (
                      <>
                        {step.note && ', '}
                        <Link asChild underline="always">
                          <RouterLink to={step.noteLink.to}>{step.noteLink.text}</RouterLink>
                        </Link>
                      </>
                    )}
                  </Text>
                )}
              </Flex>
            </li>
          </Flex>
        ))}
      </ol>
    </Grid>
  </Card>
);

export default StepList;
