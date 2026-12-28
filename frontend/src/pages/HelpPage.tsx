import React from 'react';
import { Link } from 'react-router-dom';
import { Box, Flex, Heading, Link as TextLink, Text } from '@radix-ui/themes';
import { ACTIVITY_GROUPS, ACTIVITY_GROUP_LABELS, ACTIVITY_KINDS, ACTIVITY_KIND_INFO, ACTIVITY_SOURCES, ACTIVITY_SOURCE_INFO, TAX_TYPES, TAX_TYPE_HELP, TAX_TYPE_LABELS, activityGroupOf } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import SettingsSection from '../components/SettingsSection';
import S3BackupsHelp from '../components/backup/S3BackupsHelp';

/** A field's choices, each with what it means. */
const Choices: React.FC<{ choices: readonly { label: string; help: string }[] }> = ({ choices }) => (
  <Box asChild m="0" p="0">
    <dl>
      {choices.map(({ label, help }) => (
        <Flex key={label} direction={{ initial: 'column', sm: 'row' }} gap={{ initial: '1', sm: '4' }} py="2" className="border-t border-[var(--hairline-soft)] first:border-t-0">
          <Text asChild size="2" weight="medium">
            <Box asChild flexShrink="0" width={{ initial: 'auto', sm: '200px' }}>
              <dt>{label}</dt>
            </Box>
          </Text>
          <Text asChild size="2" color="gray">
            <dd className="m-0">{help}</dd>
          </Text>
        </Flex>
      ))}
    </dl>
  </Box>
);

const GROUP_HELP = {
  money_in: 'Money and shares that are new to the account.',
  money_out: 'Money that left your investments.',
  earnings: 'What your investments paid you, or made when sold.',
  costs: 'What was charged or taxed inside the account.',
  internal: 'Moves that make you neither richer nor poorer, and adjustments.',
} as const;

/**
 * Help: what the fields on a transaction mean, and each of their choices; then how to copy backups to S3. The fields' words are the app's
 * own (@nuggets/shared), the same ones the fields show beside them. It needs no ledger.
 */
const HelpPage: React.FC = () => (
  <PageContainer>
    <PageHeader eyebrow="Help" title="Guides and what the fields mean" subtitle="How to set up copies of your backups, and the fields that sort a transaction for the investment reports and your taxes." />
    <PageStack>
      <SettingsSection
        id="activity-types"
        title="Activity type"
        description="What a transaction in an investment account is. The activity report and the fees on the Costs page add them up. It changes no amount, balance or budget. For taxes only one thing matters: calling a payment a dividend, or not one, changes the dividends the tax estimate counts."
      >
        <Text as="p" size="2">
          Nuggets works it out from the bank’s wording each time you look. When it is wrong or missing, edit the transaction and choose one; you can use your answer for every row of the account that says the same. A type’s group comes with it, so there is nothing else to choose. You can rename the types and add your own in{' '}
          <TextLink asChild underline="always">
            <Link to="/settings/activity-types">Settings</Link>
          </TextLink>
          .
        </Text>
        {ACTIVITY_GROUPS.map((group) => (
          <Flex key={group} direction="column" gap="1">
            <Heading as="h3" size="2" weight="bold">
              {ACTIVITY_GROUP_LABELS[group]}
            </Heading>
            <Text as="p" size="2" color="gray">
              {GROUP_HELP[group]}
            </Text>
            <Choices choices={ACTIVITY_KINDS.filter((kind) => activityGroupOf(kind) === group).map((kind) => ACTIVITY_KIND_INFO[kind])} />
          </Flex>
        ))}
      </SettingsSection>
      <SettingsSection
        id="sources"
        title="Source"
        description="Which part of a retirement account the money is in. Only retirement accounts have it, and the imported history fills it in. It says how the money is taxed later; it doesn’t feed this year’s tax estimate."
      >
        <Choices choices={ACTIVITY_SOURCES.map((source) => ACTIVITY_SOURCE_INFO[source])} />
      </SettingsSection>
      <SettingsSection
        id="tax-types"
        title="Tax type"
        description="What a transaction is for this year’s taxes. The tax estimate adds up the ones that have one. A transaction offers only the types that fit its account and which way the money went."
      >
        <Choices choices={TAX_TYPES.map((type) => ({ label: TAX_TYPE_LABELS[type], help: TAX_TYPE_HELP[type] }))} />
      </SettingsSection>
      <SettingsSection id="wrong-signs" title="When the bank has the sign wrong" description="Some banks send a contribution as money out, or a fee as money in.">
        <Text as="p" size="2">
          Nuggets keeps the bank’s amount, so your balance still agrees with the bank. Edit the transaction and choose to count it the other way: only the activity report and the fees use the corrected amount. In the transaction list, the Activity type filter has a choice for signs that look wrong.
        </Text>
      </SettingsSection>
      <S3BackupsHelp />
    </PageStack>
  </PageContainer>
);

export default HelpPage;
