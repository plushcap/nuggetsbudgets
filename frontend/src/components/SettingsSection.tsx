import React, { useEffect, useId, useRef } from 'react';
import { Card, Flex, Heading, Text } from '@radix-ui/themes';
import FormActions from './FormActions';
import { CARD_PAD, SMALL_TEXT, cx } from './templateStyles';

interface SettingsSectionProps {
  /** The section's heading ("Date and time"): a real `h2`. */
  title: string;
  /** One line under it: what the section changes, and for whom. */
  description?: React.ReactNode;
  /**
   * A section that deletes or replaces data: its outline and its heading are red. It goes last
   * on the page, and its button is `<Button color="red">`.
   */
  danger?: boolean;
  /** Something at the right of the heading: a status badge, a small button. */
  headerAction?: React.ReactNode;
  /** The section's buttons, in a `FormActions` row at its foot (the primary one last). */
  actions?: React.ReactNode;
  /** With `actions`: something kept at the left of that row (Reset to defaults). */
  actionsStart?: React.ReactNode;
  /** An id for the section, to link to it (`/settings/general#appearance`). */
  id?: string;
  /** The controls: `FormSection`s, `FormField`s in a Grid, `ToggleField`s, a table. */
  children?: React.ReactNode;
}

/**
 * One titled section of a settings page: a card with a real heading, a line of description,
 * the controls, and its own buttons at the bottom right. A page is a stack of them; the one
 * that destroys something is `danger`, and last.
 */
const SettingsSection: React.FC<SettingsSectionProps> = ({ title, description, danger = false, headerAction, actions, actionsStart, id, children }) => {
  const titleId = useId();
  // A link that names the section (`/profile#notifications`) opens the page at it: the router
  // doesn't scroll to a fragment itself.
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (id && window.location.hash === `#${id}`) ref.current?.scrollIntoView?.({ block: 'start' });
  }, [id]);
  return (
    <Card asChild className={cx(CARD_PAD, danger && 'after:[box-shadow:0_0_0_1px_var(--red-7)]')}>
      <section ref={ref} aria-labelledby={titleId} {...(id ? { id, className: 'scroll-mt-20 outline-none' } : {})}>
        <Flex direction="column" gap="4">
          <Flex justify="between" align="start" gap="3">
            <Flex direction="column" gap="1" minWidth="0">
              <Heading
                as="h2"
                id={titleId}
                size="3"
                weight="bold"
                className="text-[length:calc(17px*var(--scaling))]"
                {...(danger ? { color: 'red' as const } : {})}
              >
                {title}
              </Heading>
              {description && (
                <Text as="p" color="gray" className={SMALL_TEXT}>
                  {description}
                </Text>
              )}
            </Flex>
            {headerAction}
          </Flex>
          {children}
          {actions && <FormActions start={actionsStart}>{actions}</FormActions>}
        </Flex>
      </section>
    </Card>
  );
};

export default SettingsSection;
