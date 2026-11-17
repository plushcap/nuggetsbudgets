import React from 'react';
import { AlertTriangle, Trash2, Check, Info } from 'lucide-react';
import { AlertDialog, Button, Flex, Box, Text as RadixText } from '@radix-ui/themes';
import { useReturnFocus } from '../hooks/useReturnFocus';

export interface ConfirmationDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string | undefined;
  cancelText?: string | undefined;
  variant?: 'danger' | 'warning' | 'info' | 'success' | undefined;
  icon?: React.ReactNode;
  details?: string[] | undefined;
  onConfirm: () => void;
  onCancel: () => void;
  isLoading?: boolean | undefined;
}

// Each kind's icon tile (a tint with the icon in its text colour) and its confirm button: red
// for something that deletes, the primary button for the rest.
const VARIANTS = {
  danger: { tile: 'bg-[var(--red-3)] text-[var(--red-11)]', buttonColor: 'red' as const, defaultIcon: <Trash2 size={20} /> },
  warning: { tile: 'bg-[var(--amber-3)] text-[var(--amber-11)]', buttonColor: undefined, defaultIcon: <AlertTriangle size={20} /> },
  info: { tile: 'bg-[var(--gray-3)] text-[var(--gray-12)]', buttonColor: undefined, defaultIcon: <Info size={20} /> },
  success: { tile: 'bg-[var(--green-3)] text-[var(--green-11)]', buttonColor: undefined, defaultIcon: <Check size={20} /> },
};

/**
 * The app's confirmation: a small dialog that says what is about to happen and what it will
 * change, with Cancel and the confirming button at the bottom right. Cancel has the focus when
 * it opens, and Escape or a click outside cancels (not while the action is running).
 */
const ConfirmationDialog: React.FC<ConfirmationDialogProps> = ({
  isOpen,
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  variant = 'danger',
  icon,
  details,
  onConfirm,
  onCancel,
  isLoading = false
}) => {
  const config = VARIANTS[variant];
  // Opened from state (useConfirmation), so it has no trigger to return to: the control that asked.
  const focus = useReturnFocus();

  return (
    <AlertDialog.Root open={isOpen} onOpenChange={(open) => !open && !isLoading && onCancel()}>
      <AlertDialog.Content maxWidth="460px" {...focus.contentProps}>
        <Flex gap="4" align="start">
          <Flex width="40px" height="40px" flexShrink="0" align="center" justify="center" className={`rounded-full ${config.tile}`} aria-hidden="true">
            {icon || config.defaultIcon}
          </Flex>

          <Box flexGrow="1" minWidth="0">
            <AlertDialog.Title size="4" mb="1">
              {title}
            </AlertDialog.Title>

            <AlertDialog.Description size="2" color="gray">
              <RadixText as="span" className="whitespace-pre-line block">
                {message}
              </RadixText>
            </AlertDialog.Description>

            {details && details.length > 0 && (
              <Box mt="3" p="3" className="bg-[var(--surface-subtle)] border border-[var(--hairline-soft)] rounded-[var(--radius-2)]">
                <RadixText as="div" color="gray" mb="2" className="caps-label">
                  Details
                </RadixText>
                <Flex asChild direction="column" gap="1">
                  <ul>
                    {details.map((detail, index) => (
                      <Flex asChild key={index} align="start" gap="2">
                        <li>
                          <RadixText size="2" color="gray" aria-hidden="true">•</RadixText>
                          <RadixText size="2">{detail}</RadixText>
                        </li>
                      </Flex>
                    ))}
                  </ul>
                </Flex>
              </Box>
            )}
          </Box>
        </Flex>

        <Flex gap="2" mt="5" justify="end" wrap="wrap">
          <AlertDialog.Cancel>
            <Button variant="soft" color="gray" disabled={isLoading}>
              {cancelText}
            </Button>
          </AlertDialog.Cancel>
          <AlertDialog.Action>
            <Button
              {...(config.buttonColor ? { color: config.buttonColor } : {})}
              onClick={onConfirm}
              disabled={isLoading}
              loading={isLoading}
            >
              {confirmText}
            </Button>
          </AlertDialog.Action>
        </Flex>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
};

export default ConfirmationDialog;
