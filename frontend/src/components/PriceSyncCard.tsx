import React, { useId, useState } from 'react';
import { Button, Flex, Select, Table, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import {
  usePriceSyncSettingsQuery,
  usePriceSyncRunsQuery,
  useUpdatePriceSyncSettingsMutation,
  useRunPriceSyncMutation,
} from '../hooks/queries/organizations';
import { useAvailableTimezonesQuery } from '../hooks/queries/settings';
import { useSeededState } from '../hooks/useSeededState';
import { apiErrorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import EmptyState from './EmptyState';
import FormSection, { FormField, ToggleField } from './FormSection';
import SettingsSection from './SettingsSection';
import StatusDot, { type StatusTone } from './StatusDot';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from './TableCard';
import { SMALL_TEXT } from './templateStyles';

const statusTone = (s: string): StatusTone =>
  s === 'success' ? 'green' : s === 'partial' ? 'amber' : s === 'error' ? 'red' : 'gray';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Who started a run, in words: the schedule, or a person pressing Run now. */
const triggerLabel = (trigger: string): string => (trigger === 'scheduler' ? 'Scheduled' : trigger === 'user' ? 'Manual' : cap(trigger));

const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** The time-zone list's last entry: any other IANA zone, typed by name. */
const OTHER_ZONE = 'other';

/**
 * Org-admin control of scheduled EOD price syncing: on/off switch, daily
 * schedule, a manual "Run now", and the run-results log. Prices are fetched
 * server-side (Stooq) into each ledger and a portfolio value snapshot is taken,
 * powering the investment equity curve.
 *
 * Two blocks for the page's stack: the Schedule section, then the Recent runs table.
 */
const PriceSyncCard: React.FC<{ orgUuid: string }> = ({ orgUuid }) => {
  const fieldId = useId();
  const { data: settings, isLoading } = usePriceSyncSettingsQuery(orgUuid);
  const { data: runsPage } = usePriceSyncRunsQuery(orgUuid);
  const { data: timezones = EMPTY_LIST } = useAvailableTimezonesQuery();
  const update = useUpdatePriceSyncSettingsMutation();
  const run = useRunPriceSyncMutation();

  // The schedule fields, seeded from the saved settings each time they load. The defaults
  // are the server's: 17:00 US Eastern, just after the US markets close (deliberately the
  // exchanges' clock, not the household's zone; PriceSyncService.ts).
  const [time, setTime] = useSeededState<string>((current) => settings?.schedule_time ?? current ?? '17:00', [settings]);
  const [timezone, setTimezone] = useSeededState<string>(
    (current) => settings?.timezone ?? current ?? 'America/New_York',
    [settings],
  );
  // Typing a zone by name, for one the list doesn't offer.
  const [typing, setTyping] = useState(false);

  const toggleEnabled = async (enabled: boolean) => {
    try {
      await update.mutateAsync({ uuid: orgUuid, input: { enabled } });
      toast.success(enabled ? 'Price sync enabled' : 'Price sync disabled');
    } catch {
      toast.error('Failed to update price sync');
    }
  };

  const saveSchedule = async () => {
    try {
      await update.mutateAsync({ uuid: orgUuid, input: { schedule_time: time, timezone: timezone.trim() } });
      toast.success('Schedule saved');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to save schedule'));
    }
  };

  const runNow = async () => {
    try {
      const res = await run.mutateAsync(orgUuid);
      toast.success(`Sync ${res.status}: ${res.prices_updated} prices updated`);
    } catch {
      toast.error('Manual sync failed');
    }
  };

  const runs = runsPage?.runs ?? EMPTY_LIST;
  // A saved zone that isn't in the list (one typed by name) still shows.
  const listed = timezones.some((tz) => tz.value === timezone);
  const zoneOptions = !timezone || listed ? timezones : [{ value: timezone, label: timezone, offset: '' }, ...timezones];

  return (
    <>
      <SettingsSection
        title="Schedule"
        description="Fetches end-of-day closing prices (via Stooq) once a day and snapshots the portfolio's value, which builds the investment value history. It runs across every ledger in this organization."
        actionsStart={
          <Text color="gray" className={SMALL_TEXT} role="status">
            {run.isPending
              ? 'Fetching prices for every ledger…'
              : settings?.last_run_at
                ? `Last run: ${fmtTime(settings.last_run_at)}`
                : ''}
          </Text>
        }
        actions={
          <>
            <Button size="3" variant="soft" color="gray" onClick={() => void runNow()} loading={run.isPending}>
              Run now
            </Button>
            <Button size="3" onClick={() => void saveSchedule()} loading={update.isPending}>
              Save schedule
            </Button>
          </>
        }
      >
        <FormSection>
          <ToggleField
            id={`${fieldId}-enabled`}
            label="Daily price sync"
            hint={settings?.enabled ? 'On: prices are fetched every day at the time below.' : 'Off: prices are fetched only when you run it.'}
            checked={!!settings?.enabled}
            onCheckedChange={(enabled) => void toggleEnabled(enabled)}
            disabled={isLoading || update.isPending}
          />
          <FormField label="Daily run time" htmlFor={`${fieldId}-time`}>
            <TextField.Root id={`${fieldId}-time`} size="3" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </FormField>
          <FormField
            label="Time zone"
            htmlFor={`${fieldId}-timezone`}
            hint={typing ? 'An IANA name, such as Europe/Zurich.' : "The exchanges' clock, not the household's: 17:00 Eastern is just after the US markets close."}
          >
            {typing ? (
              <Flex gap="2" align="center">
                <TextField.Root
                  id={`${fieldId}-timezone`}
                  size="3"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="grow min-w-0"
                />
                <Button type="button" size="3" variant="soft" color="gray" onClick={() => setTyping(false)}>
                  Choose from the list
                </Button>
              </Flex>
            ) : (
              <Select.Root
                size="3"
                value={timezone}
                onValueChange={(zone) => {
                  if (zone === OTHER_ZONE) setTyping(true);
                  else setTimezone(zone);
                }}
              >
                <Select.Trigger id={`${fieldId}-timezone`} placeholder="Select a time zone…" />
                <Select.Content>
                  {zoneOptions.map((tz) => (
                    <Select.Item key={tz.value} value={tz.value}>
                      {tz.offset ? `${tz.label} (${tz.offset})` : tz.label}
                    </Select.Item>
                  ))}
                  <Select.Separator />
                  <Select.Item value={OTHER_ZONE}>Another zone…</Select.Item>
                </Select.Content>
              </Select.Root>
            )}
          </FormField>
        </FormSection>
      </SettingsSection>

      <TableCard
        title="Recent runs"
        {...(runsPage && runsPage.total > runs.length ? { note: `Latest ${runs.length} of ${runsPage.total.toLocaleString()}` } : {})}
        empty={runs.length === 0 ? <EmptyState bare compact title="No runs yet" description="A run is listed here once the schedule or Run now has fetched prices." /> : undefined}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Started</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Trigger</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Prices</MoneyHeaderCell>
            <MoneyHeaderCell>Snapshots</MoneyHeaderCell>
            <Table.ColumnHeaderCell>Notes</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {runs.map((r) => (
            <TableRow key={r.uuid}>
              <Table.RowHeaderCell>{fmtTime(r.started_at)}</Table.RowHeaderCell>
              <Table.Cell>
                <StatusDot tone={statusTone(r.run_status)}>{cap(r.run_status)}</StatusDot>
              </Table.Cell>
              <Table.Cell>{triggerLabel(r.run_trigger)}</Table.Cell>
              <MoneyCell>
                {r.prices_updated}
                {r.prices_failed ? (
                  <Text color="red">{` (${r.prices_failed} failed)`}</Text>
                ) : null}
              </MoneyCell>
              <MoneyCell>{r.snapshots_written}</MoneyCell>
              <Table.Cell>
                <Text className={SMALL_TEXT} color={r.error_message ? 'red' : 'gray'}>
                  {r.error_message ?? '—'}
                </Text>
              </Table.Cell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>
    </>
  );
};

export default PriceSyncCard;
