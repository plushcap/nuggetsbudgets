import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Flex, Heading, Link, Strong, Text } from '@radix-ui/themes';
import SettingsSection from '../SettingsSection';
import { Outside } from '../Outside';
import { AWS_CONSOLE, S3_HELP_ID } from './s3Links';

const Topic: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <Flex direction="column" gap="2">
    <Heading as="h3" size="2" weight="bold">
      {title}
    </Heading>
    {children}
  </Flex>
);

const Paragraph: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text as="p" size="2">
    {children}
  </Text>
);

const Steps: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <Box asChild m="0" pl="5">
    <ol aria-label={label} className="list-decimal marker:text-[var(--gray-9)]">
      {children}
    </ol>
  </Box>
);

const Step: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <li>
    <Text size="2">{children}</Text>
  </li>
);

const Bullets: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box asChild m="0" pl="5">
    <ul className="list-disc marker:text-[var(--gray-9)]">{children}</ul>
  </Box>
);

const CloudTab = () => (
  <Link asChild underline="always">
    <RouterLink to="/settings/backup?tab=cloud">Settings → Backups → Cloud</RouterLink>
  </Link>
);

/**
 * Help's guide to copying backups to S3: every step of the setup, in AWS's own words for its
 * buttons, then restoring, renewing the certificate, a stolen server and what may go wrong. The
 * Cloud tab has the short version and leads here.
 */
const S3BackupsHelp: React.FC = () => (
  <SettingsSection
    id={S3_HELP_ID}
    title="Copying backups to Amazon S3"
    description="How to keep a copy of every backup in a bucket in your own AWS account. You set it up once. It takes a deployment admin of Nuggets who may also make IAM roles in the AWS account."
  >
    <Topic title="How it works">
      <Paragraph>
        Nuggets signs in to AWS as an IAM role, so you never make or paste an AWS access key. It proves who it is with a certificate it makes
        itself, which AWS calls IAM Roles Anywhere. The role can add backups to one bucket and see each one’s name and size, which is how the backup list knows a copy is there. It can’t read,
        replace or delete them.
      </Paragraph>
      <Paragraph>
        Only encrypted backups are copied, so you need a backup key first. AWS charges for the storage the copies use; IAM Roles Anywhere
        itself is free.
      </Paragraph>
    </Topic>
    <Topic title="1. Get the template from Nuggets">
      <Steps label="Get the template from Nuggets">
        <Step>
          Open <CloudTab /> and find Amazon S3.
        </Step>
        <Step>
          Choose <Strong>Download the template</Strong>. The file, nuggets-backups-s3.yaml, tells AWS what to make. It holds this server’s public
          certificate and no secret.
        </Step>
      </Steps>
    </Topic>
    <Topic title="2. Make the stack in AWS">
      <Steps label="Make the stack in AWS">
        <Step>
          Sign in to AWS and open <Outside href={AWS_CONSOLE.cloudFormation}>CloudFormation</Outside>. At the top right, choose the region you want
          your backups kept in.
        </Step>
        <Step>
          Choose <Strong>Create stack</Strong> (with new resources, if it asks), then <Strong>Choose an existing template</Strong> and{' '}
          <Strong>Upload a template file</Strong>. Choose the file you downloaded, then <Strong>Next</Strong>.
        </Step>
        <Step>
          Name the stack: nuggets-backups will do. KeepDays is how long AWS keeps each copy; 0 keeps them all. Choose <Strong>Next</Strong>.
        </Step>
        <Step>
          Keep the rest as it is. Tick the box that says CloudFormation might create IAM resources, which is the role, then <Strong>Next</Strong> and{' '}
          <Strong>Submit</Strong>.
        </Step>
        <Step>Wait a minute or two, until the stack says CREATE_COMPLETE.</Step>
      </Steps>
    </Topic>
    <Topic title="3. Connect Nuggets">
      <Steps label="Connect Nuggets">
        <Step>
          Open the stack’s <Strong>Outputs</Strong> tab. It has four values: BucketName, TrustAnchorArn, ProfileArn and RoleArn.
        </Step>
        <Step>Copy each one into the field of the same name on the Cloud tab.</Step>
        <Step>
          Choose <Strong>Connect to S3</Strong>. Nuggets signs in and looks in the bucket before it saves anything, then copies the backups you
          have. Each new one is copied after it is made.
        </Step>
      </Steps>
    </Topic>
    <Topic title="Restoring a copy">
      <Paragraph>
        Nuggets can’t read the bucket, so you fetch the copy yourself. In <Outside href={AWS_CONSOLE.s3}>Amazon S3</Outside>, open the bucket and its
        nuggets folder, and download the backup. Then choose that file on the Restore tab. You need your backup key, as for any backup.
      </Paragraph>
      <Paragraph>
        On a new server, because the old one broke or was stolen, the Restore tab refuses the file: it takes only backups this server signed.
        Use the restore command on the new server instead, which the refusal spells out. It still needs your backup key, so keep a copy of the key
        away from the server.
      </Paragraph>
    </Topic>
    <Topic title="When the certificate ends">
      <Paragraph>The certificate lasts five years. Nuggets warns you on the Backups page in the last three months.</Paragraph>
      <Steps label="Renew the certificate">
        <Step>
          On the Cloud tab, choose <Strong>New certificate…</Strong>. A new template downloads.
        </Step>
        <Step>
          In CloudFormation, choose your stack, then <Strong>Update</Strong> and <Strong>Make a direct update</Strong>.
        </Step>
        <Step>
          Choose <Strong>Replace existing template</Strong>, upload the new file, keep everything else and choose <Strong>Submit</Strong>. The
          bucket and its backups stay.
        </Step>
        <Step>
          Back in Nuggets, choose <Strong>Copy now</Strong>, which copies any backup the bucket missed.
        </Step>
      </Steps>
    </Topic>
    <Topic title="If the server is stolen">
      <Paragraph>
        In <Outside href={AWS_CONSOLE.rolesAnywhere}>IAM Roles Anywhere</Outside>, in the region of the stack, turn off the trust anchor called
        nuggets-backups. The server can’t sign in to AWS again; a sign-in it already has ends within an hour.
      </Paragraph>
    </Topic>
    <Topic title="If it doesn’t connect">
      <Bullets>
        <Step>
          <Strong>AWS didn’t accept this server’s certificate.</Strong> The stack was made with an older template. Download the template again
          and update the stack with it, as above. Check too that the server’s clock is right.
        </Step>
        <Step>
          <Strong>AWS has no trust anchor, profile or role with those ARNs, or no bucket with that name.</Strong> Copy the four outputs again, each into its own field.
        </Step>
        <Step>
          <Strong>AWS couldn’t be reached.</Strong> The server needs to reach amazonaws.com on the internet.
        </Step>
      </Bullets>
    </Topic>
  </SettingsSection>
);

export default S3BackupsHelp;
