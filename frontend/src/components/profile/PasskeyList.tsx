import React from 'react';
import { Trash2 } from 'lucide-react';
import { Flex, IconButton, Text } from '@radix-ui/themes';
import type { PasskeyCredential } from '../../services/api';
import { formatInstantDate } from '../../utils/dateUtils';
import { eyebrowText } from '../Eyebrow';

/** A passkey's dates, as "Mar 2, 2026" in the reader's own locale. */
const day = (instant: string) => formatInstantDate(instant, undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** A bordered row the height of a field: the design draws the passkeys as one. */
const ROW = 'border border-[var(--gray-7)] rounded-[var(--radius-2)]';

interface PasskeyListProps {
  passkeys: readonly PasskeyCredential[];
  loading: boolean;
  /** Whether this browser can add one: the empty list says how. */
  canAdd: boolean;
  /** The id of the visible label that names the list. */
  labelledBy: string;
  onDelete: (passkey: PasskeyCredential) => void;
}

/**
 * The person's passkeys, one row each: the name they gave it, what kind it is, when it was
 * added and last used, whether it can sign in without an email, and its delete button.
 */
const PasskeyList: React.FC<PasskeyListProps> = ({ passkeys, loading, canAdd, labelledBy, onDelete }) => {
  if (loading || passkeys.length === 0) {
    return (
      <Flex align="center" minHeight="var(--space-7)" px="3" py="2" className={ROW}>
        <Text size="2" color="gray">
          {loading ? 'Loading your passkeys…' : canAdd ? 'None yet. Add one to sign in without a password.' : 'None yet.'}
        </Text>
      </Flex>
    );
  }
  return (
    <Flex direction="column" gap="2" role="list" aria-labelledby={labelledBy}>
      {passkeys.map((passkey) => {
        const name = passkey.deviceName || 'Unnamed device';
        return (
          <Flex key={passkey.id} role="listitem" align="center" justify="between" gap="3" px="3" py="2" className={ROW}>
            <Flex direction="column" minWidth="0">
              <Text size="2" weight="medium" truncate>
                {name}
              </Text>
              <Text size="1" color="gray">
                {eyebrowText(
                  passkey.deviceType === 'multiDevice' ? 'Multi-device (synced)' : 'Single device',
                  passkey.backedUp && 'Backed up',
                )}
              </Text>
              <Text size="1" color="gray">
                {eyebrowText(
                  `Added ${day(passkey.createdAt)}`,
                  passkey.lastUsed && `Last used ${day(passkey.lastUsed)}`,
                )}
              </Text>
              {/* Sign-in asks for no email: only a discoverable passkey answers it. */}
              {passkey.discoverable === false ? (
                <Text size="1" color="amber">
                  Can't sign in without your email: add a new passkey to replace it
                </Text>
              ) : passkey.discoverable !== true ? (
                <Text size="1" color="amber">
                  Not yet known to sign in without your email
                </Text>
              ) : null}
            </Flex>
            <IconButton type="button" variant="ghost" color="gray" onClick={() => onDelete(passkey)} aria-label={`Delete passkey ${name}`}>
              <Trash2 size={16} />
            </IconButton>
          </Flex>
        );
      })}
    </Flex>
  );
};

export default PasskeyList;
