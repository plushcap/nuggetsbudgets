import React, { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ACCOUNT_TYPE_LABELS, institutionCreateSchema, vocabularyLabel } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { errorMessage } from '../utils/errors';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { Badge, Box, Button, Flex, Text } from '@radix-ui/themes';
import { useInstitutionQuery, useInstitutionsQuery, useUpdateInstitutionMutation } from '../hooks/queries/referenceData';
import { useAccountsQuery } from '../hooks/queries';
import SettingsPageHeader from '../components/SettingsPageHeader';
import { eyebrowText } from '../components/Eyebrow';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import SectionCard from '../components/SectionCard';
import MonogramTile from '../components/MonogramTile';
import EmptyState from '../components/EmptyState';
import PageLoader from '../components/PageLoader';
import StretchedLink from '../components/StretchedLink';
import InstitutionFormFields, { type InstitutionFormData, createDefaultInstitutionForm } from '../components/forms/InstitutionFormFields';
import PageContainer, { PageStack } from '../components/PageContainer';
import { EMPTY_LIST } from '../utils/emptyList';
import type { Account } from '../services/api/types';
import InstitutionLogoField from '../components/institutions/InstitutionLogoField';
import { useInstitutionLogo } from '../hooks/useInstitutionLogo';

const LIST_PATH = '/settings/institutions';
const EYEBROW = eyebrowText('Settings', 'Institutions');

const countWords = (count: number): string => `${count} ${count === 1 ? 'account' : 'accounts'}`;

/** The accounts held at the institution: each a link to its page. */
const InstitutionAccounts: React.FC<{ accounts: readonly Account[]; state: 'loading' | 'failed' | 'ready' }> = ({ accounts, state }) => (
  <SectionCard
    label="Accounts at this institution"
    {...(state === 'ready' ? { aside: <Text color="gray" className="note-text">{countWords(accounts.length)}</Text> } : {})}
  >
    {state === 'loading' ? (
      <PageLoader label="Loading accounts" minHeight="6rem" size={28} />
    ) : state === 'failed' ? (
      <EmptyState bare compact level={3} title="The accounts didn’t load" description="The institution itself can still be edited." />
    ) : accounts.length === 0 ? (
      <EmptyState
        bare
        compact
        level={3}
        title="No accounts yet"
        description="Choose this institution on an account’s edit page and it is listed here."
      />
    ) : (
      <Box asChild m="0" p="0">
        <ul className="list-none">
          {accounts.map((account) => (
            <Flex key={account.uuid} asChild align="center" gap="3" px="20px" py="13px" position="relative">
              <li className="row-hover border-b border-[var(--hairline-soft)] last:border-b-0">
                <MonogramTile name={account.name} />
                <Flex direction="column" minWidth="0" flexGrow="1">
                  <Text size="2" weight="medium" className="[overflow-wrap:anywhere]" asChild>
                    <StretchedLink to={`/accounts/${account.uuid}`}>{account.name}</StretchedLink>
                  </Text>
                  <Text as="span" color="gray" className="note-text">
                    {vocabularyLabel(ACCOUNT_TYPE_LABELS, account.account_type)}
                  </Text>
                </Flex>
                {account.close_account && <Badge color="gray">Closed</Badge>}
                {account.hide_account && <Badge color="gray">Hidden</Badge>}
              </li>
            </Flex>
          ))}
        </ul>
      </Box>
    )}
  </SectionCard>
);

const EditInstitutionPage: React.FC = () => {
  const navigate = useNavigate();
  const { uuid } = useParams<{ uuid: string }>();
  const updateInstitutionMutation = useUpdateInstitutionMutation();
  const loading = updateInstitutionMutation.isPending;

  const {
    data: institution,
    isLoading: loadingData,
    error: loadError,
  } = useInstitutionQuery(uuid, { meta: { suppressErrorToast: true } });
  // For the duplicate-name warning and the list of its accounts: the form doesn't wait for either.
  const { data: institutions = EMPTY_LIST } = useInstitutionsQuery({ meta: { suppressErrorToast: true } });
  // Hidden accounts too: they are at the institution all the same.
  const {
    data: accounts = EMPTY_LIST,
    isLoading: loadingAccounts,
    isError: accountsFailed,
  } = useAccountsQuery(true, { meta: { suppressErrorToast: true } });

  const form = useForm<InstitutionFormData>({
    defaultValues: createDefaultInstitutionForm(),
    resolver: zodResolver(institutionCreateSchema) as never,
  });
  const { handleSubmit, reset } = form;
  // A logo chosen or removed here is saved with the institution.
  const logo = useInstitutionLogo();

  // Populate the form once the institution loads.
  useEffect(() => {
    if (institution) {
      reset({ name: institution.name, notes: institution.notes || '' });
    }
  }, [institution, reset]);

  // On load failure, notify and return to the list (preserves prior behavior).
  useEffect(() => {
    if (loadError) {
      logger.error({ err: loadError, uuid }, 'Failed to load institution');
      toast.error('Failed to load institution');
      navigate(LIST_PATH);
    }
  }, [loadError, uuid, navigate]);

  const onSubmit = async (data: InstitutionFormData) => {
    if (!uuid) return;
    try {
      await updateInstitutionMutation.mutateAsync({
        uuid,
        data: {
          name: data.name.trim(),
          // A PUT replaces the institution: cleared notes are sent as none.
          notes: data.notes?.trim() || null,
        },
      });
      await logo.saveFor(uuid, !!institution?.institution_image);

      toast.success('Institution updated successfully');
      navigate(LIST_PATH);
    } catch (error) {
      logger.error({ err: error, uuid }, 'Failed to update institution');
      toast.error(errorMessage(error, 'Failed to update institution'));
    }
  };

  if (loadingData) {
    return (
      <PageContainer width="form">
        <SettingsPageHeader eyebrow={EYEBROW} title="Edit institution" backPath={LIST_PATH} />
        <PageLoader label="Loading institution" />
      </PageContainer>
    );
  }

  if (!institution) {
    return (
      <PageContainer width="form">
        <SettingsPageHeader eyebrow={EYEBROW} title="Edit institution" backPath={LIST_PATH} />
        <EmptyState
          title="Institution not found"
          description="It may have been deleted, or the address is for another ledger."
          action={
            <Button asChild>
              <RouterLink to={LIST_PATH}>Back to institutions</RouterLink>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const otherNames = institutions.filter((other) => other.uuid !== institution.uuid).map((other) => other.name);
  const itsAccounts = accounts.filter((account) => account.institution_uuid === institution.uuid);

  return (
    <PageContainer width="form">
      <SettingsPageHeader eyebrow={EYEBROW} title={`Edit ${institution.name}`} backPath={LIST_PATH} />

      <PageStack>
        <FormCard onSubmit={handleSubmit(onSubmit)}>
          <InstitutionFormFields
            form={form}
            otherNames={otherNames}
            logo={<InstitutionLogoField logo={logo} savedImage={institution.institution_image} />}
          />
          <FormActions>
            <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(LIST_PATH)}>
              Cancel
            </Button>
            <Button size="3" type="submit" loading={loading}>
              Save
            </Button>
          </FormActions>
        </FormCard>

        <InstitutionAccounts
          accounts={itsAccounts}
          state={loadingAccounts ? 'loading' : accountsFailed ? 'failed' : 'ready'}
        />
      </PageStack>
    </PageContainer>
  );
};

export default EditInstitutionPage;
