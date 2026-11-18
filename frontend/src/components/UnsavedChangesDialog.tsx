import React from 'react';
import { AlertDialog, Button, Flex } from '@radix-ui/themes';

interface UnsavedChangesDialogProps {
  open: boolean;
  /** The tab or form with the changes ("Investments"). */
  name: string;
  /** What was changed, in a sentence ("You changed the default cost-basis method to Highest cost first."). */
  summary?: string | undefined;
  /** "switch" when another tab is opened, "leave" when the page is left. */
  action: 'switch' | 'leave';
  saving?: boolean;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}

/**
 * Leaving a tab (or the page) with unsaved changes: Stay, Discard, or Save and switch. Each tab
 * of a page like Edit account saves on its own, so leaving it would lose them.
 */
const UnsavedChangesDialog: React.FC<UnsavedChangesDialogProps> = ({ open, name, summary, action, saving = false, onStay, onDiscard, onSave }) => (
  <AlertDialog.Root open={open} onOpenChange={(next) => !next && !saving && onStay()}>
    <AlertDialog.Content maxWidth="520px">
      <AlertDialog.Title>Save your changes to {name}?</AlertDialog.Title>
      <AlertDialog.Description size="2">
        {summary ? `${summary} ` : ''}Each tab saves on its own, so {action === 'switch' ? 'leaving it now' : 'leaving the page now'} would lose {summary ? 'it' : 'them'}.
      </AlertDialog.Description>
      <Flex gap="3" mt="4" justify="end" wrap="wrap">
        <AlertDialog.Cancel>
          <Button variant="soft" color="gray" disabled={saving}>
            Stay on {name}
          </Button>
        </AlertDialog.Cancel>
        <Button variant="soft" color="red" onClick={onDiscard} disabled={saving}>
          Discard
        </Button>
        <Button onClick={onSave} loading={saving}>
          {action === 'switch' ? 'Save and switch' : 'Save and leave'}
        </Button>
      </Flex>
    </AlertDialog.Content>
  </AlertDialog.Root>
);

export default UnsavedChangesDialog;
