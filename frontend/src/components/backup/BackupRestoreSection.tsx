import React from 'react';
import { Button, Flex, Link, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import FilePickerButton from '../forms/FilePickerButton';
import Notice from '../Notice';
import SettingsSection from '../SettingsSection';
import { LABEL_INK, SMALL_TEXT, cx } from '../templateStyles';
import { BACKUP_FILE_TYPES } from './restoreProgress';

interface BackupRestoreSectionProps {
  /** The backup file chosen on this computer, if one has been. */
  selectedFile: File | null;
  onFile: (file: File) => void;
  /** A verify is running (of this file, or of one on the server). */
  verifying: boolean;
  /** A restore is running. */
  restoring: boolean;
  onVerify: () => void;
  onRestore: () => void;
}

/**
 * Restore: the one part of the Backups page that replaces data, on a tab of its own and in the
 * danger outline. It only chooses the file and starts the job: the page asks for the backup's
 * key, the confirmation and the password or passkey, in that order, before anything is sent.
 */
const BackupRestoreSection: React.FC<BackupRestoreSectionProps> = ({ selectedFile, onFile, verifying, restoring, onVerify, onRestore }) => (
  <>
    <SettingsSection
      danger
      title="Restore"
      description="Replaces all data and uploaded files on this deployment with the backup’s. Everything here now is lost, and everyone is signed out."
      actions={
        <>
          <Button size="3" variant="soft" color="gray" onClick={onVerify} disabled={verifying || restoring} loading={verifying}>
            {verifying ? 'Verifying…' : 'Verify'}
          </Button>
          <Button size="3" color="red" onClick={onRestore} disabled={restoring || verifying} loading={restoring}>
            {restoring ? 'Restoring…' : 'Open the backup'}
          </Button>
        </>
      }
    >
      <Flex direction="column" gap="6px" align="start">
        <Text as="div" id="backup-file-caption" weight="medium" className={cx(SMALL_TEXT, LABEL_INK)}>
          Backup file (.tar.age, or an older .enc)
        </Text>
        {/* The file chosen shows beside the button. */}
        <Flex align="center" gap="3" wrap="wrap">
          <FilePickerButton
            accept={BACKUP_FILE_TYPES}
            onFiles={([file]) => file && onFile(file)}
            aria-describedby="backup-file-caption backup-file-hint"
            size="3"
            color="gray"
          >
            {selectedFile ? 'Choose another backup file' : 'Choose backup file'}
          </FilePickerButton>
          {selectedFile ? (
            <Flex align="baseline" gap="2" wrap="wrap" minWidth="0">
              <Text size="2" weight="medium" className="break-all">
                {selectedFile.name}
              </Text>
              <Text color="gray" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
                ({(selectedFile.size / 1024 / 1024).toFixed(2)} MB)
              </Text>
            </Flex>
          ) : (
            <Text color="gray" className={SMALL_TEXT}>
              No file chosen
            </Text>
          )}
        </Flex>
        <Text as="p" id="backup-file-hint" size="1" color="gray">
          Restore and Verify ask for the private key of one of the backup keys it was made for (an older .enc backup:
          the old backup key). The key stays in this browser. Verify restores it into a scratch database, checks it and
          drops it, while the app keeps running. A restore also asks for your password or a passkey, unless you
          confirmed one in the last few minutes. Here, the app restores only backups this server made; another server’s
          goes through the restore command on the server.
        </Text>
      </Flex>
    </SettingsSection>
    <Notice tone="neutral" title="A backup kept on this server">
      Restore or verify it from its row on the Backups tab, without uploading it again.{' '}
      <Link asChild weight="medium" underline="always">
        <RouterLink to={{ search: '' }}>Show the backups</RouterLink>
      </Link>
    </Notice>
  </>
);

export default BackupRestoreSection;
