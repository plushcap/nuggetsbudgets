import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';
import { AlertTriangle, MoreHorizontal, PauseCircle } from 'lucide-react';
import { Box, Button, Dialog, DropdownMenu, Flex, IconButton, RadioGroup, SegmentedControl, Select, Table, Text, TextField } from '@radix-ui/themes';
import SettingsPageHeader from '../components/SettingsPageHeader';
import { useAuth } from '../contexts/AuthContext';
import AgentsCard from '../components/chat/AgentsCard';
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
import SectionCard from '../components/SectionCard';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../components/TableCard';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import { useConfirmation } from '../hooks/useConfirmation';
import { isReauthCancelledError, useReauth } from '../hooks/useReauth';
import {
  API_BASE_URL,
  type McpRaiseLength,
  type McpToken,
  type McpMintResponse,
  type McpTokenLevel,
  type McpTokenLifetime,
  type McpTool,
} from '../services/api';
import {
  useMcpTokensQuery,
  useMcpToolLevelsQuery,
  useMintMcpTokenMutation,
  useMoveMcpToolMutation,
  type McpToolMove,
  usePauseAllMcpTokensMutation,
  useRevokeMcpTokenMutation,
  useSetMcpTokenLevelMutation,
} from '../hooks/queries';
import { logger } from '../utils/logger';
import { MEDIUM_DATE, formatInstantDate, shortInstant } from '../utils/dateUtils';
import {
  AGENT_NAME_MAX,
  MCP_ACCESS_LEVELS,
  MCP_DEFAULT_ACCESS_LEVEL,
  MCP_TOOL_LEVELS,
  isMcpAccessLevel,
  isMcpToolLevel,
  joinNames,
  mcpAccessLevelName,
  plural,
  type McpToolLevel,
} from '@nuggets/shared';
import PageContainer from '../components/PageContainer';
import { apiErrorMessage } from '../utils/errors';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A token this close to its end is counted, and marked, as expiring. */
const EXPIRING_DAYS = 30;

/** The local day of an instant ("Nov 14, 2026"). */
const formatDay = (value: string): string => formatInstantDate(value, undefined, MEDIUM_DATE);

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

const DEFAULT_LIFETIME: McpTokenLifetime = '365d';

/**
 * What each level is for, in a line. Which tools each level holds is the server's to say (each
 * tool's own level), and the page lists them under "What each level allows".
 */
const LEVEL_SUMMARIES: Record<McpTokenLevel, string> = {
  0: 'Off: the client stays connected, but every tool is refused, reading included.',
  1: 'Looks only: it reads this ledger and changes nothing.',
  2: 'Also the day-to-day: files, categorizes and tags transactions, and adds merchants, tags and paychecks.',
  3: 'Also the setup: rules, budget items, categories, accounts and settings.',
  4: 'Also deletes and merges, which can’t be undone.',
};

/** How long a raise lasts, as the raise dialog offers it: a while, or until the level is changed again. */
type RaiseChoice = McpRaiseLength | 'kept';
const RAISE_CHOICES: ReadonlyArray<{ value: RaiseChoice; label: string }> = [
  { value: '15m', label: '15 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '1d', label: '1 day' },
  { value: 'kept', label: 'Until I change it' },
];
const DEFAULT_RAISE: RaiseChoice = '1h';

/** How long after a raise's end the list is loaded again, so the server's clock has passed it too. */
const RAISE_END_SLACK_MS = 1000;

/** A token's raise, in words: "Until Today 3:45 PM, then level 1"; null without one. */
const raiseWords = (t: Pick<McpToken, 'raisedUntil' | 'fallbackLevel'>): string | null =>
  t.raisedUntil && t.fallbackLevel !== null ? `Until ${shortInstant(t.raisedUntil)}, then ${mcpAccessLevelName(t.fallbackLevel).toLowerCase()}` : null;

/** A tool's title, and where a deployment admin moved it, the level it came from. */
const toolLabel = (tool: McpTool): string => (tool.level === tool.defaultLevel ? tool.title : `${tool.title} (moved from ${tool.defaultLevel})`);

/** A level's switch label: "Off", else its number. */
const levelSwitchLabel = (level: McpTokenLevel): string => (level === 0 ? 'Off' : String(level));

/** The level a switch's value names, if it names one. */
const levelOf = (value: string): McpTokenLevel | null => {
  const level = Number(value);
  return isMcpAccessLevel(level) ? level : null;
};

/** A token's level switch: Off, 1, 2, 3, 4. */
const LevelSwitch: React.FC<{
  value: McpTokenLevel;
  onChange: (level: McpTokenLevel) => void;
  size: '1' | '3';
  id?: string;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
}> = ({ value, onChange, size, id, label, labelledBy, describedBy }) => (
  <SegmentedControl.Root
    size={size}
    value={String(value)}
    onValueChange={(next) => {
      const level = levelOf(next);
      if (level !== null) onChange(level);
    }}
    {...(id ? { id } : {})}
    {...(label ? { 'aria-label': label } : {})}
    {...(labelledBy ? { 'aria-labelledby': labelledBy } : {})}
    {...(describedBy ? { 'aria-describedby': describedBy } : {})}
  >
    {MCP_ACCESS_LEVELS.map((level) => (
      <SegmentedControl.Item key={level} value={String(level)}>
        {levelSwitchLabel(level)}
      </SegmentedControl.Item>
    ))}
  </SegmentedControl.Root>
);

/** The tools of one level, by area, in the order the server lists them. */
function toolsByArea(tools: readonly McpTool[], level: McpTokenLevel): Array<{ area: string; tools: McpTool[] }> {
  const areas = new Map<string, McpTool[]>();
  for (const tool of tools) {
    if (tool.level !== level) continue;
    areas.set(tool.area, [...(areas.get(tool.area) ?? []), tool]);
  }
  return [...areas].map(([area, inArea]) => ({ area, tools: inArea }));
}

const McpAccessPage: React.FC = () => {
  const tokensQuery = useMcpTokensQuery({ meta: { suppressErrorToast: true } });
  // `null` preserves the page's "still loading" state (no successful load yet).
  const tokens: McpToken[] | null = tokensQuery.data ?? null;
  // When the first raise on the list ends, load the list again, so its token shows the level it went back to.
  const firstRaiseEnd = useMemo(() => {
    const ends = (tokensQuery.data ?? []).flatMap((t) => (t.raisedUntil ? [new Date(t.raisedUntil).getTime()] : []));
    return ends.length > 0 ? Math.min(...ends) : null;
  }, [tokensQuery.data]);
  const { refetch: refetchTokens } = tokensQuery;
  useEffect(() => {
    if (firstRaiseEnd === null || Number.isNaN(firstRaiseEnd)) return undefined;
    const timer = setTimeout(() => void refetchTokens(), Math.max(0, firstRaiseEnd - Date.now()) + RAISE_END_SLACK_MS);
    return () => clearTimeout(timer);
  }, [firstRaiseEnd, refetchTokens]);
  const mintTokenMutation = useMintMcpTokenMutation();
  const revokeTokenMutation = useRevokeMcpTokenMutation();
  const setLevelMutation = useSetMcpTokenLevelMutation();
  const pauseAllMutation = usePauseAllMcpTokensMutation();
  const moveToolMutation = useMoveMcpToolMutation();
  const toolLevelsQuery = useMcpToolLevelsQuery({ meta: { suppressErrorToast: true } });
  const minting = mintTokenMutation.isPending;

  const { tenants, activeTenant, isDeploymentAdmin } = useAuth();
  // A raise asked for: the token and the level, until the dialog says for how long.
  const [raising, setRaising] = useState<{ token: McpToken; level: McpTokenLevel } | null>(null);
  const [raiseFor, setRaiseFor] = useState<RaiseChoice>(DEFAULT_RAISE);
  // The tool a deployment admin is moving, and the level chosen for it.
  const [moving, setMoving] = useState<McpTool | null>(null);
  const [moveLevel, setMoveLevel] = useState<McpToolLevel>(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newTenantUuid, setNewTenantUuid] = useState<string>('');
  const [newLevel, setNewLevel] = useState<McpTokenLevel>(MCP_DEFAULT_ACCESS_LEVEL);
  // The level whose tools "What each level allows" lists.
  const [shownLevel, setShownLevel] = useState<McpTokenLevel>(1);
  const [newLifetime, setNewLifetime] = useState<McpTokenLifetime>(DEFAULT_LIFETIME);
  const [mintResult, setMintResult] = useState<McpMintResponse | null>(null);
  // When the page opened: what "3 days ago" and "expiring" are counted from.
  const [now] = useState(() => Date.now());
  const { confirmAsync, dialogProps } = useConfirmation();
  // Creating a token, or raising one's level, needs a fresh password/passkey confirmation; this prompts and retries.
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();

  const handleMint = async () => {
    try {
      if (!newTenantUuid) {
        toast.error('Choose a ledger for the token');
        return;
      }
      const label = newLabel.trim();
      if (!label) {
        toast.error('Give the agent a name');
        return;
      }
      const request = { label, tenantUuid: newTenantUuid, level: newLevel, expiresIn: newLifetime };
      const result = await withReauth(() => mintTokenMutation.mutateAsync(request));
      setMintResult(result);
      setCreateOpen(false);
      setNewLabel('');
      setNewLevel(MCP_DEFAULT_ACCESS_LEVEL);
      setNewLifetime(DEFAULT_LIFETIME);
      toast.success('Token created — copy it now, it won’t be shown again.');
    } catch (err) {
      if (isReauthCancelledError(err)) return; // the user closed the confirmation prompt
      logger.error({ err }, 'Failed to mint MCP token');
      toast.error(apiErrorMessage(err, 'Failed to create token'));
    }
  };

  // A level above the token's lasting one (its level, or while raised, the one it goes back to)
  // asks how long for, then for the password or a passkey (the server answers REAUTH_REQUIRED,
  // and withReauth prompts and sends it again). Any other level applies at once, and ends a raise.
  const handleLevel = (token: McpToken, level: McpTokenLevel) => {
    const lasting = token.fallbackLevel ?? token.level;
    if (level > lasting) {
      setRaiseFor(DEFAULT_RAISE);
      setRaising({ token, level });
      return;
    }
    if (level === token.level && token.raisedUntil === null) return;
    void applyLevel(token, level);
  };

  const applyLevel = async (token: McpToken, level: McpTokenLevel, length?: McpRaiseLength) => {
    try {
      const changed = await withReauth(() =>
        setLevelMutation.mutateAsync({ uuid: token.uuid, level, ...(length === undefined ? {} : { raiseFor: length }) })
      );
      const raise = raiseWords(changed);
      toast.success(
        level === 0 ? `Turned "${token.label}" off` : raise ? `"${token.label}" is at level ${level}: ${raise.charAt(0).toLowerCase()}${raise.slice(1)}` : `"${token.label}" is now at level ${level}`
      );
      return true;
    } catch (err) {
      if (isReauthCancelledError(err)) return false; // the user closed the confirmation prompt
      logger.error({ err, uuid: token.uuid }, 'Failed to change an MCP token’s level');
      toast.error(apiErrorMessage(err, 'Failed to change the token’s level'));
      return false;
    }
  };

  const handleRaise = async () => {
    if (!raising) return;
    if (await applyLevel(raising.token, raising.level, raiseFor === 'kept' ? undefined : raiseFor)) setRaising(null);
  };

  // Every token Off at once, for when something looks wrong: turning one back on asks again.
  const handlePauseAll = async () => {
    const on = (tokens ?? []).filter((t) => t.level > 0).length;
    if (on === 0) {
      toast.success('Every token is already off');
      return;
    }
    const confirmed = await confirmAsync({
      title: 'Turn every token off?',
      message: `${on === 1 ? 'The token that is on refuses' : `The ${on} tokens that are on refuse`} every tool from the next call, raises included. Their clients stay connected; turn a token back on here when you want it, which asks for your password or a passkey.`,
      variant: 'warning',
      confirmText: 'Turn all off',
      cancelText: 'Cancel',
      icon: <PauseCircle size={24} />,
    });
    if (!confirmed) return;
    try {
      const { paused } = await pauseAllMutation.mutateAsync();
      toast.success(`Turned ${plural(paused, 'token', 'tokens')} off`);
    } catch (err) {
      logger.error({ err }, 'Failed to pause every MCP token');
      toast.error(apiErrorMessage(err, 'Failed to turn the tokens off'));
    }
  };

  const openMove = (tool: McpTool) => {
    setMoveLevel(tool.level);
    setMoving(tool);
  };

  // A deployment admin's move: to a lower level asks for the password or a passkey first. `done` is the toast after it.
  const handleMove = async (move: McpToolMove, done: string) => {
    try {
      await withReauth(() => moveToolMutation.mutateAsync(move));
      toast.success(done);
      setMoving(null);
    } catch (err) {
      if (isReauthCancelledError(err)) return;
      logger.error({ err, tool: move === 'all' ? 'all' : move.name }, 'Failed to move an MCP tool');
      toast.error(apiErrorMessage(err, 'Failed to move the tool'));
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
      toast.error(apiErrorMessage(err, 'Failed to revoke token'));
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
  const changers = list.filter((t) => t.level >= 2).length;
  // While a change is on its way, its token shows the level it is going to.
  const levelShown = (t: McpToken): McpTokenLevel =>
    setLevelMutation.isPending && setLevelMutation.variables.uuid === t.uuid ? setLevelMutation.variables.level : t.level;
  const toolLevels = toolLevelsQuery.data ?? null;
  const shownAreas = toolLevels ? toolsByArea(toolLevels, shownLevel) : [];
  const shownCount = shownAreas.reduce((sum, { tools: inArea }) => sum + inArea.length, 0);
  const movedCount = toolLevels ? toolLevels.filter((tool) => tool.level !== tool.defaultLevel).length : 0;
  const titleOf = (name: string): string => toolLevels?.find((tool) => tool.name === name)?.title ?? name;
  // The tools below the level chosen in the move dialog that still read what the moving tool reads.
  const movingReadBelow = moving ? moving.alsoReadBy.filter((other) => other.level < moveLevel) : [];
  /** ", with 2 tools it moves with" after a tool's name in a toast; empty when it moves alone. */
  const withOthers = (tool: McpTool) => (tool.movesWith.length > 0 ? `, with ${plural(tool.movesWith.length, 'tool', 'tools')} it moves with` : '');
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
        {...(list.length > 0
          ? { secondaryAction: { label: 'Turn all off', onClick: () => void handlePauseAll(), icon: <PauseCircle size={16} /> } }
          : {})}
      />

      <DetailLayout
        side={
          <>
            <Notice tone="warn" title="Treat tokens like passwords">
              A token can do anything its level allows in that ledger. Give it the lowest level that works, and the
              shortest expiry.
            </Notice>
            <KeyValueList
              title="Your tokens"
              items={[
                { label: 'Active', value: tokens === null ? '—' : list.length },
                { label: 'Can change data', value: tokens === null ? '—' : changers },
                { label: `Expiring in ${EXPIRING_DAYS} days`, value: tokens === null ? '—' : list.filter(expiring).length },
              ]}
            />
            <Notice tone="neutral" title="What a token can do">
              It works with one ledger, as you, up to its access level: level 1 only looks, and each level above it
              allows more. Change a token’s level here at any time, and its next call follows it; raising one, for
              good or for a while, asks for your password or a passkey. Turn all off stops every token at once. It
              can’t sign in to the website, change your account, change a level or create more tokens. The full
              token is shown once, when you create it; revoke one here and its client stops working immediately.
            </Notice>
          </>
        }
      >
        {/* The columns fold into the label cell by the room the table has, not the window's: beside the settings menu it is narrower at 1440px than at 1200px. */}
        <Box className="@container">
          <TableCard label="Tokens" minWidth="0" empty={empty}>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell className="@sm:w-[40%] @3xl:w-[30%]">Agent</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="@max-3xl:hidden">Ledger</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="@max-xl:hidden whitespace-nowrap">Access level</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className="@max-sm:hidden whitespace-nowrap">Last used</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Expires</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {list.map((t) => {
                const level = levelShown(t);
                const soon = expiring(t);
                const lastUsed = lastUsedWords(t.lastUsedAt, now);
                const raise = raiseWords(t);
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
                          {mcpAccessLevelName(level)}
                          {raise ? ` · ${raise}` : ''}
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
                      <Flex direction="column" gap="1" align="start">
                        <LevelSwitch size="1" value={level} label={`Access level of ${t.label}`} onChange={(next) => handleLevel(t, next)} />
                        {raise && (
                          <Text color="gray" className={SMALL_TEXT} title={t.raisedUntil ? formatMoment(t.raisedUntil) : undefined}>
                            {raise}
                          </Text>
                        )}
                      </Flex>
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
                          <DropdownMenu.Label>Access level</DropdownMenu.Label>
                          <DropdownMenu.RadioGroup
                            aria-label={`Access level of ${t.label}`}
                            value={String(level)}
                            onValueChange={(next) => {
                              const chosen = levelOf(next);
                              if (chosen !== null) handleLevel(t, chosen);
                            }}
                          >
                            {MCP_ACCESS_LEVELS.map((each) => (
                              <DropdownMenu.RadioItem key={each} value={String(each)}>
                                {mcpAccessLevelName(each)}
                              </DropdownMenu.RadioItem>
                            ))}
                          </DropdownMenu.RadioGroup>
                          <DropdownMenu.Separator />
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

        <AgentsCard enabled={activeTenant !== null} />

        <SectionCard
          title="What each level allows"
          description={`Each tool needs a level, and a token can use every tool at its level or below. A client lists every tool, and one above the token’s level is refused when it’s called.${
            isDeploymentAdmin ? ' As a deployment admin, choose a tool to move it to another level, for every token in Nuggets.' : ''
          }`}
          aside={
            <SegmentedControl.Root size="1" value={String(shownLevel)} onValueChange={(v) => setShownLevel(levelOf(v) ?? 1)} aria-label="Level to list">
              {MCP_TOOL_LEVELS.map((each) => (
                <SegmentedControl.Item key={each} value={String(each)}>
                  {`Level ${each}`}
                </SegmentedControl.Item>
              ))}
            </SegmentedControl.Root>
          }
          padded
        >
          {toolLevels === null ? (
            toolLevelsQuery.error ? (
              <Text size="2" color="gray">
                The list of tools didn’t load.{' '}
                <Button variant="ghost" size="1" onClick={() => void toolLevelsQuery.refetch()}>
                  Try again
                </Button>
              </Text>
            ) : (
              <PageLoader label="Loading the tools…" minHeight="6rem" />
            )
          ) : (
            <Flex direction="column" gap="3">
              <Text size="2" color="gray">
                {LEVEL_SUMMARIES[shownLevel]} Level {shownLevel} adds {plural(shownCount, 'tool', 'tools')}
                {shownLevel > 1 ? ` to those of level ${shownLevel - 1} and below` : ''}.
              </Text>
              {movedCount > 0 && (
                <Flex gap="3" align="center" wrap="wrap">
                  <Text size="2" color="gray">
                    {isDeploymentAdmin ? 'You or another deployment admin moved' : 'A deployment admin moved'} {plural(movedCount, 'tool', 'tools')}{' '}
                    from {movedCount === 1 ? 'its own level' : 'their own levels'}.
                  </Text>
                  {isDeploymentAdmin && (
                    <Button variant="soft" color="gray" size="1" onClick={() => void handleMove('all', 'Every tool is back at its own level')} loading={moveToolMutation.isPending}>
                      Put every tool back
                    </Button>
                  )}
                </Flex>
              )}
              {shownAreas.map(({ area, tools: inArea }) => (
                <Flex key={area} direction="column" gap="1">
                  <Text size="2" weight="medium">
                    {area}
                  </Text>
                  {isDeploymentAdmin ? (
                    <Flex gap="3" wrap="wrap">
                      {inArea.map((tool) => (
                        <Button key={tool.name} variant="ghost" size="1" color="gray" onClick={() => openMove(tool)} aria-label={`Move ${tool.title}`}>
                          {toolLabel(tool)}
                        </Button>
                      ))}
                    </Flex>
                  ) : (
                    <Text size="2" color="gray">
                      {inArea.map(toolLabel).join(' · ')}
                    </Text>
                  )}
                </Flex>
              ))}
            </Flex>
          )}
        </SectionCard>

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
                  The token is a named agent’s: everything it writes in Agent Chat is under that name, on your behalf.
                </Dialog.Description>
              </Flex>

              <FormSection columns={1}>
                <FormField label="Agent name" htmlFor="mcp-token-label" hint="Another token for the same agent takes the same name.">
                  <TextField.Root
                    id="mcp-token-label"
                    size="3"
                    placeholder="e.g. Receipts, Budget helper"
                    aria-describedby={fieldHintId('mcp-token-label')}
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    maxLength={AGENT_NAME_MAX}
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
                  label="Access level"
                  htmlFor="mcp-token-level"
                  labelId="mcp-token-level-label"
                  hint={`${LEVEL_SUMMARIES[newLevel]} You can change it at any time.`}
                >
                  <Flex>
                    <LevelSwitch
                      size="3"
                      id="mcp-token-level"
                      value={newLevel}
                      labelledBy="mcp-token-level-label"
                      describedBy={fieldHintId('mcp-token-level')}
                      onChange={setNewLevel}
                    />
                  </Flex>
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

      {/* How long a raise lasts */}
      <Dialog.Root open={raising !== null} onOpenChange={(open) => !open && setRaising(null)}>
        <Dialog.Content maxWidth="440px">
          {raising && (
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleRaise();
              }}
            >
              <Flex direction="column" gap="4">
                <Flex direction="column" gap="1">
                  <Dialog.Title mb="0">{`Raise "${raising.token.label}" to level ${raising.level}`}</Dialog.Title>
                  <Dialog.Description size="2" color="gray">
                    {LEVEL_SUMMARIES[raising.level]} For how long? After a while it goes back to{' '}
                    {mcpAccessLevelName(raising.token.fallbackLevel ?? raising.token.level).toLowerCase()} by itself.
                  </Dialog.Description>
                </Flex>
                <RadioGroup.Root value={raiseFor} onValueChange={(value) => setRaiseFor(value as RaiseChoice)} aria-label="How long">
                  {RAISE_CHOICES.map(({ value, label }) => (
                    <RadioGroup.Item key={value} value={value}>
                      {label}
                    </RadioGroup.Item>
                  ))}
                </RadioGroup.Root>
                <Text size="2" color="gray">
                  It asks for your password or a passkey first.
                </Text>
                <FormActions>
                  <Dialog.Close>
                    <Button size="3" type="button" variant="soft" color="gray" disabled={setLevelMutation.isPending}>
                      Cancel
                    </Button>
                  </Dialog.Close>
                  <Button size="3" type="submit" loading={setLevelMutation.isPending}>
                    Raise
                  </Button>
                </FormActions>
              </Flex>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Root>

      {/* A deployment admin moves a tool */}
      <Dialog.Root open={moving !== null} onOpenChange={(open) => !open && setMoving(null)}>
        <Dialog.Content maxWidth="480px">
          {moving && (
            <Flex direction="column" gap="4">
              <Flex direction="column" gap="1">
                <Dialog.Title mb="0">{`Move "${moving.title}"`}</Dialog.Title>
                <Dialog.Description size="2" color="gray">
                  {moving.area}. Its own level is {moving.defaultLevel}
                  {moving.level === moving.defaultLevel ? '' : `, and it is at level ${moving.level} now`}. A move applies to every
                  token in Nuggets from its next call; a lower level asks for your password or a passkey.
                </Dialog.Description>
              </Flex>
              <Flex direction="column" gap="2">
                <SegmentedControl.Root
                  size="2"
                  value={String(moveLevel)}
                  onValueChange={(value) => {
                    const level = Number(value);
                    if (isMcpToolLevel(level)) setMoveLevel(level);
                  }}
                  aria-label="Level it needs"
                >
                  {moving.movableLevels.map((each) => (
                    <SegmentedControl.Item key={each} value={String(each)}>
                      {`Level ${each}`}
                    </SegmentedControl.Item>
                  ))}
                </SegmentedControl.Root>
                {!moving.movableLevels.includes(1) && (
                  <Text size="2" color="gray">
                    Level 1 is only for tools that change nothing.
                  </Text>
                )}
              </Flex>
              {moving.movesWith.length > 0 && (
                <Notice tone="neutral" title="Moves with">
                  These tools make the same change, so they always share a level: {joinNames(moving.movesWith.map(titleOf))}.
                </Notice>
              )}
              {movingReadBelow.length > 0 && (
                <Notice tone="warn" title="Still read below this level">
                  {joinNames(movingReadBelow.map((other) => `${titleOf(other.name)} (level ${other.level})`))}{' '}
                  {movingReadBelow.length === 1 ? 'reads' : 'read'} what this tool reads, so a token at that level still can.
                </Notice>
              )}
              <FormActions>
                {moving.level !== moving.defaultLevel && (
                  <Button size="3" variant="soft" color="gray" onClick={() => void handleMove({ name: moving.name, level: 'own' }, `"${moving.title}" is back at level ${moving.defaultLevel}${withOthers(moving)}`)} disabled={moveToolMutation.isPending}>
                    {`Back to level ${moving.defaultLevel}`}
                  </Button>
                )}
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray" disabled={moveToolMutation.isPending}>
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button size="3" onClick={() => void handleMove({ name: moving.name, level: moveLevel }, `Moved "${moving.title}" to level ${moveLevel}${withOthers(moving)}`)} loading={moveToolMutation.isPending} disabled={moveLevel === moving.level}>
                  Move
                </Button>
              </FormActions>
            </Flex>
          )}
        </Dialog.Content>
      </Dialog.Root>

      <ConfirmationDialog {...dialogProps} />
      <ReauthDialog {...reauthDialogProps} />
    </PageContainer>
  );
};

export default McpAccessPage;
