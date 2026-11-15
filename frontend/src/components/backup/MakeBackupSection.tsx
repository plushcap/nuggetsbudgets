import React from 'react';
import { Box, Button, Text } from '@radix-ui/themes';
import { useBackupKeysQuery } from '../../hooks/queries';
import SettingsSection from '../SettingsSection';
import { SMALL_TEXT } from '../templateStyles';

interface MakeBackupSectionProps {
  /** A backup is being made (the page follows it until the server says it is done). */
  creating: boolean;
  onCreate: () => void;
}

/** What a backup holds and how it is sealed: the same five facts the page has always listed. */
const WHAT_IT_HOLDS = [
  'The complete database, with all financial data and user accounts',
  'Every uploaded image and attachment',
  'Encrypted with age to your backup keys: only your private keys open it, not this server',
  'Signed by this server, so a restore here takes only its own backups',
  'One file that opens with the age command too (age -d, then tar)',
];

/**
 * Make a backup by hand. It needs a backup key (or, on an upgraded install, the old key): the
 * section says what the backup will be encrypted to, and why the button is off when it is.
 */
const MakeBackupSection: React.FC<MakeBackupSectionProps> = ({ creating, onCreate }) => {
  const keysQuery = useBackupKeysQuery();
  const keys = keysQuery.data;
  const canBackUp = keys ? keys.mode !== 'none' : false;
  const count = keys?.recipients.length ?? 0;
  const sealedTo =
    keys?.mode === 'age'
      ? `Encrypted to ${count} backup ${count === 1 ? 'key' : 'keys'}.`
      : keys?.mode === 'legacy'
        ? 'Encrypted with the old backup key, until a backup key is set up.'
        : 'One encrypted file with all data and uploads.';
  return (
    <SettingsSection
      title="Make a backup now"
      description={sealedTo}
      actionsStart={
        keys && !canBackUp ? (
          <Text color="amber" className={SMALL_TEXT}>
            Make or add a backup key under Keys before creating a backup.
          </Text>
        ) : undefined
      }
      actions={
        <Button size="3" onClick={onCreate} disabled={creating || !canBackUp} loading={creating}>
          {creating ? 'Creating backup…' : 'Create backup'}
        </Button>
      }
    >
      <Box asChild m="0" pl="5">
        <ul aria-label="What a backup holds" className="list-disc marker:text-[var(--gray-9)]">
          {WHAT_IT_HOLDS.map((line) => (
            <li key={line}>
              <Text color="gray" className={SMALL_TEXT}>
                {line}
              </Text>
            </li>
          ))}
        </ul>
      </Box>
    </SettingsSection>
  );
};

export default MakeBackupSection;
