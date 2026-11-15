import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Text } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { clearAllTestData, generateAllTestData, generateTestAccountInstitutions, generateTestAccounts, generateTestBudgetItems, generateTestBudgetPeriods, generateTestCategories, generateTestTransactions } from '../services/api';
import { logger } from '../utils/logger';
import { useAuth } from '../contexts/AuthContext';
import { useConfirmation } from '../hooks/useConfirmation';
import ConfirmationDialog from '../components/ConfirmationDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import SettingsCheckField from '../components/SettingsCheckField';
import FormSection from '../components/FormSection';
import { SMALL_TEXT } from '../components/templateStyles';
import PageContainer, { PageStack } from '../components/PageContainer';

/** The budget periods the generator makes when asked for them alone. */
const SAMPLE_MONTHS = [
  { year: 2024, monthNumber: 1 },
  { year: 2024, monthNumber: 2 },
  { year: 2024, monthNumber: 3 },
];

/**
 * The kinds of sample data, in the order they are generated: each builds on the ones before it
 * (accounts belong to institutions, transactions to accounts and budget items).
 */
const PARTS = [
  { key: 'categories', label: 'Categories', hint: 'Groups for budget items.', run: () => generateTestCategories() },
  { key: 'account-institutions', label: 'Institutions', hint: 'Banks, card issuers and brokerages for the accounts.', run: () => generateTestAccountInstitutions() },
  { key: 'accounts', label: 'Accounts', hint: 'Checking, savings, a credit card and an investment account.', run: () => generateTestAccounts() },
  { key: 'budget-periods', label: 'Budget periods', hint: 'January to March 2024.', run: () => generateTestBudgetPeriods(SAMPLE_MONTHS) },
  { key: 'budget-items', label: 'Budget items', hint: 'Utilities, transportation, insurance and an income.', run: () => generateTestBudgetItems() },
  { key: 'transactions', label: 'Transactions', hint: 'Income, expenses, starting balances and transfers.', run: () => generateTestTransactions() },
] as const;

type PartKey = (typeof PARTS)[number]['key'];

const everyPart = (chosen: boolean): Record<PartKey, boolean> =>
  Object.fromEntries(PARTS.map((part) => [part.key, chosen])) as Record<PartKey, boolean>;

/**
 * Settings → Test data, in development builds only: fill this ledger with made-up sample data,
 * or delete everything in it.
 */
const TestDataPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { activeTenant } = useAuth();
  const [chosen, setChosen] = useState<Record<PartKey, boolean>>(() => everyPart(true));
  // What is running: the whole set, one part of a chosen few, or the clear.
  const [running, setRunning] = useState<'all' | PartKey | 'clear' | null>(null);

  const { confirmAsync, dialogProps } = useConfirmation();

  const wanted = PARTS.filter((part) => chosen[part.key]);
  const everything = wanted.length === PARTS.length;
  const generating = running !== null && running !== 'clear';

  const handleGenerate = async () => {
    try {
      if (everything) {
        // The whole sample set, made by the server in one request.
        setRunning('all');
        const result = await generateAllTestData();
        toast.success('All test data generated successfully!');
        logger.info({ result }, 'Test data generated successfully');
      } else {
        // Only the ticked kinds, one request each, in the order they depend on each other.
        for (const part of wanted) {
          setRunning(part.key);
          try {
            const result = await part.run();
            logger.info({ result, part: part.key }, 'Test data generated successfully');
          } catch (error) {
            logger.error({ err: error, part: part.key }, 'Failed to generate test data');
            toast.error(`Failed to generate ${part.label.toLowerCase()}`);
            return;
          }
        }
        toast.success(`Generated ${wanted.map((part) => part.label.toLowerCase()).join(', ')}`);
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to generate test data');
      toast.error('Failed to generate test data');
    } finally {
      // Generated or cleared data touches every screen, even when the call failed partway.
      void queryClient.invalidateQueries();
      setRunning(null);
    }
  };

  const ledgerName = activeTenant?.name;

  const handleClearAllTestData = async () => {
    const confirmed = await confirmAsync({
      title: ledgerName ? `Delete all of ${ledgerName}'s data` : "Delete all of this ledger's data",
      message: `This deletes every account, transaction, budget item, budget period, category and institution in ${ledgerName ?? 'this ledger'}, not only generated test data. It can't be undone.`,
      variant: 'danger',
      confirmText: 'Delete everything',
      cancelText: 'Cancel',
      details: [
        'Every account in this ledger',
        'Every transaction',
        'All budget items, periods and categories',
        'This is permanent'
      ]
    });

    if (!confirmed) return;

    setRunning('clear');
    try {
      await clearAllTestData();
      toast.success("All of this ledger's data was deleted");
    } catch (error) {
      logger.error({ err: error }, 'Failed to clear test data');
      toast.error('Failed to clear test data');
    } finally {
      // Generated or cleared data touches every screen, even when the call failed partway.
      void queryClient.invalidateQueries();
      setRunning(null);
    }
  };

  const runningPart = PARTS.find((part) => part.key === running);

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · Deployment · Dev only"
        title="Test data"
        subtitle="Generate sample data for development. Never shown in production."
      />

      <PageStack>
        <SettingsSection
          title="Generate"
          description="Made-up accounts, budgets and transactions, added to this ledger. Use it only in a development or demonstration ledger."
          actionsStart={
            <Button
              size="3"
              variant="ghost"
              color="gray"
              disabled={running !== null}
              onClick={() => setChosen(everyPart(!everything))}
            >
              {everything ? 'Select none' : 'Select all'}
            </Button>
          }
          actions={
            <Button size="3" onClick={() => void handleGenerate()} disabled={running !== null || wanted.length === 0} loading={generating}>
              Generate test data
            </Button>
          }
        >
          <FormSection>
            {PARTS.map((part) => (
              <SettingsCheckField
                key={part.key}
                id={`test-data-${part.key}`}
                label={part.label}
                hint={part.hint}
                checked={chosen[part.key]}
                disabled={running !== null}
                onCheckedChange={(checked) => setChosen((current) => ({ ...current, [part.key]: checked }))}
              />
            ))}
          </FormSection>
          <Text as="p" color="gray" className={SMALL_TEXT} role="status">
            {running === 'all'
              ? 'Generating the whole sample set…'
              : runningPart
                ? `Generating ${runningPart.label.toLowerCase()}…`
                : everything
                  ? 'With every box ticked, the whole sample set is made in one step.'
                  : wanted.length === 0
                    ? 'Tick what to generate.'
                    : 'The ticked kinds are made one after another, in the order shown: each builds on the ones before it.'}
          </Text>
        </SettingsSection>

        <SettingsSection
          danger
          title="Clear"
          description="Deletes all of this ledger's data: every account, transaction, budget item, budget period, category and institution, not only generated test data. It can't be undone."
          actions={
            <Button size="3" color="red" onClick={() => void handleClearAllTestData()} disabled={running !== null} loading={running === 'clear'}>
              Delete all of this ledger&apos;s data
            </Button>
          }
        />
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default TestDataPage;
