import React from 'react';
import { Link } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import { useBackupKeysQuery } from '../../hooks/queries';
import Notice from '../Notice';

interface BackupKeyWarningProps {
  /** Link to the Keys tab; left out while that tab is the one showing. */
  linkToKeys: boolean;
}

/**
 * What stands between this server and a backup it can make, said above everything else on the
 * Backups page, whatever tab is open: no backup key yet (no backup can be made at all), backups
 * still made with the old key the server holds, or the keys not loading.
 */
const BackupKeyWarning: React.FC<BackupKeyWarningProps> = ({ linkToKeys }) => {
  const keysQuery = useBackupKeysQuery();
  const keys = keysQuery.data;
  const toKeys = linkToKeys && (
    <>
      {' '}
      <Link asChild weight="medium" underline="always">
        <RouterLink to="?tab=keys">Set up a backup key</RouterLink>
      </Link>
    </>
  );
  if (keysQuery.isError) {
    return (
      <Notice tone="danger" title="Backup keys didn’t load">
        The backup keys couldn’t be loaded, so keys can’t be added and no backup can be made from this page. Reload the
        page to try again.
      </Notice>
    );
  }
  if (keys?.mode === 'none') {
    return (
      <Notice tone="danger" title="Nothing is being backed up">
        No backup key yet: no backup can be made, by hand or on the schedule, until you make a key or add your public
        key.{toKeys}
      </Notice>
    );
  }
  if (keys?.mode === 'legacy') {
    return (
      <Notice tone="warn" title="Backups use the old key">
        Backups still use the old backup key, which this server holds. Set up a backup key: backups from then on open only
        with your private key.{toKeys}
      </Notice>
    );
  }
  return null;
};

export default BackupKeyWarning;
