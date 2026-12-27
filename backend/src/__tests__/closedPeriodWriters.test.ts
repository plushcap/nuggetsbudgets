import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getDirname } from '../utils/esm-compat.js';

/**
 * A closed budget period is read-only (services/budgetPeriods/closedPeriods.ts), and the
 * services that write transactions or budget events are what enforce it: there is no check in
 * the database. So every source file that writes one of those tables is listed here with the
 * check it makes, or the reason it needs none. A new writer fails this test until it is
 * listed: decide what it does to a closed month first. The same for the files that give budget
 * items rows in periods (budget_period_items), which a closed month's list is made of.
 */

const SRC = join(getDirname(import.meta.url), '..');

/** A statement that writes `transactions` or `budget_period_transactions` (the budget event log). */
const WRITES = [
  /\b(?:insertInto|updateTable|deleteFrom)\(\s*'(?:transactions|budget_period_transactions)(?: as \w+)?'/,
  /\b(?:UPDATE|INSERT INTO|DELETE FROM|MERGE INTO)\s+(?:public\.)?(?:transactions|budget_period_transactions)\b/,
  /\b(?:record_budget_change_event|record_transfer_event)\(\$\{/,
];

/**
 * Each writer: what its source must contain (the check it makes), or why it makes none; and,
 * for a writer that changes a closed month's rows on purpose without moving a figure, why
 * (`exception`), which its source marks at the write ("Closed-period exception:").
 */
type Writer = ({ check: string } | { exempt: string }) & { exception?: string };
const WRITERS: Record<string, Writer> = {
  'services/BudgetService.ts': { check: 'assertPeriodItemsOpen' },
  'services/transactions/create.ts': { check: 'assertPeriodsOpen' },
  'services/transactions/update.ts': { check: 'assertTransactionsOpen' },
  'services/transactions/splits.ts': { check: 'assertTransactionsOpen' },
  'services/transactions/transfers.ts': { check: 'assertPeriodsOpen' },
  'services/transactions/rangeDeletion.ts': { check: 'assertTransactionsOpen' },
  'services/accounts/AccountService.ts': { check: 'assertTransactionsOpen' },
  'services/budgetItems/BudgetItemTypeChange.ts': { check: 'assertPeriodItemsOpen' },
  'services/merchants/MerchantRuleService.ts': { check: 'transactionsInClosedPeriods' },
  // A new rule taking its matches: those a closed month holds (their own, a split's, a transfer's) keep their merchant.
  'services/merchants/takeRuleMatches.ts': { check: 'closedAmong' },
  'services/maintenance/budgetPeriodItemRepair.ts': { check: 'closedAmong' },
  'services/BalanceRebalanceService.ts': { check: 'openPeriodForImport' },
  // A bank sync: a closed month's new row is filed under no period, and a row already in one
  // follows the bank without changing where it is filed (importClosedPeriod.test.ts).
  'services/import/TransactionImporter.ts': { check: 'findOpenBudgetPeriodForDate' },
  // A merge moves an item's whole history to another item (each period's totals stay, only the
  // item they are under changes), which a closed period allows; the event it adds to keep the
  // target's balance is refused when the target's current period is closed.
  'services/budgetItems/BudgetItemArchiveService.ts': { check: 'assertPeriodItemsOpen' },
  // Deleting a budget item with history: its events only once each is in an open month (its
  // blockers refuse any in a closed one, and the guard compares every closed month's figures).
  'services/budgetItems/BudgetItemDeletionService.ts': {
    check: 'assertPeriodsOpen',
    exception:
      'it repoints another item’s budget move record of a deleted line (its metadata, which no figure reads), in a closed month too, so nothing keeps naming the deleted item',
  },
  // Its fixes: a budget move's side moved only in an open month; transactions through the bulk
  // edit (update.ts), the ones a closed month keeps left out, the rest locked open first.
  'services/budgetItems/BudgetItemDeletionFixes.ts': { check: 'assertPeriodsOpen' },
  'services/activity/importActivity.ts': {
    exempt: 'an investment account’s imported history: it only adds rows filed under no period, budget item or category, and deletes one of those the bank has posted since',
  },
  'services/activity/offsets.ts': { check: 'assertTransactionsOpen' },
  'services/merchants/MerchantService.ts': {
    exempt: 'a merchant merge renames the merchant on its transactions, as renaming it would: no amount, date or budget changes',
  },
  'routes/test-data.ts': { exempt: 'development tooling, not mounted in production' },
};

/**
 * A statement that gives budget items rows in periods (`budget_period_items`): a row puts the
 * item on that month's Budget page, so none goes into a closed period (periodRows.ts), whose
 * list stays as it was when it was closed.
 */
const ROW_WRITES = [
  /\binsertInto\(\s*'budget_period_items(?: as \w+)?'/,
  /\b(?:INSERT INTO|MERGE INTO)\s+(?:public\.)?budget_period_items\b/,
  /\b(?:create_budget_period_with_items|bulk_create_budget_items)\(/,
  // periodRows.ts's insert: its callers pass the periods.
  /\baddPeriodRows\(/,
];

/** Each writer of period rows: what its source must contain (how it keeps out of closed periods), or why it needn't. */
const ROW_WRITERS: Record<string, { check: string } | { exempt: string }> = {
  // The shared insert, and a reopened period's rows for the items made while it was closed.
  'services/budgetPeriods/periodRows.ts': { check: 'forShare()' },
  // A new period is open, and never comes before a closed one (refusePeriodBeforeClosed).
  'services/BudgetService.ts': { check: 'refusePeriodBeforeClosed' },
  // Creating an item: the open periods only. (A goal isn't a budget item: it has no rows.)
  'services/budgetItems/BudgetItemEditor.ts': { check: 'addPeriodRows(budgetItem.id, await lockedOpenPeriodIds())' },
  // Restore: the open periods only. A merge gives the target a row wherever the merged item's
  // history goes, closed periods included: the history moves under the target, the totals stay.
  'services/budgetItems/BudgetItemArchiveService.ts': { check: "addPeriodRows(item.id, await lockedOpenPeriodIds('nothing was restored'))" },
  // A delete fix gives the target a line only in periods it has locked open first.
  'services/budgetItems/BudgetItemDeletionFixes.ts': { check: 'await assertPeriodsOpen(open);' },
  'routes/test-data.ts': {
    exempt: 'development tooling, not mounted in production; its bulk_create_budget_items gives rows from the earlier of today and an item’s starting date, and its items have no starting date, so only periods ending today or later, which are never closed',
  },
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return ['__tests__', 'test'].includes(entry.name) ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

describe('Writers of transactions and budget events, and closed budget periods', () => {
  const writers = sourceFiles(SRC)
    .map((path) => ({ name: relative(SRC, path).split(sep).join('/'), source: readFileSync(path, 'utf8') }))
    .filter(({ source }) => WRITES.some((pattern) => pattern.test(source)));

  it('finds the writers it knows (the patterns still match the code)', () => {
    expect(writers.length).toBeGreaterThanOrEqual(10);
  });

  it('lists every file that writes transactions or budget events', () => {
    expect(writers.map((writer) => writer.name).sort()).toEqual(Object.keys(WRITERS).sort());
  });

  const rowWriters = sourceFiles(SRC)
    .map((path) => ({ name: relative(SRC, path).split(sep).join('/'), source: readFileSync(path, 'utf8') }))
    .filter(({ source }) => ROW_WRITES.some((pattern) => pattern.test(source)));

  it('lists every file that gives budget items rows in periods', () => {
    expect(rowWriters.map((writer) => writer.name).sort()).toEqual(Object.keys(ROW_WRITERS).sort());
  });

  it.each(Object.entries(ROW_WRITERS))('%s keeps new period rows out of closed periods, or says why it needs to', (name, rule) => {
    if ('exempt' in rule) {
      expect(rule.exempt.split(/\s+/).length).toBeGreaterThanOrEqual(5);
      return;
    }
    const writer = rowWriters.find((candidate) => candidate.name === name);
    expect(writer, `${name} no longer writes budget_period_items: take it off the list`).toBeDefined();
    expect(writer!.source).toContain(rule.check);
  });

  const exceptions = Object.entries(WRITERS).filter((entry): entry is [string, Writer & { exception: string }] => entry[1].exception !== undefined);
  it('lists the writers that change a closed month’s rows on purpose', () => {
    expect(exceptions.map(([name]) => name)).toEqual(['services/budgetItems/BudgetItemDeletionService.ts']);
  });

  it.each(exceptions)('%s marks the write it makes in a closed month, and says why', (name, rule) => {
    expect(rule.exception.split(/\s+/).length).toBeGreaterThanOrEqual(5);
    const writer = writers.find((candidate) => candidate.name === name);
    expect(writer?.source).toContain('Closed-period exception:');
  });

  it.each(Object.entries(WRITERS))('%s checks for a closed period, or says why it needs no check', (name, rule) => {
    if ('exempt' in rule) {
      expect(rule.exempt.split(/\s+/).length).toBeGreaterThanOrEqual(5);
      return;
    }
    const writer = writers.find((candidate) => candidate.name === name);
    expect(writer, `${name} no longer writes these tables: take it off the list`).toBeDefined();
    expect(writer!.source).toContain(rule.check);
  });
});
