import React, { useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';
import { AlertTriangle, MoreHorizontal } from 'lucide-react';
import { Badge, Box, Button, Dialog, DropdownMenu, Flex, IconButton, Select, Table, Text, TextField } from '@radix-ui/themes';
import SettingsPageHeader from '../components/SettingsPageHeader';
import { useAuth } from '../contexts/AuthContext';
import ConfirmationDialog from '../components/ConfirmationDialog';
import ReauthDialog from '../components/ReauthDialog';
import CopyableCode from '../components/CopyableCode';
import DetailLayout from '../components/DetailLayout';
import EmptyState from '../components/EmptyState';
import FormActions from '../components/FormActions';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import KeyValueList from '../components/KeyValueList';
import LoadError from '../components/LoadError';
import Notice from '../components/Notice';
import PageLoader from '../components/PageLoader';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../components/TableCard';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import { useConfirmation } from '../hooks/useConfirmation';
import { isReauthCancelledError, useReauth } from '../hooks/useReauth';
import {
  API_BASE_URL,
  type McpToken,
  type McpMintResponse,
  type McpTokenLifetime,
  type McpTokenScope,
} from '../services/api';
import { useMcpTokensQuery, useMintMcpTokenMutation, useRevokeMcpTokenMutation } from '../hooks/queries';
import { logger } from '../utils/logger';
import { formatInstantDate } from '../utils/dateUtils';
import { PERSONAL_ACCESS_TOKEN_SCOPES, PERSONAL_ACCESS_TOKEN_SCOPE_LABELS as SCOPE_LABELS, vocabularyLabel, personalAccessTokenScope } from '@nuggets/shared';
import { oneOf } from '../utils/vocabularyOptions';
import PageContainer from '../components/PageContainer';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A token this close to its end is counted, and marked, as expiring. */
const EXPIRING_DAYS = 30;

const DAY_FORMAT = { year: 'numeric', month: 'short', day: 'numeric' } as const;

/** The local day of an instant ("Nov 14, 2026"). */
const formatDay = (value: string): string => formatInstantDate(value, undefined, DAY_FORMAT);

/** The local day and time of an instant, for a tooltip. */
function formatMoment(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

/** Local midnight of the day an instant falls on. */
function dayStart(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Calendar days from today until the day an instant falls on (negative once that day has passed);
 * null when it doesn't parse. By the day, as the row shows it, not by the hour: a 30-day token
 * made a minute after the page opened ends 30 days from today, not 31.
 */
function daysUntil(value: string, now: number): number | null {
  const at = new Date(value).getTime();
  return Number.isNaN(at) ? null : Math.round((dayStart(at) - dayStart(now)) / DAY_MS);
}

/** When a token was last used, to the day: "Today", "Yesterday", "5 days ago", then the date. */
function lastUsedWords(value: string | null, now: number): string {
  if (!value) return 'Never';
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return value;
  const days = Math.round((dayStart(now) - dayStart(at)) / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days} days ago`;
  return formatDay(value);
}

const LIFETIME_LABELS: Record<McpTokenLifetime, string> = {
  '30d': '30 days',
  '90d': '90 days',
  '365d': '1 year',
};

/** What a setup snippet shows where the token goes, until there is one to show. */
const TOKEN_PLACEHOLDER = '<token>';

/**
 * Claude Desktop's config for the server: it loads stdio servers only, so the HTTP endpoint is
 * wrapped with the `mcp-remote` bridge. The token goes in `env`, not in the arguments, so it
 * isn't logged with the command line.
 */
const desktopConfig = (mcpUrl: string, token: string): string =>
  JSON.stringify(
    {
      mcpServers: {
        nuggets: {
          command: 'npx',
          args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${AUTH_HEADER}'],
          env: { AUTH_HEADER: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );

/** Claude Code's command to add the server: it speaks HTTP MCP itself. `broken` puts the header on a line of its own. */
const codeCommand = (mcpUrl: string, token: string, broken = false): string =>
  `claude mcp add --transport http nuggets ${mcpUrl}${broken ? ' \\\n  ' : ' '}--header "Authorization: Bearer ${token}"`;

const DEFAULT_SCOPE: McpTokenScope = 'read';
const DEFAULT_LIFETIME: McpTokenLifetime = '365d';

const McpAccessPage: React.FC = () => {
  const tokensQuery = useMcpTokensQuery({ meta: { suppressErrorToast: true } });
  // `null` preserves the page's "still loading" state (no successful load yet).
  const tokens: McpToken[] | null = tokensQuery.data ?? null;
  const mintTokenMutation = useMintMcpTokenMutation();
  const revokeTokenMutation = useRevokeMcpTokenMutation();
  const minting = mintTokenMutation.isPending;

  const { tenants, activeTenant } = useAuth();
  const [createOpen, setCreateOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('my-ai-agent');
  const [newTenantUuid, setNewTenantUuid] = useState<string>('');
  const [newScope, setNewScope] = useState<McpTokenScope>(DEFAULT_SCOPE);
  const [newLifetime, setNewLifetime] = useState<McpTokenLifetime>(DEFAULT_LIFETIME);
  const [mintResult, setMintResult] = useState<McpMintResponse | null>(null);
  // When the page opened: what "3 days ago" and "expiring" are counted from.
  const [now] = useState(() => Date.now());
  const { confirmAsync, dialogProps } = useConfirmation();
  // Creating a token needs a fresh password/passkey confirmation; this prompts and retries.
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();

  const handleMint = async () => {
    try {
      if (!newTenantUuid) {
        toast.error('Choose a ledger for the token');
        return;
      }
      const label = newLabel.trim() || 'mcp';
      const request = { label, tenantUuid: newTenantUuid, scope: newScope, expiresIn: newLifetime };
      const result = await withReauth(() => mintTokenMutation.mutateAsync(request));
      setMintResult(result);
      setCreateOpen(false);
      setNewLabel('my-ai-agent');
      setNewScope(DEFAULT_SCOPE);
      setNewLifetime(DEFAULT_LIFETIME);
      toast.success('Token created — copy it now, it won’t be shown again.');
    } catch (err) {
      if (isReauthCancelledError(err)) return; // the user closed the confirmation prompt
      logger.error({ err }, 'Failed to mint MCP token');
      toast.error(err instanceof Error ? err.message : 'Failed to create token');
    }
  };

  const handleRevoke = async (token: McpToken) => {
    const confirmed = await confirmAsync({
      title: `Revoke token "${token.label}"?`,
      message:
        'Any client using this token will stop working immediately. This cannot be undone, but you can always create a new token.',
      variant: 'warning',
      confirmText: 'Revoke token',
      cancelText: 'Cancel',
      icon: <AlertTriangle size={24} />,
    });
    if (!confirmed) return;

    try {
      await revokeTokenMutation.mutateAsync(token.uuid);
      toast.success(`Revoked "${token.label}"`);
    } catch (err) {
      logger.error({ err, uuid: token.uuid }, 'Failed to revoke MCP token');
      toast.error(err instanceof Error ? err.message : 'Failed to revoke token');
    }
  };

  // Build an absolute URL for the MCP endpoint (works whether API_BASE_URL
  // is relative like "/api" or absolute like "https://api.example.com").
  const mcpUrl = useMemo(() => {
    const base = API_BASE_URL.startsWith('http')
      ? API_BASE_URL
      : `${window.location.origin}${API_BASE_URL.startsWith('/') ? API_BASE_URL : `/${API_BASE_URL}`}`;
    return `${base.replace(/\/$/, '')}/mcp`;
  }, []);

  // Claude Desktop’s claude_desktop_config.json currently only accepts stdio
  // servers, so we wrap our HTTP endpoint with the `mcp-remote` bridge.
  // The Bearer token lives in `env` (not in args) so it isn’t logged with
  // the command line.
  const claudeDesktopJson = desktopConfig(mcpUrl, mintResult?.token ?? TOKEN_PLACEHOLDER);

  // Claude Code (the CLI) accepts native HTTP transport, so we surface a
  // ready-to-run `claude mcp add` command alongside the Desktop config.
  const claudeCodeCommand = codeCommand(mcpUrl, mintResult?.token ?? TOKEN_PLACEHOLDER);

  const openCreate = () => {
    setNewTenantUuid(activeTenant?.uuid ?? tenants[0]?.uuid ?? '');
    setCreateOpen(true);
  };

  if (tokensQuery.error && tokens === null) {
    return (
      <LoadError
        title="Your tokens didn't load"
        message="The server couldn't be reached, or it failed. Your tokens are unchanged and still work."
        error={tokensQuery.error}
        onRetry={() => void tokensQuery.refetch()}
        retrying={tokensQuery.isRefetching}
      />
    );
  }

  const list = tokens ?? [];
  const writers = list.filter((t) => t.scope === personalAccessTokenScope.enum.read_write).length;
  const expiring = (t: McpToken): boolean => {
    const days = daysUntil(t.expiresAt, now);
    return days !== null && days <= EXPIRING_DAYS;
  };

  const empty =
    tokens === null ? (
      <PageLoader label="Loading tokens…" minHeight="8rem" />
    ) : tokens.length === 0 ? (
      <EmptyState
        bare
        title="No active tokens"
        description="Create a token for your AI agent or another MCP client."
        action={
          <Button variant="soft" color="gray" onClick={openCreate}>
            Create token
          </Button>
        }
      />
    ) : undefined;

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow="Settings · You"
        title="MCP access"
        subtitle="Tokens that let AI clients use Nuggets for you."
        primaryAction={{ label: 'Create token', onClick: openCreate }}
      />

      <DetailLayout
        side={
          <>
            <Notice tone="warn" title="Treat tokens like passwords">
              A token can do anything its access allows in that ledger. Prefer read-only, and the shortest expiry
              that works.
            </Notice>
            <KeyValueList
              title="Your tokens"
              items={[
                { label: 'Active', value: tokens === null ? '—' : list.length },
                { label: 'Read & write', value: tokens === null ? '—' : writers },
                { label: `Expiring in ${EXPIRING_DAYS} days`, value: tokens === null ? '—' : list.filter(expiring).length },
              ]}
            />
            <Notice tone="neutral" title="What a token can do">
              It works with one ledger, as you: reading it, or reading and changing it. It can’t sign in to the
              website, change your account or create more tokens. The full token is shown once, when you create
              it; revoke one here and its client stops working immediately.
            </Notice>
          </>
        }
      >
        {/* The columns fold into the label cell by the room the table has, not the window's: beside the settings menu it is narrower at 1440px than at 1200px. */}
        <Box className="@container">
          <TableCard label="Tokens" minWidth="0" empty={empty}>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell className="@sm:w-[40%] @3xl:w-[30%]">Label</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="@max-3xl:hidden">Ledger</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="@max-xl:hidden">Access</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="@max-sm:hidden whitespace-nowrap">Last used</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Expires</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {list.map((t) => {
                const scopeLabel = vocabularyLabel(SCOPE_LABELS, t.scope);
                const soon = expiring(t);
                const lastUsed = lastUsedWords(t.lastUsedAt, now);
                return (
                  <TableRow key={t.uuid} align="center">
                    <Table.RowHeaderCell>
                      <Flex direction="column" minWidth="0">
                        <Text size="2" weight="medium" className="[overflow-wrap:anywhere]">
                          {t.label}
                        </Text>
                        <Text color="gray" weight="regular" className={cx(SMALL_TEXT, '@3xl:hidden')}>
                          {t.tenantName}
                        </Text>
                        <Text color="gray" weight="regular" className={cx(SMALL_TEXT, '@xl:hidden')}>
                          {scopeLabel}
                        </Text>
                        <Text color="gray" weight="regular" className={cx(SMALL_TEXT, '@sm:hidden')}>
                          {t.lastUsedAt ? `Last used ${lastUsed.toLowerCase()}` : 'Never used'}
                        </Text>
                        <Text color="gray" weight="regular" className={SMALL_TEXT} title={formatMoment(t.createdAt)}>
                          Created {formatDay(t.createdAt)}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className="@max-3xl:hidden">{t.tenantName}</Table.Cell>
                    <Table.Cell className="@max-xl:hidden">
                      <Badge color="gray">{scopeLabel}</Badge>
                    </Table.Cell>
                    <Table.Cell className="@max-sm:hidden whitespace-nowrap" {...(t.lastUsedAt ? { title: formatMoment(t.lastUsedAt) } : {})}>
                      <Text {...(t.lastUsedAt ? {} : { color: 'gray' as const })}>{lastUsed}</Text>
                    </Table.Cell>
                    <Table.Cell className="whitespace-nowrap" title={formatMoment(t.expiresAt)}>
                      <Text {...(soon ? { color: 'amber' as const, weight: 'medium' as const } : {})}>{formatDay(t.expiresAt)}</Text>
                    </Table.Cell>
                    <ActionsCell>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`Actions for ${t.label}`}>
                            <MoreHorizontal size={16} />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item color="red" onSelect={() => void handleRevoke(t)}>
                            Revoke
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    </ActionsCell>
                  </TableRow>
                );
              })}
            </Table.Body>
          </TableCard>
        </Box>

        <CopyableCode
          title="Claude Code"
          description={`Run once on the machine that should connect, with a token in place of ${TOKEN_PLACEHOLDER}. Claude Code speaks HTTP MCP itself, so it needs no bridge.`}
          code={codeCommand(mcpUrl, TOKEN_PLACEHOLDER, true)}
        />
        <CopyableCode
          title="Claude Desktop"
          description={
            <>
              Paste inside <code>mcpServers</code> in your <code>claude_desktop_config.json</code>, with a token in
              place of {TOKEN_PLACEHOLDER}. It uses the <code>mcp-remote</code> bridge, which <code>npx</code>{' '}
              downloads on first run, so Node.js must be installed on that machine.
            </>
          }
          code={desktopConfig(mcpUrl, TOKEN_PLACEHOLDER)}
        />
      </DetailLayout>

      {/* Create dialog */}
      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Content maxWidth="480px">
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleMint();
            }}
          >
            <Flex direction="column" gap="4">
              <Flex direction="column" gap="1">
                <Dialog.Title mb="0">New MCP token</Dialog.Title>
                <Dialog.Description size="2" color="gray">
                  Give the token a recognisable label so you know what to revoke later.
                </Dialog.Description>
              </Flex>

              <FormSection columns={1}>
                <FormField label="Label" htmlFor="mcp-token-label">
                  <TextField.Root
                    id="mcp-token-label"
                    size="3"
                    placeholder="e.g. desktop-agent, home-laptop"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    maxLength={100}
                  />
                </FormField>

                <FormField label="Ledger" htmlFor="mcp-token-ledger" hint="The token works only in this ledger.">
                  <Select.Root size="3" value={newTenantUuid} onValueChange={setNewTenantUuid}>
                    <Select.Trigger id="mcp-token-ledger" placeholder="Choose a ledger" aria-describedby={fieldHintId('mcp-token-ledger')} />
                    <Select.Content>
                      {tenants.map((t) => (
                        <Select.Item key={t.uuid} value={t.uuid}>
                          {t.name} · {t.organizationName}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>

                <FormField
                  label="Access"
                  htmlFor="mcp-token-scope"
                  hint={
                    newScope === personalAccessTokenScope.enum.read
                      ? 'The client can look at this ledger but not change anything; its write tools are refused.'
                      : 'The client can also add and change transactions, budget items, merchants, tags and more.'
                  }
                >
                  <Select.Root size="3" value={newScope} onValueChange={(v) => setNewScope(oneOf(PERSONAL_ACCESS_TOKEN_SCOPES, v) ?? DEFAULT_SCOPE)}>
                    <Select.Trigger id="mcp-token-scope" aria-describedby={fieldHintId('mcp-token-scope')} />
                    <Select.Content>
                      {PERSONAL_ACCESS_TOKEN_SCOPES.map((scope) => (
                        <Select.Item key={scope} value={scope}>
                          {SCOPE_LABELS[scope]}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>

                <FormField label="Expires after" htmlFor="mcp-token-lifetime">
                  <Select.Root size="3" value={newLifetime} onValueChange={(v) => setNewLifetime(v as McpTokenLifetime)}>
                    <Select.Trigger id="mcp-token-lifetime" />
                    <Select.Content>
                      {(Object.keys(LIFETIME_LABELS) as McpTokenLifetime[]).map((lifetime) => (
                        <Select.Item key={lifetime} value={lifetime}>
                          {LIFETIME_LABELS[lifetime]}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>
              </FormSection>

              <FormActions>
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray" disabled={minting}>
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button size="3" type="submit" loading={minting}>
                  Create token
                </Button>
              </FormActions>
            </Flex>
          </form>
        </Dialog.Content>
      </Dialog.Root>

      {/* Post-mint “one-shot” display */}
      <Dialog.Root open={mintResult !== null} onOpenChange={(open) => !open && setMintResult(null)}>
        <Dialog.Content maxWidth="640px">
          <Flex direction="column" gap="4">
            <Flex direction="column" gap="1">
              <Dialog.Title mb="0">Your new token</Dialog.Title>
              <Dialog.Description size="2" color="gray">
                Copy the token now — for security it will not be shown again. You can always revoke
                it and create a new one.
              </Dialog.Description>
            </Flex>

            {mintResult && (
              <>
                <CopyableCode plain wrap title="Token" code={mintResult.token} onCopy={() => toast.success('Token copied to clipboard')} />

                <Text as="p" size="2" color="gray">
                  Any MCP client can connect with the server URL and this token. Setup for two
                  clients follows as examples.
                </Text>

                <CopyableCode
                  plain
                  title="Claude Desktop config snippet"
                  description={
                    <>
                      Paste inside <code>mcpServers</code> in your <code>claude_desktop_config.json</code>. Uses the{' '}
                      <code>mcp-remote</code> bridge because Claude Desktop only loads stdio servers; <code>npx</code>{' '}
                      downloads it on first run, so Node.js must be installed on your machine.
                    </>
                  }
                  code={claudeDesktopJson}
                  onCopy={() => toast.success('Config copied to clipboard')}
                />

                <CopyableCode
                  plain
                  wrap
                  title="Claude Code (CLI) command"
                  description="Run once in a terminal. Claude Code speaks HTTP MCP natively, so no bridge is needed."
                  code={claudeCodeCommand}
                  onCopy={() => toast.success('Command copied to clipboard')}
                />
              </>
            )}

            <FormActions>
              <Dialog.Close>
                <Button size="3">Done</Button>
              </Dialog.Close>
            </FormActions>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>

      <ConfirmationDialog {...dialogProps} />
      <ReauthDialog {...reauthDialogProps} />
    </PageContainer>
  );
};

export default McpAccessPage;
