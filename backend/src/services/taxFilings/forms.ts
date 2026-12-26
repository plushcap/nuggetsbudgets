import { sql } from 'kysely';
import type { TaxFormAnswer } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import type { FilingRow } from './filingRows.js';
import { peopleOn, type TaxPerson } from './pay.js';
import { formSenders } from './records.js';

/**
 * The forms each filing expects: a W-2 from every employer that paid in the year (received once it
 * is among the W-2s), one or more from each account that sends them, and the ones added by hand.
 * What a person marked wins.
 */
export async function formsOf(filings: readonly FilingRow[], people: readonly TaxPerson[]): Promise<Map<number, TaxFormAnswer[]>> {
  const years = filings.map((filing) => filing.tax_year);
  if (years.length === 0) return new Map();
  const [first, last] = [Math.min(...years), Math.max(...years)];
  const w2s = await getDb()
    .selectFrom('w2s as w')
    .innerJoin('employers as e', 'e.id', 'w.employer_id')
    .select(['w.uuid', 'w.person_id', 'w.tax_year', 'e.id as employer_id', 'e.name'])
    .where('w.tax_year', 'in', years)
    .orderBy('e.name')
    .orderBy('w.id')
    .execute();
  const paid = await getDb()
    .selectFrom('paychecks as p')
    .innerJoin('employers as e', 'e.id', 'p.employer_id')
    .select(['p.person_id', 'e.id as employer_id', 'e.name', sql<number>`EXTRACT(YEAR FROM p.pay_date)::int`.as('tax_year')])
    .distinct()
    .where('p.pay_date', '>=', `${first}-01-01`)
    .where('p.pay_date', '<=', `${last}-12-31`)
    .orderBy('e.name')
    .execute();
  const senders = await formSenders(years);

  return new Map(
    filings.map((filing) => {
      const forms: TaxFormAnswer[] = [];
      for (const person of peopleOn(people, filing.person?.id ?? null)) {
        const whose = { uuid: person.uuid, name: person.name };
        const theirs = w2s.filter((w2) => w2.tax_year === filing.tax_year && w2.person_id === person.id);
        for (const w2 of theirs) forms.push({ uuid: null, form: 'W-2', issuer: w2.name, person: whose, account_uuid: null, w2_uuid: w2.uuid, status: 'received', from_records: true });
        for (const job of paid) {
          if (job.tax_year !== filing.tax_year || job.person_id !== person.id || theirs.some((w2) => w2.employer_id === job.employer_id)) continue;
          forms.push({ uuid: null, form: 'W-2', issuer: job.name, person: whose, account_uuid: null, w2_uuid: null, status: 'expected', from_records: true });
        }
      }
      const marked = new Map(filing.forms.flatMap((row) => (row.account ? [[`${row.account.id}:${row.form}`, row] as const] : [])));
      for (const { form, account } of senders.filter((sender) => sender.tax_year === filing.tax_year)) {
        const row = marked.get(`${account.id}:${form}`);
        if (row) marked.delete(`${account.id}:${form}`);
        forms.push({ uuid: row?.uuid ?? null, form, issuer: account.name, person: null, account_uuid: account.uuid, w2_uuid: null, status: row?.status ?? 'expected', from_records: true });
      }
      for (const row of filing.forms) {
        if (row.account && !marked.has(`${row.account.id}:${row.form}`)) continue;
        forms.push({ uuid: row.uuid, form: row.form, issuer: row.account?.name ?? row.issuer ?? '', person: null, account_uuid: row.account?.uuid ?? null, w2_uuid: null, status: row.status, from_records: false });
      }
      return [filing.id, forms];
    }),
  );
}
