import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Box, Button, Code, Flex, Link, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { plural, s3ConfigRequestSchema, type S3ConfigRequest, type S3LastCopy } from '@nuggets/shared';
import {
  createS3Certificate,
  disconnectS3,
  getS3Template,
  saveS3Config,
  startS3Copy,
  updateS3Settings,
} from '../../services/api';
import { s3StatusQueryKey, useS3StatusQuery } from '../../hooks/queries';
import { useConfirmation } from '../../hooks/useConfirmation';
import { MEDIUM_DATE, formatInstantDate, shortInstant } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { saveBlob } from '../../utils/saveBlob';
import ConfirmationDialog from '../ConfirmationDialog';
import { certificateState } from './s3Certificate';
import FormActions from '../FormActions';
import FormSection, { FormField, ToggleField } from '../FormSection';
import KeyValueList from '../KeyValueList';
import Notice from '../Notice';
import NuggetSpinner from '../NuggetSpinner';
import SettingsSection from '../SettingsSection';
import StatusDot from '../StatusDot';
import { fieldErrorProps } from '../forms/FieldError';
import { SMALL_TEXT } from '../templateStyles';

const ABOUT = 'Copies of your backups in an S3 bucket in your own AWS account. This server signs in as an IAM role, so no AWS access key is stored.';

const CLOUDFORMATION_URL = 'https://console.aws.amazon.com/cloudformation/home';
const TRUST_ANCHORS_URL = 'https://console.aws.amazon.com/rolesanywhere/home';

/** The stack's four outputs, by the names CloudFormation shows. */
const OUTPUTS = [
  { name: 'bucket', label: 'BucketName' },
  { name: 'trustAnchorArn', label: 'TrustAnchorArn' },
  { name: 'profileArn', label: 'ProfileArn' },
  { name: 'roleArn', label: 'RoleArn' },
] as const satisfies readonly { name: keyof S3ConfigRequest; label: string }[];

const NO_OUTPUTS: S3ConfigRequest = { bucket: '', trustAnchorArn: '', profileArn: '', roleArn: '' };

const Outside: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <Link href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </Link>
);

const backupsText = (count: number) => plural(count, 'backup', 'backups');

/** How the last copy went, in a few words. */
function lastCopyText(lastCopy: S3LastCopy | null): string {
  if (!lastCopy) return 'None yet';
  const when = shortInstant(lastCopy.finishedAt);
  if (lastCopy.problem) return `${when}, failed`;
  return `${when}, ${lastCopy.copied === 0 ? 'nothing new to copy' : `${backupsText(lastCopy.copied)} copied`}`;
}

/** The stack's outputs, pasted in: saved once AWS lets this server in. */
const S3OutputsForm: React.FC<{ onConnected: () => Promise<unknown> }> = ({ onConnected }) => {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<S3ConfigRequest>({ defaultValues: NO_OUTPUTS, resolver: zodResolver(s3ConfigRequestSchema) });

  const connect = async (config: S3ConfigRequest) => {
    try {
      await saveS3Config(config);
      toast.success('Connected to S3. Your backups are being copied.');
      await onConnected();
    } catch (error) {
      logger.error({ err: error }, 'Failed to connect to S3');
      toast.error(apiErrorMessage(error, "S3 didn't connect"), { duration: 8000 });
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(connect)(event)}>
      <Flex direction="column" gap="4">
        <FormSection title="2. Connect" description="When the stack is complete, copy these four values from its Outputs tab." columns={1}>
          {OUTPUTS.map(({ name, label }) => {
            const id = `s3-${name}`;
            const error = errors[name]?.message;
            return (
              <FormField key={name} label={label} htmlFor={id} error={error}>
                <TextField.Root id={id} size="3" autoComplete="off" spellCheck={false} disabled={isSubmitting} {...fieldErrorProps(id, error)} {...register(name)} />
              </FormField>
            );
          })}
        </FormSection>
        <FormActions>
          <Button type="submit" size="3" loading={isSubmitting}>
            Connect to S3
          </Button>
        </FormActions>
      </Flex>
    </form>
  );
};

/**
 * Copies of the backups in S3 (the Cloud tab). Setting it up takes two steps: run the
 * CloudFormation template this server makes, then paste the stack's four outputs. Connected, it
 * says how the last copy went, and how to shut this server out of AWS if it is ever stolen.
 */
const S3Backups: React.FC = () => {
  const queryClient = useQueryClient();
  const { confirmAsync, dialogProps } = useConfirmation();
  const { data: status, isLoading, dataUpdatedAt } = useS3StatusQuery();
  const [busy, setBusy] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: s3StatusQueryKey });

  /** Run one of the section's actions, and say if it worked: its failure is a toast with the server's reason. */
  const act = async (work: () => Promise<unknown>, failed: string): Promise<boolean> => {
    setBusy(true);
    try {
      await work();
      return true;
    } catch (error) {
      logger.error({ err: error }, failed);
      toast.error(apiErrorMessage(error, failed));
      return false;
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  const saveTemplate = async () => {
    const { fileName, template } = await getS3Template();
    saveBlob(new Blob([template], { type: 'application/yaml' }), fileName);
  };

  const downloadTemplate = () =>
    act(async () => {
      // Only if it has none, which another tab may have changed: the stack trusts the one there is.
      await createS3Certificate(false);
      await saveTemplate();
    }, "The template didn't download");

  const newCertificate = async () => {
    const confirmed = await confirmAsync({
      title: 'Make a new certificate',
      message:
        'This server gets a new certificate for AWS and downloads a new template. Copies fail until you update the stack in CloudFormation with that template: choose “Replace existing template”. The bucket and its backups stay.',
      variant: 'warning',
      confirmText: 'Make a new certificate',
    });
    if (!confirmed) return;
    if (!(await act(() => createS3Certificate(true), "The new certificate wasn't made"))) return;
    await act(async () => {
      await saveTemplate();
      toast.success('New template downloaded. Update the stack with it, then choose Copy now.', { duration: 8000 });
    }, "The new certificate was made, but its template didn't download. Choose Download the template.");
  };

  const disconnect = async () => {
    const confirmed = await confirmAsync({
      title: 'Disconnect S3',
      message:
        'This server stops copying backups to S3 and forgets its certificate. The bucket and the backups in it stay. To connect again you update the stack with a new template.',
      variant: 'warning',
      confirmText: 'Disconnect',
    });
    if (!confirmed) return;
    await act(async () => {
      await disconnectS3();
      toast.success('S3 disconnected');
    }, "S3 wasn't disconnected");
  };

  if (!status) {
    return (
      <SettingsSection title="Amazon S3" description={ABOUT}>
        {isLoading ? (
          <Flex align="center" gap="3" py="2">
            <NuggetSpinner size={24} />
            <Text color="gray" className={SMALL_TEXT}>
              Loading S3 status...
            </Text>
          </Flex>
        ) : (
          <Notice tone="warn">S3’s status didn’t load. Reload the page to try again.</Notice>
        )}
      </SettingsSection>
    );
  }

  const { certificate, connection, lastCopy } = status;

  if (!connection) {
    return (
      <SettingsSection title="Amazon S3" description={ABOUT} headerAction={<StatusDot tone="gray" className="whitespace-nowrap">Not set up</StatusDot>}>
        <FormSection
          title="1. Set up AWS"
          description="The template makes a private bucket and a role that can add backups to it and list them, but not read, replace or delete them."
          columns={1}
        >
          <Box asChild m="0" pl="5">
            <ol aria-label="Set up AWS" className="list-decimal marker:text-[var(--gray-9)]">
              <li>
                <Text size="2">Download the template. It holds this server’s public certificate and no secret.</Text>
              </li>
              <li>
                <Text size="2">
                  In <Outside href={CLOUDFORMATION_URL}>AWS CloudFormation</Outside>, choose the region you want the bucket in, then Create
                  stack, and upload the template.
                </Text>
              </li>
              <li>
                <Text size="2">Name the stack (nuggets-backups, say), keep the defaults, and tick the box that lets it create IAM resources.</Text>
              </li>
            </ol>
          </Box>
          <Flex>
            <Button size="3" variant={certificate ? 'soft' : 'solid'} onClick={() => void downloadTemplate()} loading={busy}>
              {certificate ? 'Download the template again' : 'Download the template'}
            </Button>
          </Flex>
        </FormSection>
        {certificate && <S3OutputsForm onConnected={refresh} />}
      </SettingsSection>
    );
  }

  const { ended, endsSoon } = certificateState(certificate, dataUpdatedAt);
  const state = status.copying
    ? { tone: 'blue' as const, text: 'Copying…' }
    : ended
      ? { tone: 'red' as const, text: 'Certificate ended' }
      : lastCopy?.problem
        ? { tone: 'red' as const, text: 'Last copy failed' }
        : { tone: 'green' as const, text: 'Connected' };

  return (
    <>
      <SettingsSection
        title="Amazon S3"
        description={ABOUT}
        headerAction={<StatusDot tone={state.tone} className="whitespace-nowrap">{state.text}</StatusDot>}
        actionsStart={
          <Button size="3" variant="soft" color="red" onClick={() => void disconnect()} disabled={busy}>
            Disconnect
          </Button>
        }
        actions={
          <>
            <Button size="3" variant="soft" color="gray" onClick={() => void downloadTemplate()} disabled={busy}>
              Download the template
            </Button>
            <Button size="3" variant="soft" color="gray" onClick={() => void newCertificate()} disabled={busy}>
              New certificate…
            </Button>
            <Button size="3" onClick={() => void act(startS3Copy, "The copy didn't start")} disabled={busy || status.copying}>
              {status.copying ? 'Copying…' : 'Copy now'}
            </Button>
          </>
        }
      >
        {lastCopy?.problem && !status.copying && (
          <Notice tone="danger" title={lastCopy.failed > 0 ? `${backupsText(lastCopy.failed)} not copied` : 'Backups weren’t copied'}>
            {lastCopy.problem} The next copy tries again.
          </Notice>
        )}
        {ended && (
          <Notice tone="danger" title="The certificate has ended">
            Backups aren’t copied until you make a new one and update the stack with its template.
          </Notice>
        )}
        {endsSoon && certificate && (
          <Notice tone="warn" title="The certificate ends soon">
            Make a new one and update the stack with its template, or copies stop on {formatInstantDate(certificate.expiresAt, undefined, MEDIUM_DATE)}.
          </Notice>
        )}
        <Box>
          <KeyValueList
            labels="whole"
            items={[
              { label: 'Bucket', value: connection.bucket },
              { label: 'Folder', value: connection.folder },
              { label: 'Last copy', value: lastCopyText(lastCopy) },
              ...(certificate ? [{ label: 'Certificate ends', value: formatInstantDate(certificate.expiresAt, undefined, MEDIUM_DATE) }] : []),
            ]}
          />
        </Box>
        <ToggleField
          label="Copy new backups automatically"
          hint="Each new backup is copied once it is made, with any the bucket is missing"
          checked={status.autoCopy}
          onCheckedChange={(on) => void act(() => updateS3Settings(on), "The setting wasn't saved")}
          disabled={busy}
        />
        <Notice tone="neutral" title="If this server is stolen">
          Turn off the <Code>nuggets-backups</Code> trust anchor in <Outside href={TRUST_ANCHORS_URL}>IAM Roles Anywhere</Outside>, in the bucket’s
          region. This server can’t sign in to AWS after that; a sign-in it already has ends within an hour. It could never read, replace or delete the copies.
        </Notice>
        <Text as="p" color="gray" className={SMALL_TEXT}>
          To restore a copy, download it from the bucket in the AWS console and choose it on the Restore tab. You need your backup key.
        </Text>
      </SettingsSection>
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default S3Backups;
