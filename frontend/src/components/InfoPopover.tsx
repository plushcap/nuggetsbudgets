import React, { useId, useState, type ReactNode } from 'react';
import { Box, Flex, IconButton, Popover, Text } from '@radix-ui/themes';
import { Info } from 'lucide-react';
import { cx } from './templateStyles';

/** One line of an info popover's calculation: what it is, its figure, and whether it is the total (the figure itself). */
export interface InfoCalcRow {
  label: ReactNode;
  value: ReactNode;
  /** The last line: the figure beside the icon, ruled off above it. */
  total?: boolean;
}

interface InfoPopoverProps {
  /** The button's name, read by screen readers ("About …"), and the open tip's. */
  label: string;
  /** A heading at the top of the open tip ("Plan holds"). */
  title?: ReactNode;
  /** The tip's text: what the figure is. */
  children: ReactNode;
  /**
   * The calculation with the figure's own numbers, ending in the figure (`total`). They are
   * passed in from where the figure came from, never worked out here, so they always match it.
   */
  rows?: readonly InfoCalcRow[];
  /** The calculation's caption. Default "This plan’s numbers". */
  rowsTitle?: string;
  /** A line under it, muted: where to change the figure. */
  foot?: ReactNode;
  /** The popover's width. Default 280px, or 360px with a calculation. */
  maxWidth?: string;
}

/**
 * An info icon that explains a section or a figure: a button that opens its text in a popover,
 * by click, tap or keyboard. It replaces hover-only tooltips, which the keyboard couldn't reach
 * and a touch screen opened only by accident of the hover variant.
 *
 * With `rows` it explains a computed figure: what it is, a "This plan’s numbers" table that adds
 * up to it (each row as given, in tabular figures, the total ruled off), and where to change it.
 *
 * The open tip takes the focus, named by `label` and described by its text, which a screen
 * reader then reads. It has nothing to tab to, and Radix's focus scope swallowed Tab there,
 * so only Escape got out: Tab and Shift+Tab now close it, back on its button.
 */
const InfoPopover: React.FC<InfoPopoverProps> = ({ label, title, children, rows, rowsTitle = 'This plan’s numbers', foot, maxWidth }) => {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const calc = rows && rows.length > 0;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger>
        <IconButton type="button" variant="ghost" color="gray" size="1" radius="full" aria-label={label} className="align-middle">
          <Info size={16} aria-hidden="true" />
        </IconButton>
      </Popover.Trigger>
      <Popover.Content
        size="1"
        maxWidth={maxWidth ?? (calc ? '360px' : '280px')}
        aria-label={label}
        aria-describedby={textId}
        onKeyDown={(event) => {
          if (event.key === 'Tab') setOpen(false);
        }}
        className={calc || title ? 'border-t-[3px] border-[var(--accent-9)]' : undefined}
      >
        <Flex direction="column" gap="3">
          {title && (
            <Text as="p" size="2" weight="bold">
              {title}
            </Text>
          )}
          <Text as="p" size="2" color="gray" highContrast id={textId}>
            {children}
          </Text>
          {calc && (
            <Box overflow="hidden" className="rounded-[var(--radius-2)] border border-[var(--hairline)]">
              <Text as="p" className="caps-label px-[10px] py-[6px] bg-[var(--gray-a2)] text-[var(--gray-11)]">
                {rowsTitle}
              </Text>
              <Box asChild m="0" p="0">
                <dl>
                  {rows.map((row, at) => (
                    <Flex
                      key={at}
                      justify="between"
                      gap="3"
                      px="10px"
                      py="6px"
                      className={cx('border-t tabular-nums', row.total ? 'border-[var(--gray-12)]' : 'border-[var(--hairline-soft)]')}
                    >
                      <Text size="2" color="gray" highContrast={row.total === true} weight={row.total ? 'bold' : 'regular'} asChild>
                        <dt>{row.label}</dt>
                      </Text>
                      <Text size="2" weight={row.total ? 'bold' : 'regular'} align="right" className="whitespace-nowrap" asChild>
                        <dd className="m-0">{row.value}</dd>
                      </Text>
                    </Flex>
                  ))}
                </dl>
              </Box>
            </Box>
          )}
          {foot && (
            <Text as="p" size="1" color="gray">
              {foot}
            </Text>
          )}
        </Flex>
      </Popover.Content>
    </Popover.Root>
  );
};

export default InfoPopover;
