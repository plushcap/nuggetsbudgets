import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getDirname } from '../utils/esm-compat.js';

/**
 * A closed budget period is read-only (services/budgetPeriods/closedPeriods.ts), and the
 * services that write transactions or budget events are what enforce it: there is no check in
 * the database. So every source file that writes one of those tables is listed here with the
 * check it makes, or the reason it needs none. A new writer fails this test until it is
 * listed: decide what it does to a closed month first.
 */

const SRC = join(getDirname(import.meta.url), '..');

/** A statement that writes `transactions` or `budget_period_transactions` (the budget event log). */
const WRITES = [
  /\b(?:insertInto|updateTable|deleteFrom)\(\s*'(?:transactions|budget_period_transactions)(?: as \w+)?'/,
  /\b(?:UPDATE|INSERT INTO|DELETE FROM|MERGE INTO)\s+(?:public\.)?(?:transactions|budget_period_transactions)\b/,
  /\b(?:record_budget_change_event|record_transfer_event)\(\$\{/,
];

/** Each writer: what its source must contain (the check it makes), or why it makes none. */
const WRITERS: Record<string, { check: string } | { exempt: string }> = {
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
  'services/merchants/MerchantService.ts': {
    exempt: 'a merchant merge renames the merchant on its transactions, as renaming it would: no amount, date or budget changes',
  },
  'routes/test-data.ts': { exempt: 'development tooling, not mounted in production' },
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
