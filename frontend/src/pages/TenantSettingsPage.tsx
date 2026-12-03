import React from 'react';
import { Button, Flex, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { MemberDto } from '@nuggets/shared';
import { useAuth } from '../contexts/AuthContext';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField } from '../components/FormSection';
import MembershipManager from '../components/MembershipManager';
import AddLedgerMemberForm from '../components/AddLedgerMemberForm';
import RadixMerchantSelector from '../components/RadixMerchantSelector';
import {
  useCurrentTenantQuery,
  useTenantMembersQuery,
  useRenameTenantMutation,
  useAddTenantMemberMutation,
  useSetTenantMemberAdminMutation,
  useSetTenantMemberFlagsMutation,
  useRemoveTenantMemberMutation,
  useSetBalanceAdjustmentMerchantMutation,
} from '../hooks/queries/tenants';
import { useMerchantsQuery } from '../hooks/queries/referenceData';
import { useSeededState } from '../hooks/useSeededState';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer from '../components/PageContainer';
import { errorMessage } from '../utils/errors';

const EYEBROW = 'Settings · This ledger';
const TITLE = 'Ledger & members';

/**
 * Tenant-admin management of the ACTIVE tenant (the UI's ledger): rename + members. Any
 * member can view; editing requires a tenant admin (tenantRole === 'admin'). Members are added
 * from the ledger's organization.
 */
const TenantSettingsPage: React.FC = () => {
  const { user, activeTenant, tenantRole, orgRole, isDeploymentAdmin } = useAuth();
  const canManage = tenantRole === 'admin';
  // Global account flags (lock / no-sign-in) live on the users row, so editing
  // them is reserved for org admins and deployment admins (not tenant-only admins).
  const canManageUserFlags = isDeploymentAdmin || orgRole === 'admin';

  const { data: tenant, isLoading, error, refetch, isRefetching } = useCurrentTenantQuery({ enabled: !!activeTenant });
  const { data: members = EMPTY_LIST as MemberDto[], isLoading: membersLoading } = useTenantMembersQuery({ enabled: !!activeTenant });

  const renameMutation = useRenameTenantMutation();
  const addMember = useAddTenantMemberMutation();
  const setAdmin = useSetTenantMemberAdminMutation();
  const setFlags = useSetTenantMemberFlagsMutation();
  const removeMember = useRemoveTenantMemberMutation();
  const setMerchant = useSetBalanceAdjustmentMerchantMutation();
  const { data: merchants = [] } = useMerchantsQuery({ lite: true }, { enabled: !!activeTenant });

  // The name field, set to the ledger's name each time that loads or changes.
  const [name, setName] = useSeededState<string>((current) => tenant?.name || current || '', [tenant?.name]);

  // The selector is keyed by merchant name; we persist by uuid. Kept in sync
  // with the server value.
  const [merchantName, setMerchantName] = useSeededState<string>(
    () => tenant?.balanceAdjustmentMerchant?.name ?? '',
    [tenant?.balanceAdjustmentMerchant?.name],
  );

  if (!activeTenant) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title={TITLE} />
        <EmptyState title="No ledger selected" description="Choose a ledger from the switcher to manage it." />
      </PageContainer>
    );
  }

  if (isLoading) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title={TITLE} />
        <PageLoader label="Loading ledger…" />
      </PageContainer>
    );
  }

  if (error && !tenant) {
    return (
      <LoadError
        title="The ledger didn't load"
        message="The server couldn't be reached, or it failed. Nothing was changed."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  const handleRename = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === tenant?.name) return;
    try {
      await renameMutation.mutateAsync(trimmed);
      toast.success('Ledger renamed');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not rename ledger'));
    }
  };

  const saveMerchant = async (merchantUuid: string | null) => {
    try {
      await setMerchant.mutateAsync(merchantUuid);
      toast.success(
        merchantUuid ? 'Balance adjustment merchant updated' : 'Balance adjustment merchant cleared'
      );
    } catch (err) {
      toast.error(errorMessage(err, 'Could not update merchant'));
    }
  };

  const ledgerName = tenant?.name ?? activeTenant.name;
  const organizationName = tenant?.organization.name ?? activeTenant.organizationName;

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow={EYEBROW}
        title={TITLE}
        subtitle={`The ${ledgerName} ledger, in the ${organizationName} organization.`}
      />

      <DetailLayout
        side={
          <>
            <SettingsSection
              title="Ledger name"
              {...(canManage
                ? {
                    actions: (
                      <Button
                        type="submit"
                        form="ledger-name-form"
                        size="3"
                        loading={renameMutation.isPending}
                        disabled={!name.trim() || name.trim() === tenant?.name}
                      >
                        Save
                      </Button>
                    ),
                  }
                : {})}
            >
              {canManage ? (
                <form
                  id="ledger-name-form"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleRename();
                  }}
                >
                  <FormSection columns={1}>
                    <FormField label="Name" htmlFor="ledger-name">
                      <TextField.Root id="ledger-name" size="3" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
                    </FormField>
                  </FormSection>
                </form>
              ) : (
                <Text as="p" size="3" weight="medium">
                  {tenant?.name}
                </Text>
              )}
            </SettingsSection>

            <SettingsSection
              title="Balance adjustment merchant"
              description="Used when Nuggets adjusts a balance to match the bank: the manual “Adjust balance” action and the SimpleFin auto-rebalance. Optional."
            >
              {canManage ? (
                <FormSection columns={1}>
                  <FormField label="Merchant" htmlFor="balance-adjustment-merchant" labelId="balance-adjustment-merchant-label">
                    <Flex direction="column" gap="2">
                      <RadixMerchantSelector
                        aria-labelledby="balance-adjustment-merchant-label"
                        value={merchantName}
                        onChange={setMerchantName}
                        onSelectMerchant={(m) => {
                          if (m) {
                            setMerchantName(m.name);
                            void saveMerchant(m.uuid);
                          }
                        }}
                        merchants={merchants}
                        placeholder="Search merchants…"
                        size="3"
                        disabled={setMerchant.isPending}
                      />
                      {merchantName && (
                        <Flex justify="end">
                          <Button
                            variant="ghost"
                            size="2"
                            onClick={() => {
                              setMerchantName('');
                              void saveMerchant(null);
                            }}
                            disabled={setMerchant.isPending}
                          >
                            Clear
                          </Button>
                        </Flex>
                      )}
                    </Flex>
                  </FormField>
                </FormSection>
              ) : (
                <Text as="p" size="3" weight="medium">
                  {tenant?.balanceAdjustmentMerchant?.name ?? 'None'}
                </Text>
              )}
            </SettingsSection>
          </>
        }
      >
        <MembershipManager
          members={members}
          loading={membersLoading}
          canManage={canManage}
          currentUserUuid={user?.uuid}
          entityLabel="ledger"
          addControl={
            <AddLedgerMemberForm
              organizationName={activeTenant.organizationName}
              canInvite={isDeploymentAdmin || orgRole === 'admin'}
              onAdd={async (email, isAdmin) => {
                await addMember.mutateAsync({ email, isAdmin });
              }}
            />
          }
          onToggleAdmin={async (m, isAdmin) => {
            await setAdmin.mutateAsync({ uuid: m.uuid, isAdmin });
          }}
          onRemoveMember={async (m) => {
            await removeMember.mutateAsync(m.uuid);
          }}
          canManageUserFlags={canManageUserFlags}
          onToggleLocked={async (m, locked) => {
            await setFlags.mutateAsync({ uuid: m.uuid, flags: { isLocked: locked } });
          }}
          onToggleLoginDisabled={async (m, disabled) => {
            await setFlags.mutateAsync({ uuid: m.uuid, flags: { loginDisabled: disabled } });
          }}
        />
      </DetailLayout>
    </PageContainer>
  );
};

export default TenantSettingsPage;
