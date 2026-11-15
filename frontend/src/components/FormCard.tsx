import React from 'react';
import { Card, Flex } from '@radix-ui/themes';
import { CARD_PAD, scaled } from './templateStyles';

interface FormCardProps {
  /**
   * The form's submit handler (react-hook-form's `handleSubmit(onSubmit)`). With it the card's
   * content is a `<form noValidate>`; without it the page wraps the card in its own form.
   */
  onSubmit?: React.FormEventHandler<HTMLFormElement>;
  /** A key pressed in the form, for a form with a shortcut of its own (needs `onSubmit`). */
  onKeyDown?: React.KeyboardEventHandler<HTMLFormElement>;
  /** The form's name, when a page has more than one. */
  label?: string;
  /** `FormSection`s, then `FormActions`. */
  children: React.ReactNode;
}

/**
 * An entry form: one card holding its groups of fields (`FormSection`), the rarely used ones
 * folded under "More", and the buttons at the bottom right (`FormActions`).
 *
 *   <FormCard onSubmit={handleSubmit(save)}>
 *     <FormSection title="The account">…</FormSection>
 *     <FormSection title="More (optional)" collapsible>…</FormSection>
 *     <FormActions>
 *       <Button size="3" type="button" variant="soft" color="gray">Cancel</Button>
 *       <Button size="3" type="submit">Create account</Button>
 *     </FormActions>
 *   </FormCard>
 */
const FormCard: React.FC<FormCardProps> = ({ onSubmit, onKeyDown, label, children }) => {
  const groups = (
    <Flex direction="column" gap={scaled(22)}>
      {children}
    </Flex>
  );
  return (
    <Card className={CARD_PAD}>
      {onSubmit ? (
        <form onSubmit={onSubmit} {...(onKeyDown ? { onKeyDown } : {})} noValidate {...(label ? { 'aria-label': label } : {})}>
          {groups}
        </form>
      ) : (
        groups
      )}
    </Card>
  );
};

export default FormCard;
