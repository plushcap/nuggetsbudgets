import React, { useId } from 'react';
import { Checkbox, Flex, Text } from '@radix-ui/themes';
import { fieldHintId } from './FormSection';

interface SettingsCheckFieldProps {
  /** What ticking the box includes ("Database schema (SQL)"): the checkbox's name. */
  label: string;
  /** A line under the label saying what that is. */
  hint?: React.ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** The checkbox's id; one is made when left out. */
  id?: string;
  /** Under the hint: this choice's own progress or error. */
  children?: React.ReactNode;
}

/**
 * One choice of a settings section that is a list of things to include: a checkbox, its label
 * beside it, and a line of help under the label. It takes one cell of a `FormSection`'s grid, so
 * the choices sit two to a row on a wide screen.
 */
const SettingsCheckField: React.FC<SettingsCheckFieldProps> = ({ label, hint, checked, onCheckedChange, disabled = false, id, children }) => {
  const madeId = useId();
  const boxId = id ?? madeId;
  const hintId = fieldHintId(boxId);
  return (
    <Flex align="start" gap="2" minWidth="0">
      <Checkbox
        id={boxId}
        mt="2px"
        checked={checked}
        onCheckedChange={(state) => onCheckedChange(state === true)}
        disabled={disabled}
        {...(hint ? { 'aria-describedby': hintId } : {})}
      />
      <Flex direction="column" gap="1" minWidth="0">
        <Text as="label" htmlFor={boxId} size="2" className="cursor-pointer">
          {label}
        </Text>
        {hint && (
          <Text as="p" id={hintId} size="1" color="gray">
            {hint}
          </Text>
        )}
        {children}
      </Flex>
    </Flex>
  );
};

export default SettingsCheckField;
