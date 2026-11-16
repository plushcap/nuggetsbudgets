import { sql } from 'kysely';
import { REIMBURSABLE_TAG_NAME, type ReimbursableResponse } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { branchOfEach, TagReportService, type Branch } from '../tags/TagReportService.js';
import { reportTagNotFound } from './reportErrors.js';

/**
 * The Reimbursable report (GET /api/reports/reimbursable): what the household spent that someone
 * else pays back, what was paid back, and what is still owed.
 *
 * Reimbursable is a tag, not a column: the expense carries it (or a tag below it, one per person
 * or employer that pays back), and so does the money that comes back. Amounts are pre-signed, so
 * what is owed is minus the tagged transactions' plain sum. The tag is the one asked for, else
 * the ledger's tag named Reimbursable (any case; names are unique ignoring case).
 *
 * The tag's transactions are the tag page's (TagReportService: the tag and every tag below it, a
 * transaction once however many of them it carries, split parents left out, their splits counted),
 * over all time, since a repayment can come months after the expense. The totals are
 * get_tag_transaction_summary's (the tag page's band); each group is a direct sub-tag's branch,
 * or the tag alone, by the breakdown's rule (branchOfEach), so the groups add up to the totals.
 *
 * Which expenses are still owed: in each group, what came back pays off the oldest expenses
 * first (by day, then id). An expense is owed in full, in part (the one a repayment reached
 * part of), or not at all, and what is owed adds up to the group's spent less paid back.
 */

interface Expense {
  id: number;
  date: string;
  cents: number;
  branch: Branch;
}

interface OwedExpense extends Expense {
  owedCents: number;
}

const figures = (spentCents: number, paidCents: number, count: number) => ({
  spent: centsToNumber(spentCents),
  paid_back: centsToNumber(paidCents),
  owed: centsToNumber(spentCents - paidCents),
  transaction_count: count,
});

/** The tag the report reads: the one asked for, else the one named Reimbursable; null when there is neither. */
async function reportTag(tagUuid: string | undefined) {
  const query = getDb().selectFrom('tags').select(['id', 'uuid', 'name', 'color']);
  if (tagUuid !== undefined) {
    const tag = await query.where('uuid', '=', tagUuid).executeTakeFirst();
    if (!tag) throw reportTagNotFound();
    return { ...tag, chosen_by_name: false };
  }
  const named = await query
    .where(sql<boolean>`lower(btrim(name)) = ${REIMBURSABLE_TAG_NAME.toLowerCase()}`)
    .orderBy('level')
    .orderBy('id')
    .executeTakeFirst();
  return named ? { ...named, chosen_by_name: true } : null;
}

export async function reimbursable(query: { tagUuid: string | undefined; page: number; limit: number }): Promise<ReimbursableResponse> {
  const empty = figures(0, 0, 0);
  const tag = await reportTag(query.tagUuid);
  if (!tag) {
    return { tag: null, totals: empty, groups: [], outstanding: { total: 0, amount: 0, page: query.page, limit: query.limit, rows: [] } };
  }

  const tags = new TagReportService();
  const { parent, children, branchOfTag, transactions } = await tags.branchedTransactions(tag.uuid, {});
  const summary = await tags.summary(tag.uuid, {});

  // Each transaction's group, then each group's spending and money back, in cents.
  const branches = branchOfEach(
    transactions.map((row) => ({ amount: Number(row.amount), tagIds: row.tag_ids })),
    branchOfTag,
  );
  const groups = new Map<Branch, { spent: number; paid: number; count: number }>();
  const expenses: Expense[] = [];
  transactions.forEach((row, at) => {
    const branch = branches[at];
    if (branch === null || branch === undefined) return;
    const cents = numericToCents(row.amount);
    const group = groups.get(branch) ?? { spent: 0, paid: 0, count: 0 };
    if (cents < 0) {
      group.spent += -cents;
      expenses.push({ id: row.id, date: row.transaction_date, cents: -cents, branch });
    } else {
      group.paid += cents;
    }
    group.count += 1;
    groups.set(branch, group);
  });

  // Oldest first, each group's money back settles its expenses until it runs out.
  const credit = new Map([...groups].map(([branch, group]) => [branch, group.paid]));
  const owed: OwedExpense[] = [];
  for (const expense of [...expenses].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))) {
    const left = credit.get(expense.branch) ?? 0;
    const covered = Math.min(left, expense.cents);
    credit.set(expense.branch, left - covered);
    if (covered < expense.cents) owed.push({ ...expense, owedCents: expense.cents - covered });
  }
  // Newest first, as the transaction lists are; a page of them.
  owed.sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : b.id - a.id));
  const offset = (query.page - 1) * query.limit;
  const page = owed.slice(offset, offset + query.limit);

  const nameOf = new Map<Branch, string>([['parent', parent.name], ...children.map((child) => [child.id, child.name] as [Branch, string])]);
  const details = page.length
    ? (
        await sql<{ id: number; uuid: string; transaction_date: string; description: string | null; amount: string; merchant_name: string | null; account_name: string | null }>`
          SELECT t.id, t.uuid, t.transaction_date, t.description, t.amount, m.name AS merchant_name, a.name AS account_name
            FROM transactions t
            LEFT JOIN merchants m ON m.id = t.merchant_id
            LEFT JOIN accounts a ON a.id = t.account_id
           WHERE t.id = ANY(${page.map((expense) => expense.id)})
        `.execute(getDb())
      ).rows
    : [];
  const detailOf = new Map(details.map((row) => [row.id, row]));

  const parentGroup = groups.get('parent');
  const groupRows = [
    ...children.flatMap((child) => {
      const group = groups.get(child.id);
      return group ? [{ tag_uuid: child.uuid, name: child.name, is_parent: false, ...figures(group.spent, group.paid, group.count) }] : [];
    }),
    ...(parentGroup ? [{ tag_uuid: tag.uuid, name: parent.name, is_parent: true, ...figures(parentGroup.spent, parentGroup.paid, parentGroup.count) }] : []),
  ];

  return {
    tag: { uuid: tag.uuid, name: tag.name, color: tag.color, chosen_by_name: tag.chosen_by_name },
    totals: figures(-numericToCents(summary?.expense_amount), numericToCents(summary?.income_amount), Number(summary?.transaction_count ?? 0)),
    groups: groupRows,
    outstanding: {
      total: owed.length,
      amount: centsToNumber(owed.reduce((sum, expense) => sum + expense.owedCents, 0)),
      page: query.page,
      limit: query.limit,
      rows: page.flatMap((expense) => {
        const detail = detailOf.get(expense.id);
        if (!detail) return [];
        return [{
          transaction_uuid: detail.uuid,
          transaction_date: detail.transaction_date,
          description: detail.description,
          merchant_name: detail.merchant_name,
          account_name: detail.account_name,
          amount: centsToNumber(numericToCents(detail.amount)),
          owed: centsToNumber(expense.owedCents),
          group: nameOf.get(expense.branch) ?? parent.name,
        }];
      }),
    },
  };
}
