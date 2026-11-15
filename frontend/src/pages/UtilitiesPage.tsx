import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button, Code, Text } from '@radix-ui/themes';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import SettingsCheckField from '../components/SettingsCheckField';
import FormSection from '../components/FormSection';
import Notice from '../components/Notice';
import { downloadAppliedMigrations, downloadDatabaseSchema, type DownloadedFile } from '../services/api';
import { isSessionExpiredError } from '../services/api/base';
import { apiErrorMessage } from '../utils/errors';
import { saveBlob } from '../utils/saveBlob';
import { SMALL_TEXT } from '../components/templateStyles';
import PageContainer, { PageStack } from '../components/PageContainer';

type Kind = 'schema' | 'migrations';
const KINDS: readonly Kind[] = ['schema', 'migrations'];

/** What a download that didn't finish says when the server gave no reason (the connection was cut). */
const UNFINISHED = "The download didn't finish. Try again; if it keeps failing, the server log has the details.";

const DOWNLOADS: Record<Kind, { label: string; name: string; hint: React.ReactNode; fetch: () => Promise<DownloadedFile> }> = {
  schema: {
    label: 'Database schema (SQL)',
    name: 'database schema',
    hint: (
      <>
        Every table, index, trigger, function and row-level security policy, as <Code>pg_dump --schema-only</Code> writes
        it. It has no rows: no accounts, transactions or other financial data, and no passwords.
      </>
    ),
    fetch: downloadDatabaseSchema,
  },
  migrations: {
    label: 'Migration history',
    name: 'applied migrations',
    hint: (
      <>
        Every migration this database has run, from its <Code>schema_migrations</Code> table: each one&apos;s version,
        name, checksum and when it ran. It shows which ran, which didn&apos;t, and which were changed after they ran.
      </>
    ),
    fetch: downloadAppliedMigrations,
  },
};

/**
 * Settings → Diagnostics, for deployment admins: the two files that show how this
 * database differs from what a migration expected, to attach to a bug report when an
 * upgrade's migration fails. Neither holds a ledger's data.
 */
const UtilitiesPage: React.FC = () => {
  const [chosen, setChosen] = useState<Record<Kind, boolean>>({ schema: true, migrations: true });
  // Each download's own: the two run at once, and one can fail while the other arrives.
  const [busy, setBusy] = useState<Partial<Record<Kind, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<Kind, string>>>({});

  const download = async (kind: Kind) => {
    setBusy((current) => ({ ...current, [kind]: true }));
    setErrors((current) => ({ ...current, [kind]: undefined }));
    try {
      const file = await DOWNLOADS[kind].fetch();
      saveBlob(file.blob, file.fileName);
      toast.success(`Downloaded ${file.fileName}`);
    } catch (error) {
      // The API helper has logged it. An expired session is AuthContext's to report (it
      // signs the person out).
      if (!isSessionExpiredError(error)) setErrors((current) => ({ ...current, [kind]: apiErrorMessage(error, UNFINISHED) }));
    } finally {
      setBusy((current) => ({ ...current, [kind]: false }));
    }
  };

  const wanted = KINDS.filter((kind) => chosen[kind]);
  const anyBusy = KINDS.some((kind) => busy[kind] === true);
  // A file already on its way isn't asked for twice.
  const downloadChosen = () => {
    for (const kind of wanted) if (busy[kind] !== true) void download(kind);
  };

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · Deployment"
        title="Diagnostics"
        subtitle="Files to attach to a bug report about the database."
      />

      <PageStack>
        <SettingsSection
          title="Download"
          description={
            <>
              When an upgrade stops because a database migration failed, these two files show how this database differs
              from what the migration expected. Attach them to an issue on the Nuggets GitHub repository, with the
              backend&apos;s log lines about the failure.
            </>
          }
          actions={
            <Button size="3" onClick={downloadChosen} disabled={wanted.length === 0 || anyBusy} loading={anyBusy}>
              {wanted.length === 1 ? 'Download file' : 'Download files'}
            </Button>
          }
        >
          <FormSection>
            {KINDS.map((kind) => {
              const { label, name, hint } = DOWNLOADS[kind];
              return (
                <SettingsCheckField
                  key={kind}
                  id={`diagnostics-${kind}`}
                  label={label}
                  hint={hint}
                  checked={chosen[kind]}
                  onCheckedChange={(checked) => setChosen((current) => ({ ...current, [kind]: checked }))}
                >
                  <Text as="p" size="1" color="gray" role="status" data-download={kind}>
                    {busy[kind] ? `Preparing the ${name}…` : ''}
                  </Text>
                </SettingsCheckField>
              );
            })}
          </FormSection>
          {KINDS.map(
            (kind) =>
              errors[kind] && (
                <Notice key={kind} tone="danger">
                  {`Couldn't download the ${DOWNLOADS[kind].name}: ${errors[kind]}`}
                </Notice>
              ),
          )}
        </SettingsSection>

        <Notice tone="info">These files contain structure only, no financial data.</Notice>

        <Text as="p" color="gray" className={SMALL_TEXT}>
          If the backend can&apos;t start because a migration failed or was refused, it writes both files
          itself, with a report (<Code>nuggets-migration-failure.txt</Code>), to the backups directory
          (<Code>BACKUPS_PATH</Code> on the host).
        </Text>
      </PageStack>
    </PageContainer>
  );
};

export default UtilitiesPage;
