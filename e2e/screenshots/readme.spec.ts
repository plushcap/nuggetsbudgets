import { test, expect, type Locator, type Page } from '@playwright/test';
import path from 'node:path';
import { householdDay, setHouseholdZone, setupToken } from '../support/deployment';

/**
 * The README's screenshots (docs/screenshots): a made-up household's ledger, seeded through the
 * API as the pages would write it, then Home, the Budget page, the money flow (Sankey) and the
 * retirement plan, in a desktop browser. Every name and figure here is invented.
 *
 * Run it as the journeys are run, with this file's config (see the top of e2e/run.sh):
 *   E2E_DATABASE_URL=… APP_DB_PASSWORD=… e2e/run.sh --config screenshots.config.ts
 */

const OUT = path.resolve(import.meta.dirname, '../../docs/screenshots');
/** The household's time zone: UTC-6 all year (POSIX signs), so its clock needs no daylight-saving rule. */
const ZONE = 'Etc/GMT+6';
const VIEWPORT = { width: 1440, height: 1000 };
const PERSON = { firstName: 'Avery', lastName: 'Example', email: 'avery@example.com', password: 'correct horse battery staple' };
const LEDGER = 'Example Household';

let page: Page;

/** A call to the API in the browser's session, with its CSRF token, as the pages make it. */
async function api<T>(method: 'GET' | 'POST' | 'PUT', url: string, data?: unknown): Promise<T> {
  const csrf = (await page.context().cookies()).find((cookie) => /^(__Host-)?csrf_token$/.test(cookie.name))?.value;
  const response = await page.request.fetch(`/api${url}`, {
    method,
    ...(data === undefined ? {} : { data }),
    headers: csrf ? { 'X-CSRF-Token': csrf } : {},
  });
  if (!response.ok()) throw new Error(`${method} ${url}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

/** The same figures on every run: a small seeded generator (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** An amount between two, to the cent. */
const between = (next: () => number, low: number, high: number): number => Math.round((low + next() * (high - low)) * 100) / 100;

// ---- The household -----------------------------------------------------------------------

/** Categories: each top-level one's designation and its children. */
const CATEGORIES: Array<{ name: string; icon: string; designation: 'income' | 'expense'; children: string[] }> = [
  { name: 'Income', icon: 'DollarSign', designation: 'income', children: ["Avery's salary", "Sam's salary"] },
  { name: 'Housing', icon: 'Home', designation: 'expense', children: ['Mortgage', 'Home upkeep'] },
  { name: 'Food', icon: 'ShoppingCart', designation: 'expense', children: ['Groceries', 'Dining out'] },
  { name: 'Transportation', icon: 'Car', designation: 'expense', children: ['Car payment', 'Fuel', 'Car insurance', 'Car care'] },
  { name: 'Utilities', icon: 'Zap', designation: 'expense', children: ['Electric', 'Water', 'Internet & phones'] },
  { name: 'Family', icon: 'Users', designation: 'expense', children: ['Childcare', 'Activities', 'Gifts'] },
  { name: 'Health', icon: 'Heart', designation: 'expense', children: ['Medical'] },
  { name: 'Fun', icon: 'Smile', designation: 'expense', children: ['Streaming', 'Travel'] },
  { name: 'Savings', icon: 'PiggyBank', designation: 'expense', children: [] },
];

type Account = 'checking' | 'card' | 'savings' | 'envelopes' | 'trip';

/** A budget line and how its money moves each month. */
interface Line {
  name: string;
  income?: true;
  type?: 'Monthly' | 'Envelope';
  subtype?: 'Fixed' | 'Flexible';
  priority: 'Essential' | 'Optional';
  planned: number;
  category: string;
  icon: string;
  account: Account;
  /** Bills or pay: [day of the month, amount, merchant], every month. */
  every?: Array<[number, number, string]>;
  /** A bill: its one payment a month is on the Bills page's schedule. */
  bill?: true;
  /** Each month's money moves to this account as a savings move, filed under the line (no merchant). */
  savesTo?: Account;
  /** Purchases: how many a month, each between two amounts, at these merchants. */
  trips?: { count: number; low: number; high: number; merchants: string[] };
  /** One-off spending, by month (0 the current, -1 the one before): [day, amount, merchant]. */
  once?: Record<number, Array<[number, number, string]>>;
  /** An envelope's balance before the first month. */
  starting?: number;
}

const LINES: Line[] = [
  { name: "Avery's pay", income: true, priority: 'Essential', planned: 5_880, category: "Avery's salary", icon: 'Briefcase', account: 'checking',
    every: [[1, 2_940, 'Example Corp payroll'], [15, 2_940, 'Example Corp payroll']] },
  { name: "Sam's pay", income: true, priority: 'Essential', planned: 4_420, category: "Sam's salary", icon: 'Briefcase', account: 'checking',
    every: [[1, 2_210, 'Sample Health payroll'], [15, 2_210, 'Sample Health payroll']] },
  { name: 'Mortgage', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 2_180, category: 'Mortgage', icon: 'Home', account: 'checking',
    bill: true, every: [[1, 2_180, 'Example Home Loans']] },
  { name: 'Savings', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 2_850, category: 'Savings', icon: 'PiggyBank', account: 'checking',
    savesTo: 'savings', every: [[16, 2_850, 'To High-Yield Savings']] },
  { name: 'Childcare', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 1_250, category: 'Childcare', icon: 'Baby', account: 'checking',
    bill: true, every: [[3, 1_250, 'Little Steps Daycare']] },
  { name: 'Car payment', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 389, category: 'Car payment', icon: 'Car', account: 'checking',
    bill: true, every: [[10, 389, 'Example Auto Finance']] },
  { name: 'Car insurance', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 164, category: 'Car insurance', icon: 'Shield', account: 'checking',
    bill: true, every: [[12, 164, 'Acme Insurance']] },
  { name: 'Internet', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 75, category: 'Internet & phones', icon: 'Wifi', account: 'checking',
    bill: true, every: [[18, 75, 'Example Fiber']] },
  { name: 'Phones', type: 'Monthly', subtype: 'Fixed', priority: 'Essential', planned: 110, category: 'Internet & phones', icon: 'Smartphone', account: 'checking',
    bill: true, every: [[22, 110, 'Sample Wireless']] },
  { name: 'Streaming', type: 'Monthly', subtype: 'Fixed', priority: 'Optional', planned: 42, category: 'Streaming', icon: 'Tv', account: 'card',
    every: [[9, 22.99, 'Example Streaming'], [16, 15.99, 'Sample Music']] },
  { name: 'Groceries', type: 'Monthly', subtype: 'Flexible', priority: 'Essential', planned: 1_150, category: 'Groceries', icon: 'ShoppingCart', account: 'checking',
    trips: { count: 6, low: 115, high: 225, merchants: ['Corner Grocer', 'Green Basket Market'] } },
  { name: 'Dining out', type: 'Monthly', subtype: 'Flexible', priority: 'Optional', planned: 320, category: 'Dining out', icon: 'Utensils', account: 'card',
    trips: { count: 6, low: 22, high: 62, merchants: ['Blue Door Bistro', 'Corner Taqueria', 'Slice Pizza Co.'] } },
  { name: 'Fuel', type: 'Monthly', subtype: 'Flexible', priority: 'Essential', planned: 260, category: 'Fuel', icon: 'Fuel', account: 'card',
    trips: { count: 4, low: 44, high: 62, merchants: ['Quick Fuel'] } },
  { name: 'Electric', type: 'Monthly', subtype: 'Flexible', priority: 'Essential', planned: 150, category: 'Electric', icon: 'Zap', account: 'checking',
    trips: { count: 1, low: 108, high: 146, merchants: ['City Power & Light'] } },
  { name: 'Water', type: 'Monthly', subtype: 'Flexible', priority: 'Essential', planned: 60, category: 'Water', icon: 'Droplet', account: 'checking',
    trips: { count: 1, low: 44, high: 58, merchants: ['Municipal Water'] } },
  { name: 'Household supplies', type: 'Monthly', subtype: 'Flexible', priority: 'Essential', planned: 150, category: 'Home upkeep', icon: 'Package', account: 'checking',
    trips: { count: 2, low: 35, high: 70, merchants: ['Home Goods Depot'] } },
  { name: 'Kids activities', type: 'Monthly', subtype: 'Flexible', priority: 'Optional', planned: 180, category: 'Activities', icon: 'Trophy', account: 'checking',
    trips: { count: 2, low: 40, high: 85, merchants: ['Rec Center', 'Swim School'] } },
  { name: 'Medical', type: 'Monthly', subtype: 'Flexible', priority: 'Essential', planned: 120, category: 'Medical', icon: 'Stethoscope', account: 'checking',
    trips: { count: 1, low: 25, high: 110, merchants: ['Family Clinic', 'Main St Pharmacy'] } },
  { name: 'Car care', type: 'Envelope', subtype: 'Flexible', priority: 'Essential', planned: 100, category: 'Car care', icon: 'Wrench', account: 'checking',
    starting: 450, once: { [-2]: [[17, 342.18, 'Main St Auto']] } },
  { name: 'Gifts', type: 'Envelope', subtype: 'Flexible', priority: 'Optional', planned: 100, category: 'Gifts', icon: 'Gift', account: 'card',
    starting: 300, once: { [-1]: [[21, 48.5, 'Toy Shop']], 0: [[2, 64.99, 'Toy Shop']] } },
  { name: 'Travel', type: 'Envelope', subtype: 'Flexible', priority: 'Optional', planned: 450, category: 'Travel', icon: 'Plane', account: 'checking',
    starting: 1_600, once: { [-1]: [[9, 1_240, 'Lakeside Cabins']] } },
  { name: 'Home repairs', type: 'Envelope', subtype: 'Flexible', priority: 'Essential', planned: 200, category: 'Home upkeep', icon: 'Hammer', account: 'checking',
    starting: 600, once: { [-2]: [[24, 189.4, 'Hardware Barn']], [-1]: [[13, 76.25, 'Hardware Barn']] } },
];

/** The household's cash accounts, each with its balance before the first month. */
const CASH_ACCOUNTS: Array<{ key: Account; name: string; type: 'Asset' | 'Liability'; account_type: string; account_group: string; icon: string; opening: number; is_envelope_account?: true }> = [
  { key: 'checking', name: 'Everyday Checking', type: 'Asset', account_type: 'checking', account_group: 'cash', icon: 'CreditCard', opening: 4_800 },
  { key: 'savings', name: 'High-Yield Savings', type: 'Asset', account_type: 'savings', account_group: 'cash', icon: 'PiggyBank', opening: 21_400 },
  { key: 'trip', name: 'Trip Savings', type: 'Asset', account_type: 'savings', account_group: 'cash', icon: 'Plane', opening: 2_150 },
  // The money the envelopes hold, in an account of its own (the Budget page checks it covers them).
  { key: 'envelopes', name: 'Envelope Savings', type: 'Asset', account_type: 'savings', account_group: 'cash', icon: 'Mail', opening: 2_950, is_envelope_account: true },
  { key: 'card', name: 'Rewards Card', type: 'Liability', account_type: 'credit_card', account_group: 'credit_cards', icon: 'CreditCard', opening: -640 },
];

/** The household's two adults, and the retirement plan's figures for each. */
const PEOPLE = [
  { name: 'Avery', birth_date: '1984-03-14', relationship: 'self', sex: 'female', salary: '112000', retireAge: 63, claimAge: 65, ssAtFra: '2950' },
  { name: 'Sam', birth_date: '1986-08-02', relationship: 'spouse', sex: 'male', salary: '86000', retireAge: 62, claimAge: 64, ssAtFra: '2300' },
] as const;

/** Retirement accounts: owner (an index into PEOPLE), treatment, balance, stock share (the rest bonds) and what goes in a year. */
const RETIREMENT_ACCOUNTS = [
  { name: "Avery's 401(k)", owner: 0, treatment: 'traditional', opening: 286_400, stock: 80, contribution: '23500', employer: '5900' },
  { name: "Sam's 403(b)", owner: 1, treatment: 'traditional', opening: 164_250, stock: 80, contribution: '12000', employer: '4300' },
  { name: "Avery's Roth IRA", owner: 0, treatment: 'roth', opening: 58_100, stock: 90, contribution: '7000', employer: '0' },
  { name: "Sam's Roth IRA", owner: 1, treatment: 'roth', opening: 41_700, stock: 90, contribution: '7000', employer: '0' },
  { name: 'Joint Brokerage', owner: 0, treatment: 'taxable', opening: 72_300, stock: 70, contribution: '6000', employer: '0' },
] as const;

/** The months seeded: the two before the household's month today, and today's up to today. */
function months(today: string): Array<{ offset: number; year: number; month: number; lastDay: number }> {
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  return [-2, -1, 0].map((offset) => {
    const date = new Date(Date.UTC(year, month - 1 + offset, 1));
    const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    return { offset, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, lastDay: offset === 0 ? day : days };
  });
}

const iso = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

test('the README screenshots of a made-up household', async ({ browser }) => {
  test.setTimeout(600_000);
  setHouseholdZone(ZONE);
  const { day: today } = householdDay();
  const seededMonths = months(today);
  const first = seededMonths[0]!;
  const lastFull = seededMonths[1]!;
  const lastFullKey = iso(lastFull.year, lastFull.month, 1).slice(0, 7);

  page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1.5, timezoneId: ZONE, colorScheme: 'light' });
  // 9:40 in the morning of the household's day (15:40 UTC): Home says good morning.
  await page.clock.setSystemTime(new Date(`${today}T15:40:00Z`));

  // ---- First-run setup, then the household's own ledger -------------------------------------
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin-setup$/);
  await page.getByLabel('Setup token').fill(setupToken());
  await page.getByLabel('First name').fill(PERSON.firstName);
  await page.getByLabel('Last name').fill(PERSON.lastName);
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(PERSON.email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PERSON.password);
  await page.getByRole('textbox', { name: 'Confirm password', exact: true }).fill(PERSON.password);
  await page.getByRole('button', { name: 'Create administrator' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto('/settings/organization');
  await page.getByRole('region', { name: 'New ledger' }).getByRole('button', { name: 'Create ledger' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create ledger' });
  await dialog.getByLabel('Name').fill(LEDGER);
  await dialog.getByRole('button', { name: 'Create ledger' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: /^Switch ledger/ }).click();
  await page.getByRole('menuitemradio', { name: LEDGER }).click();
  await expect(page.getByRole('button', { name: `Switch ledger (current: ${LEDGER})` })).toBeVisible();

  // ---- Categories ---------------------------------------------------------------------------
  const categoryId = new Map<string, number>();
  for (const top of CATEGORIES) {
    const parent = await api<{ id: number; uuid: string }>('POST', '/categories', { name: top.name, icon: top.icon, designation: top.designation });
    categoryId.set(top.name, parent.id);
    for (const child of top.children) {
      const created = await api<{ id: number }>('POST', '/categories', { name: child, icon: top.icon, parent_uuid: parent.uuid });
      categoryId.set(child, created.id);
    }
  }

  // ---- Accounts -----------------------------------------------------------------------------
  const accountUuid = new Map<string, string>();
  const accountId = new Map<string, number>();
  const openingDay = iso(first.year, first.month, 1);
  const openings: Array<{ account_uuid: string; amount: string; transaction_date: string; type: 'starting balance'; review_status: 'reviewed' }> = [];
  for (const account of CASH_ACCOUNTS) {
    const { key, opening, ...fields } = account;
    const created = await api<{ id: number; uuid: string }>('POST', '/accounts', fields);
    accountUuid.set(key, created.uuid);
    accountId.set(key, created.id);
    openings.push({ account_uuid: created.uuid, amount: opening.toFixed(2), transaction_date: openingDay, type: 'starting balance', review_status: 'reviewed' });
  }

  // ---- People and their retirement accounts ---------------------------------------------------
  const people: Array<{ id: number; uuid: string }> = [];
  for (const person of PEOPLE) {
    const created = await api<{ id: number; uuid: string }>('POST', '/household-people', {
      name: person.name, birth_date: person.birth_date, relationship: person.relationship, sex: person.sex,
    });
    people.push(created);
  }
  for (const account of RETIREMENT_ACCOUNTS) {
    const created = await api<{ id: number; uuid: string }>('POST', '/accounts', {
      name: account.name, type: 'Asset', account_type: 'investment', account_group: 'investments', icon: 'TrendingUp',
    });
    accountUuid.set(account.name, created.uuid);
    await api('PUT', `/accounts/${created.uuid}/retirement`, {
      tax_treatment: account.treatment,
      owner_person_id: people[account.owner]!.id,
      asset_mix: { stock: account.stock, bond: 100 - account.stock, cash: 0 },
      asset_mix_as_of: openingDay,
    });
    openings.push({ account_uuid: created.uuid, amount: account.opening.toFixed(2), transaction_date: openingDay, type: 'starting balance', review_status: 'reviewed' });
  }
  await api('POST', '/transactions/bulk', { transactions: openings });

  // ---- Merchants ----------------------------------------------------------------------------
  const merchantNames = new Set<string>();
  for (const line of LINES) {
    if (!line.savesTo) for (const [, , merchant] of line.every ?? []) merchantNames.add(merchant);
    for (const merchant of line.trips?.merchants ?? []) merchantNames.add(merchant);
    for (const spent of Object.values(line.once ?? {})) for (const [, , merchant] of spent) merchantNames.add(merchant);
  }
  const merchantUuid = new Map<string, string>();
  for (const name of merchantNames) {
    const created = await api<{ uuid: string }>('POST', '/merchants', { name });
    merchantUuid.set(name, created.uuid);
  }

  // ---- The budget: its lines, then the three months ------------------------------------------
  const itemUuid = new Map<string, string>();
  for (const line of LINES) {
    const created = await api<{ uuid: string }>('POST', '/budgets/items', {
      name: line.name,
      expense_type: line.income ? 'Income' : 'Expense',
      ...(line.type ? { type: line.type } : {}),
      ...(line.subtype ? { subtype: line.subtype } : {}),
      priority: line.priority,
      default_budget_amount: line.planned,
      category_id: categoryId.get(line.category),
      icon: line.icon,
      ...(line.type === 'Envelope' ? { rollover: true } : {}),
      ...(line.bill
        ? {
            isbill: true,
            recurring_payment: true,
            recurring_payment_frequency: 1,
            recurring_payment_amount: line.planned,
            recurring_next_payment_date: iso(first.year, first.month, line.every![0]![0]),
          }
        : {}),
    });
    itemUuid.set(line.name, created.uuid);
  }
  for (const { year, month } of seededMonths) await api('POST', '/budget-periods', { year, month });
  const periods = await api<Array<{ uuid: string; start_date: string }>>('GET', '/budgets/periods');
  const periodUuid = (year: number, month: number) => {
    const found = periods.find((period) => period.start_date === iso(year, month, 1));
    if (!found) throw new Error(`no budget period for ${year}-${month}`);
    return found.uuid;
  };
  // Envelopes start with what they held before the first month.
  for (const line of LINES.filter((each) => each.starting)) {
    await api('PUT', `/budgets/items/${itemUuid.get(line.name)}`, {
      rollover_starting_balance: line.starting,
      rollover_starting_balance_date: openingDay,
    });
  }

  // ---- Three months of transactions ---------------------------------------------------------
  const rows: Array<Record<string, unknown>> = [];
  const moves: Array<Record<string, unknown>> = [];
  for (const { offset, year, month, lastDay } of seededMonths) {
    const next = seeded(year * 100 + month);
    const add = (line: Line, day: number, amount: number, merchant: string) => {
      if (day > lastDay) return;
      rows.push({
        account_uuid: accountUuid.get(line.account),
        amount: (line.income ? amount : -amount).toFixed(2),
        transaction_date: iso(year, month, day),
        type: line.income ? 'income' : 'expense',
        description: merchant,
        merchant_uuid: merchantUuid.get(merchant),
        budget_item_uuid: itemUuid.get(line.name),
        budget_period_uuid: periodUuid(year, month),
        review_status: 'reviewed',
      });
    };
    for (const line of LINES) {
      if (line.savesTo) {
        for (const [day, amount, description] of line.every ?? []) {
          if (day > lastDay) continue;
          moves.push({
            source_account_uuid: accountUuid.get(line.account),
            destination_account_uuid: accountUuid.get(line.savesTo),
            amount: amount.toFixed(2),
            transaction_date: iso(year, month, day),
            type: 'savings move',
            description,
            from_budget_item_uuid: itemUuid.get(line.name),
            budget_period_uuid: periodUuid(year, month),
          });
        }
        continue;
      }
      for (const [day, amount, merchant] of line.every ?? []) add(line, day, amount, merchant);
      if (line.trips) {
        // Spread over the month; the current month keeps the ones up to today.
        const { count, low, high, merchants } = line.trips;
        for (let trip = 0; trip < count; trip++) {
          const day = Math.min(28, 1 + Math.floor(((trip + next()) * 28) / count));
          add(line, day, between(next, low, high), merchants[Math.floor(next() * merchants.length)]!);
        }
      }
      for (const [day, amount, merchant] of line.once?.[offset] ?? []) add(line, day, amount, merchant);
    }
  }
  // The last few of this month wait for review, as a bank's new ones do.
  const thisMonth = rows.filter((row) => String(row.transaction_date) >= iso(seededMonths[2]!.year, seededMonths[2]!.month, 1));
  for (const row of thisMonth.sort((a, b) => String(b.transaction_date).localeCompare(String(a.transaction_date))).slice(0, 3)) {
    row.review_status = 'needs review';
  }
  await api('POST', '/transactions/bulk', { transactions: rows });
  for (const move of moves) await api('POST', '/transfer', move);

  // ---- Goals --------------------------------------------------------------------------------
  const nextYear = Number(today.slice(0, 4)) + 1;
  const goals = [
    { name: 'Emergency fund', target_amount: '30000', target_date: `${nextYear}-12-31`, estimated_monthly_contribution: '500', account: 'savings' },
    { name: 'Summer at the lake', target_amount: '4000', target_date: `${nextYear}-06-30`, estimated_monthly_contribution: '300', account: 'trip' },
  ];
  for (const { account, ...goal } of goals) {
    const created = await api<{ goal: { uuid: string } }>('POST', '/goals', goal);
    await api('POST', `/goals/${created.goal.uuid}/accounts`, { account_id: accountId.get(account) });
  }

  // ---- The retirement plan ------------------------------------------------------------------
  const { uuid: planUuid } = await api<{ uuid: string }>('POST', '/retirement/plans', { name: 'Our plan' });
  await api('PUT', `/retirement/plans/${planUuid}`, { settings: { state_tax_percent: 4.5 } });
  for (const [at, person] of PEOPLE.entries()) {
    await api('PUT', `/retirement/plans/${planUuid}/people/${people[at]!.uuid}`, {
      in_plan: true,
      retirement_age_months: person.retireAge * 12,
      annual_salary: person.salary,
      ss_benefit_at_fra: person.ssAtFra,
      ss_claim_age_months: person.claimAge * 12,
    });
  }
  for (const account of RETIREMENT_ACCOUNTS) {
    await api('PUT', `/retirement/plans/${planUuid}/accounts/${accountUuid.get(account.name)}`, {
      included: true,
      annual_contribution: account.contribution,
      annual_employer_contribution: account.employer,
    });
  }

  // Net worth's history (Home's trend) is kept by day: rebuilt from the transactions.
  await api('POST', '/net-worth/rebuild');

  // ---- The screenshots ----------------------------------------------------------------------
  /**
   * A page, from its top: the viewport, or down to the bottom of `until` (and a margin) when that
   * reaches further. The window is made that tall, so the sidebar runs the whole height.
   */
  const shoot = async (url: string, name: string, ready: () => Promise<Locator | void>) => {
    await page.setViewportSize(VIEWPORT);
    await page.goto(url);
    const until = await ready();
    await page.waitForLoadState('networkidle');
    const box = until ? await until.boundingBox() : null;
    const height = Math.max(VIEWPORT.height, Math.ceil((box?.y ?? 0) + (box?.height ?? 0) + 20));
    if (height > VIEWPORT.height) await page.setViewportSize({ width: VIEWPORT.width, height });
    // Charts draw in (again, at a new size); toasts fade out.
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled' });
  };
  const main = () => page.getByRole('main');
  /** The innermost card holding this text. */
  const cardOf = (text: string | RegExp) => main().locator('.rt-Card').filter({ has: page.getByText(text) }).last();

  await shoot('/dashboard', 'home', async () => {
    await expect(page.getByRole('heading', { level: 1, name: /, Avery$/ })).toBeVisible();
  });
  await shoot(`/budgets?period=${lastFullKey}`, 'budget', async () => {
    await expect(main().getByRole('link', { name: 'Groceries', exact: true }).filter({ visible: true })).toBeVisible();
  });
  await shoot(`/reports/sankey?period=${lastFullKey}`, 'money-flow', async () => {
    const chart = cardOf('Click a block to drill in');
    await expect(chart.locator('svg rect').first()).toBeVisible();
    return chart;
  });
  await shoot('/retirement', 'retirement', async () => {
    // The simulations run in the browser: wait for their answers.
    await expect(main().getByText(/Running the markets/)).toHaveCount(0, { timeout: 120_000 });
    await expect(main().getByRole('img', { name: /Total savings/ })).toBeVisible();
    return cardOf(/^The middle market/);
  });
});
