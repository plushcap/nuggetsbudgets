import { z } from 'zod';
import { isCalendarDay } from '@nuggets/shared';
import { readStoredJson, writeStoredJson } from './storage';

/**
 * The last export downloaded from this browser in a ledger: what it was (its kind, range,
 * account or period: the form's choices, which the Export page starts from next time),
 * when, how many rows, and who downloaded it. Kept in local storage, one per ledger: a
 * convenience of this browser's, never the file or anything secret. Another device, or a
 * browser whose site data was cleared, has none.
 */
export const EXPORT_KINDS = ['transactions', 'one-account', 'budget-period', 'budget-items', 'goals', 'loans', 'accounts'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

const day = z.string().refine(isCalendarDay);

const lastExportSchema = z.object({
  /** When it finished: an instant (ISO-8601). */
  at: z.iso.datetime({ offset: true }),
  kind: z.enum(EXPORT_KINDS),
  start: day.nullable(),
  end: day.nullable(),
  account: z.uuid().nullable(),
  period: z.uuid().nullable(),
  /** Its rows, when the page counted them. */
  rows: z.number().int().min(0).nullable(),
  by: z.object({ uuid: z.uuid(), name: z.string().max(200) }),
});
export type LastExport = z.infer<typeof lastExportSchema>;

const keyFor = (tenantUuid: string) => `export-last:${tenantUuid}`;

/** The ledger's last export from this browser, or null (none, storage blocked, or not one this page wrote). */
export function readLastExport(tenantUuid: string | null | undefined): LastExport | null {
  if (!tenantUuid) return null;
  const parsed = lastExportSchema.safeParse(readStoredJson<unknown>('local', keyFor(tenantUuid), null));
  return parsed.success ? parsed.data : null;
}

/** Remember `last` as the ledger's last export; false when storage refused it (nothing else changes). */
export function writeLastExport(tenantUuid: string | null | undefined, last: LastExport): boolean {
  if (!tenantUuid) return false;
  return writeStoredJson('local', keyFor(tenantUuid), last);
}
