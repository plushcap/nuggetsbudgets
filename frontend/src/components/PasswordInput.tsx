import React, { useState } from 'react';
import { IconButton, TextField } from '@radix-ui/themes';
import { Eye, EyeOff } from 'lucide-react';

type PasswordInputProps = Omit<TextField.RootProps, 'type' | 'size' | 'children'>;

/**
 * A password field of the sign-in pages: a form-sized text field with an eye at its right end
 * that shows what was typed, and hides it again. It takes a text field's props (and a ref, so
 * react-hook-form's `register` spreads onto it); the label is the caller's `FormField`.
 */
const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>((props, ref) => {
  const [shown, setShown] = useState(false);
  return (
    <TextField.Root ref={ref} size="3" type={shown ? 'text' : 'password'} {...props}>
      <TextField.Slot side="right">
        <IconButton
          type="button"
          variant="ghost"
          color="gray"
          size="2"
          aria-label={shown ? 'Hide password' : 'Show password'}
          onClick={() => setShown((was) => !was)}
        >
          {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </IconButton>
      </TextField.Slot>
    </TextField.Root>
  );
});
PasswordInput.displayName = 'PasswordInput';

export default PasswordInput;
