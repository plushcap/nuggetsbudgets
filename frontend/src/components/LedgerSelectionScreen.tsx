import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { Flex, Box, Heading, Text, Button, TextField, Select } from '@radix-ui/themes';
import FormSelectRoot from './forms/FormSelectRoot';
import { useAuth } from '../contexts/AuthContext';
import { createOrgBudget } from '../services/api';
import { logger } from '../utils/logger';
import ShellPanel from './shell/ShellPanel';
import PageLoader from './PageLoader';
import { errorMessage } from '../utils/errors';

/** The heading and the line under it that open each state of the screen. */
const Intro: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <Flex direction="column" gap="1">
    <Heading as="h1" size="6">{title}</Heading>
    <Text as="p" color="gray">{children}</Text>
  </Flex>
);

/**
 * Shown by {@link RequireLedger} when the user has no active ledger. Adapts to who
 * they are (issue: no-ledger UX):
 *  - exactly one accessible ledger → select it automatically;
 *  - several → a picker (grouped by organization);
 *  - none, and they can administer an org → create their first ledger inline;
 *  - none, deployment admin without an org → point them at the Organizations console;
 *  - none, not an admin → tell them to ask an admin (the only real recovery path).
 */
const LedgerSelectionScreen: React.FC = () => {
  const { tenants, organizations, isDeploymentAdmin, switchTenant } = useAuth();

  const adminOrgs = useMemo(() => organizations.filter((o) => o.role === 'admin'), [organizations]);
  const [orgUuid, setOrgUuid] = useState('');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // A lone accessible ledger that wasn't auto-selected server-side (e.g. one the
  // user can see via org-admin but isn't a direct member of): just open it.
  const onlyTenantUuid = tenants.length === 1 ? (tenants[0]?.uuid ?? null) : null;
  useEffect(() => {
    if (onlyTenantUuid) void switchTenant(onlyTenantUuid);
  }, [onlyTenantUuid, switchTenant]);

  // ----- exactly one ledger: auto-selecting -----
  if (tenants.length === 1) {
    return <PageLoader label="Opening your ledger…" />;
  }

  // ----- several ledgers: pick one -----
  if (tenants.length >= 2) {
    const groups = new Map<string, { orgName: string; items: typeof tenants }>();
    for (const t of tenants) {
      const g = groups.get(t.organizationUuid) ?? { orgName: t.organizationName, items: [] };
      g.items.push(t);
      groups.set(t.organizationUuid, g);
    }
    return (
      <ShellPanel>
        <Intro title="Choose a ledger">Pick the ledger you want to work in. You can switch at any time from the menu.</Intro>
        <Flex direction="column" gap="4" mt="4">
          {[...groups.entries()].map(([uuid, group]) => (
            <Box key={uuid}>
              <Text as="div" color="gray" className="caps-label">{group.orgName}</Text>
              <Flex direction="column" gap="2" mt="2">
                {group.items.map((t) => (
                  <Button
                    key={t.uuid}
                    variant="soft"
                    color="gray"
                    size="3"
                    onClick={() => void switchTenant(t.uuid)}
                    style={{ justifyContent: 'space-between' }}
                  >
                    <Text truncate>{t.name}</Text>
                    <ArrowRight size={16} aria-hidden="true" />
                  </Button>
                ))}
              </Flex>
            </Box>
          ))}
        </Flex>
      </ShellPanel>
    );
  }

  // ----- no ledgers -----
  const canCreate = adminOrgs.length > 0;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetOrg = orgUuid || adminOrgs[0]?.uuid;
    const trimmed = name.trim();
    if (!targetOrg) return;
    if (!trimmed) {
      toast.error('Enter a name for the ledger');
      return;
    }
    setSubmitting(true);
    try {
      const { uuid } = await createOrgBudget(targetOrg, trimmed);
      // Switching invalidates every query (incl. the membership summary), so the
      // gate re-renders with the new active ledger and unmounts this screen.
      await switchTenant(uuid);
    } catch (err) {
      logger.error({ err }, 'Failed to create first ledger');
      toast.error(errorMessage(err, 'Could not create the ledger'));
      setSubmitting(false);
    }
  };

  if (canCreate) {
    return (
      <ShellPanel>
        <Intro title="Create your first ledger">A ledger holds one shared set of accounts, transactions, and budgets.</Intro>
        <Flex asChild direction="column" gap="4" mt="4">
          <form onSubmit={handleCreate}>
            {adminOrgs.length > 1 && (
              <Box>
                <Text as="label" htmlFor="ledger-organization" size="2" weight="medium" mb="1" style={{ display: 'block' }}>
                  Organization
                </Text>
                <FormSelectRoot value={orgUuid || adminOrgs[0]?.uuid || ''} onValueChange={setOrgUuid} size="3">
                  <Select.Trigger id="ledger-organization" placeholder="Select an organization" style={{ width: '100%' }} />
                  <Select.Content>
                    {adminOrgs.map((o) => (
                      <Select.Item key={o.uuid} value={o.uuid}>{o.name}</Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              </Box>
            )}
            <Box>
              <Text as="label" size="2" weight="medium" mb="1" htmlFor="ledger-name" style={{ display: 'block' }}>
                Ledger name
              </Text>
              <TextField.Root
                id="ledger-name"
                size="3"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Household"
                maxLength={100}
              />
            </Box>
            <Flex justify="end">
              <Button type="submit" size="3" disabled={submitting} loading={submitting}>
                Create ledger
              </Button>
            </Flex>
          </form>
        </Flex>
      </ShellPanel>
    );
  }

  // Deployment admin with no organization yet → must create an org first.
  if (isDeploymentAdmin) {
    return (
      <ShellPanel>
        <Intro title="No ledgers yet">Create an organization, then add a ledger to it, from the Organizations console.</Intro>
        <Flex justify="end" mt="4">
          <Button asChild size="3">
            <Link to="/settings/organizations">
              Open Organizations console
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </Button>
        </Flex>
      </ShellPanel>
    );
  }

  // Non-admin with no ledger access → only an admin can fix this.
  return (
    <ShellPanel>
      <Intro title="No ledger yet">
        You&apos;re not a member of any ledger. Ask an administrator to add you to one — it&apos;ll appear here as soon
        as they do.
      </Intro>
      <Text as="p" size="2" color="gray" mt="4">
        Signed in but stuck? You can still update your profile from the menu.
      </Text>
    </ShellPanel>
  );
};

export default LedgerSelectionScreen;
