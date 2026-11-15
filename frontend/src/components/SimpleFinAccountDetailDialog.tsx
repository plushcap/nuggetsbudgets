import React, { useMemo, useState } from 'react';
import { Dialog, Flex, Box, Text, Button, ScrollArea, Table, IconButton } from '@radix-ui/themes';
import { Copy, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useSimpleFinAccountTransactionsQuery } from '../hooks/queries';
import type { SimpleFinRawTransaction } from '../services/api/simplefin';
import { FilterChip, FilterChoice } from './FilterBar';
import Notice from './Notice';
import PageLoader from './PageLoader';
import EmptyState from './EmptyState';
import { SMALL_TEXT } from './templateStyles';

/** How far back the bank's history is read: the page's chips and the dialog's offer the same three. */
export const HISTORY_WINDOWS = [
  { value: '30', label: '30 days' },
  { value: '60', label: '60 days' },
  { value: '90', label: '90 days' },
] as const;
export type HistoryWindow = (typeof HISTORY_WINDOWS)[number]['value'];
export const DEFAULT_HISTORY_WINDOW: HistoryWindow = '60';

interface SimpleFinAccountDetailDialogProps {
  accountId: string | null;
  accountName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many days of history to read, and how the dialog changes it. */
  window: HistoryWindow;
  onWindowChange: (window: HistoryWindow) => void;
}

// The columns people read, in this order. "Show raw" adds every other field SimpleFin sent
// (its id, anything unknown, and flattened `extra.*`), so the table shows ALL of them.
const SUMMARY_COLUMNS = ['posted', 'transacted_at', 'amount', 'description', 'payee', 'memo', 'pending'];
const COLUMN_NAMES: Record<string, string> = {
  posted: 'Posted',
  transacted_at: 'Transacted',
  amount: 'Amount',
  description: 'Description',
  payee: 'Payee',
  memo: 'Memo',
  pending: 'Pending',
};
const PREFERRED_ORDER = [...SUMMARY_COLUMNS, 'id'];
const DATE_COLUMNS = new Set(['posted', 'transacted_at']);

// Flatten a raw transaction: lift `extra` object keys to `extra.<k>` columns.
const flattenTxn = (t: SimpleFinRawTransaction): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(t)) {
    if (k === 'extra' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [ek, ev] of Object.entries(v as Record<string, unknown>)) out[`extra.${ek}`] = ev;
    } else {
      out[k] = v;
    }
  }
  return out;
};

const formatCell = (col: string, v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  if (DATE_COLUMNS.has(col) && typeof v === 'number') return new Date(v * 1000).toLocaleString();
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

export const SimpleFinAccountDetailDialog: React.FC<SimpleFinAccountDetailDialogProps> = ({
  accountId,
  accountName,
  open,
  onOpenChange,
  window: historyWindow,
  onWindowChange,
}) => {
  const days = Number(historyWindow);
  const [showRaw, setShowRaw] = useState(false);
  const { data, isLoading, isError, error } = useSimpleFinAccountTransactionsQuery(open ? accountId : null, days, {
    meta: { suppressErrorToast: true },
  });

  const transactions = useMemo(() => data?.transactions ?? [], [data]);
  const rows = useMemo(() => transactions.map(flattenTxn), [transactions]);

  // Every column there is: the known ones first, then the rest, extra.* last.
  const allColumns = useMemo(() => {
    const present = new Set<string>();
    for (const r of rows) for (const k of Object.keys(r)) present.add(k);
    const ordered = PREFERRED_ORDER.filter((c) => present.has(c));
    const rest = [...present].filter((c) => !ordered.includes(c));
    const nonExtra = rest.filter((c) => !c.startsWith('extra.')).sort();
    const extra = rest.filter((c) => c.startsWith('extra.')).sort();
    return [...ordered, ...nonExtra, ...extra];
  }, [rows]);
  const summaryColumns = useMemo(() => allColumns.filter((c) => SUMMARY_COLUMNS.includes(c)), [allColumns]);
  // The raw view when asked for, or when the bank sent none of the columns the summary shows.
  const raw = showRaw || summaryColumns.length === 0;
  const columns = raw ? allColumns : summaryColumns;

  const copyJson = () => {
    void navigator.clipboard.writeText(JSON.stringify(transactions, null, 2)).then(
      () => toast.success('Copied JSON to clipboard'),
      () => toast.error('Could not copy'),
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="95vw" width="1100px">
        <Flex align="start" justify="between" gap="3" mb="3">
          <Box minWidth="0">
            <Text as="div" mb="1" className="caps-label text-[var(--gold-label)]">
              Bank history
            </Text>
            <Dialog.Title mb="1">{accountName}</Dialog.Title>
            <Dialog.Description size="2" color="gray">
              Live from SimpleFin · last {days} days · {transactions.length} transaction{transactions.length !== 1 ? 's' : ''} ·
              not stored (research only)
            </Dialog.Description>
          </Box>
          <Dialog.Close>
            <IconButton variant="ghost" color="gray" aria-label="Close"><X size={16} /></IconButton>
          </Dialog.Close>
        </Flex>

        <Flex align="center" justify="between" gap="3" mb="3" wrap="wrap">
          <FilterChoice label="Days of history" value={historyWindow} onValueChange={onWindowChange} options={HISTORY_WINDOWS} />
          <Flex align="center" gap="2" wrap="wrap">
            <FilterChip pressed={showRaw} onPressedChange={setShowRaw}>
              Show raw
            </FilterChip>
            <Button variant="soft" color="gray" size="2" onClick={copyJson} disabled={transactions.length === 0}>
              <Copy size={14} />
              Copy JSON
            </Button>
          </Flex>
        </Flex>

        {data?.errors && data.errors.length > 0 && (
          <Box mb="3">
            <Notice tone="warn">{data.errors.map((e) => e.msg).join(' · ')}</Notice>
          </Box>
        )}

        {isLoading ? (
          <PageLoader label="Pulling live data from SimpleFin" minHeight="12rem" />
        ) : isError ? (
          <Notice tone="danger">{(error as Error)?.message || 'Failed to load account detail'}</Notice>
        ) : transactions.length === 0 ? (
          <EmptyState bare compact level="none" title={`No transactions in the last ${days} days.`} />
        ) : (
          <>
            <ScrollArea scrollbars="both" style={{ maxHeight: '60vh' }}>
              <Table.Root variant="surface" size="1" style={{ minWidth: raw ? `${Math.max(columns.length * 140, 600)}px` : '600px' }}>
                <Table.Header>
                  <Table.Row>
                    {columns.map((c) => (
                      <Table.ColumnHeaderCell key={c} className="whitespace-nowrap">{raw ? c : COLUMN_NAMES[c] ?? c}</Table.ColumnHeaderCell>
                    ))}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {rows.map((r, i) => (
                    <Table.Row key={(r.id as string) ?? i}>
                      {columns.map((c) => (
                        <Table.Cell key={c} className={raw ? 'whitespace-nowrap' : undefined}>
                          <Text size="1" className={raw ? 'font-mono' : undefined}>{formatCell(c, r[c])}</Text>
                        </Table.Cell>
                      ))}
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
            </ScrollArea>
            {!raw && allColumns.length > summaryColumns.length && (
              <Text as="p" mt="2" color="gray" className={SMALL_TEXT}>
                Show raw lists all {allColumns.length} fields SimpleFin sent, as it sent them.
              </Text>
            )}
          </>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default SimpleFinAccountDetailDialog;
