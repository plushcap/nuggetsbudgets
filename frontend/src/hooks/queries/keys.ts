/**
 * Centralized React Query key factories.
 *
 * One file (not per-domain) because cross-domain invalidation is the norm here and
 * a single import avoids circular deps between domain hook files. Always invalidate
 * with the broadest correct prefix via these factories — never string literals.
 *
 * Mutation → invalidation map (what each domain's mutations must invalidate):
 *   Account CRUD / import settings / image ........ accountKeys.all
 *   Transaction CRUD / split / tag / merge / rule . invalidateTransactionData (invalidation.ts):
 *                                                   transactions, balances, spend and derived totals
 *                                                   (a split or unsplit: + the transaction's documents)
 *   Budget amount / transfer / period ............. budgetKeys.all
 *   Budget item (bill/expense/income) CRUD ........ budgetKeys.all + categoryKeys.all (budget item counts)
 *   Goal CRUD / account link ...................... goalKeys.all + accountKeys.all (a goal isn't in the budget)
 *   Category/Merchant/Tag/Institution CRUD ........ own key + transactionKeys.all (rendered names)
 *   Tag rule CRUD / order ......................... tagRuleKeys.all + tags + transactions + reports (the rules run again)
 *   Import run / delete / template change ......... importKeys.all + invalidateTransactionData
 *   Close-out / transfer money / balance maint .... invalidateTransactionData
 *   Account create (opening balance) ............... invalidateTransactionData
 *   Investment trade / corporate action ............ investments + accounts + net worth + dashboard
 *   Settings / profile / users .................... own key only
 */

export const accountKeys = {
  all: ['accounts'] as const,
  lists: () => [...accountKeys.all, 'list'] as const,
  list: (showHidden: boolean, showClosed = false) => [...accountKeys.lists(), { showHidden, showClosed }] as const,
  details: () => [...accountKeys.all, 'detail'] as const,
  detail: (uuid: string) => [...accountKeys.details(), uuid] as const,
  balance: (uuid: string) => [...accountKeys.detail(uuid), 'balance'] as const,
  retirementPlan: (uuid: string) => [...accountKeys.detail(uuid), 'retirementPlan'] as const,
};

export const transactionKeys = {
  all: ['transactions'] as const,
  lists: () => [...transactionKeys.all, 'list'] as const,
  list: (filters: Record<string, unknown>) => [...transactionKeys.lists(), filters] as const,
  byAccount: (accountUuid: string, params: Record<string, unknown>) =>
    [...transactionKeys.all, 'account', accountUuid, params] as const,
  details: () => [...transactionKeys.all, 'detail'] as const,
  detail: (uuid: string) => [...transactionKeys.details(), uuid] as const,
};

export const budgetKeys = {
  all: ['budgets'] as const,
  periods: () => [...budgetKeys.all, 'periods'] as const,
  periodItems: (periodUuid: string) => [...budgetKeys.all, 'periodItems', periodUuid] as const,
  item: (uuid: string) => [...budgetKeys.all, 'item', uuid] as const,
};

export const categoryKeys = {
  all: ['categories'] as const,
  list: () => [...categoryKeys.all, 'list'] as const,
};

export const merchantKeys = {
  all: ['merchants'] as const,
  list: () => [...merchantKeys.all, 'list'] as const,
  detail: (uuid: string) => [...merchantKeys.all, 'detail', uuid] as const,
};

export const institutionKeys = {
  all: ['institutions'] as const,
  list: () => [...institutionKeys.all, 'list'] as const,
  detail: (uuid: string) => [...institutionKeys.all, 'detail', uuid] as const,
};

export const tagKeys = {
  all: ['tags'] as const,
  list: () => [...tagKeys.all, 'list'] as const,
  detail: (uuid: string) => [...tagKeys.all, 'detail', uuid] as const,
};

/**
 * Tag rules: the ledger's list (or a filtered one: a merchant's, a budget item's), one rule, and a
 * draft's preview. A rule write runs every rule again, so it also invalidates the tags, the
 * transactions (their tags) and the reports (the Sankey counts by tag).
 */
export const tagRuleKeys = {
  all: ['tagRules'] as const,
  lists: () => [...tagRuleKeys.all, 'list'] as const,
  list: (filter: Record<string, unknown>) => [...tagRuleKeys.lists(), filter] as const,
  detail: (uuid: string) => [...tagRuleKeys.all, 'detail', uuid] as const,
  test: (draft: unknown) => [...tagRuleKeys.all, 'test', draft] as const,
  /**
   * A category rule's review: outside `all`, so a write's invalidation doesn't ask an open review
   * again (its dialog shuts on the assign's answer); it keeps nothing, and is asked afresh when opened.
   */
  review: (uuid: string) => ['tagRuleReview', uuid] as const,
};

export const importKeys = {
  all: ['imports'] as const,
  list: () => [...importKeys.all, 'list'] as const,
  detail: (id: string | number) => [...importKeys.all, 'detail', id] as const,
  templates: () => [...importKeys.all, 'templates'] as const,
  /** The organization's bank accounts through SimpleFin (a live call): asked for on demand. */
  bankAccounts: () => [...importKeys.all, 'bankAccounts'] as const,
};

export const dashboardKeys = {
  all: ['dashboard'] as const,
  netWorth: (params: Record<string, unknown>) => [...dashboardKeys.all, 'netWorth', params] as const,
};

export const goalKeys = {
  all: ['goals'] as const,
  list: () => [...goalKeys.all, 'list'] as const,
  detail: (uuid: string) => [...goalKeys.all, 'detail', uuid] as const,
};

export const loanKeys = {
  all: ['loans'] as const,
  list: () => [...loanKeys.all, 'list'] as const,
  detail: (uuid: string) => [...loanKeys.all, 'detail', uuid] as const,
  payments: (uuid: string, limit: number) => [...loanKeys.detail(uuid), 'payments', limit] as const,
  payoffOrder: (extraMonthly: number) => [...loanKeys.all, 'payoffOrder', extraMonthly] as const,
};

export const storeOrderKeys = {
  all: ['storeOrders'] as const,
  stores: () => [...storeOrderKeys.all, 'stores'] as const,
  cards: () => [...storeOrderKeys.all, 'cards'] as const,
  list: (filters: Record<string, unknown>) => [...storeOrderKeys.all, 'list', filters] as const,
  missing: (filters: Record<string, unknown>) => [...storeOrderKeys.all, 'missing', filters] as const,
  detail: (uuid: string) => [...storeOrderKeys.all, 'detail', uuid] as const,
  ofTransaction: (uuid: string) => [...storeOrderKeys.all, 'transaction', uuid] as const,
  candidates: (chargeUuid: string) => [...storeOrderKeys.all, 'candidates', chargeUuid] as const,
};

export const netWorthKeys = {
  all: ['netWorth'] as const,
};

export const reportKeys = {
  all: ['reports'] as const,
  sankey: (rootUuid: string | undefined, params: Record<string, unknown>) =>
    [...reportKeys.all, 'sankey', rootUuid ?? null, params] as const,
  moneyFlow: (params: Record<string, unknown> | null) => [...reportKeys.all, 'money-flow', params] as const,
  monthlyStatement: (periodUuid: string | undefined) => [...reportKeys.all, 'monthly-statement', periodUuid ?? null] as const,
  spendingByMerchant: (params: Record<string, unknown>) => [...reportKeys.all, 'spending-by-merchant', params] as const,
  envelopeBalances: (periodUuid: string | undefined, periods: number) => [...reportKeys.all, 'envelope-balances', periodUuid ?? null, periods] as const,
  reimbursable: (params: Record<string, unknown>) => [...reportKeys.all, 'reimbursable', params] as const,
};

export const settingsKeys = {
  all: ['settings'] as const,
};

export const investmentKeys = {
  all: ['investments'] as const,
  securities: (includeInactive: boolean) => [...investmentKeys.all, 'securities', includeInactive] as const,
  securitiesPaginated: (params: Record<string, unknown>) => [...investmentKeys.all, 'securitiesPaginated', params] as const,
  unusedPassThrough: () => [...investmentKeys.all, 'unusedPassThrough'] as const,
  holdings: (account: string | undefined) => [...investmentKeys.all, 'holdings', account ?? null] as const,
  costBasisMethods: (account: string) => [...investmentKeys.all, 'costBasisMethods', account] as const,
  /** An account's allocation: under investments, so a buy, a sale or a price refreshes it. */
  accountAllocation: (account: string) => [...investmentKeys.all, 'accountAllocation', account] as const,
  overview: () => [...investmentKeys.all, 'overview'] as const,
  lots: (securityUuid: string, account: string | undefined) =>
    [...investmentKeys.all, 'lots', securityUuid, account ?? null] as const,
  realized: (account: string | undefined) => [...investmentKeys.all, 'realized', account ?? null] as const,
  lookthrough: (dimension: string, account: string | undefined) =>
    [...investmentKeys.all, 'lookthrough', dimension, account ?? null] as const,
  costOfOwnership: (account: string | undefined) => [...investmentKeys.all, 'coo', account ?? null] as const,
  fees: (account: string | undefined) => [...investmentKeys.all, 'fees', account ?? null] as const,
  /** The dividends of a tax year: under investments, so a dividend, an import or a security's change refreshes it. */
  dividendYear: (year: number) => [...investmentKeys.all, 'dividendYear', year] as const,
  activityTypes: () => [...investmentKeys.all, 'activityTypes'] as const,
  activityReport: () => [...investmentKeys.all, 'activityReport'] as const,
  washSales: () => [...investmentKeys.all, 'washSales'] as const,
  freshness: () => [...investmentKeys.all, 'freshness'] as const,
  composition: (securityUuid: string) => [...investmentKeys.all, 'composition', securityUuid] as const,
  underlyingHoldings: (securityUuid: string) => [...investmentKeys.all, 'underlyingHoldings', securityUuid] as const,
  underlyingExposure: (account: string | undefined) => [...investmentKeys.all, 'underlyingExposure', account ?? null] as const,
  events: (filters: Record<string, unknown>) => [...investmentKeys.all, 'events', filters] as const,
};

export const userKeys = {
  all: ['users'] as const,
  list: () => [...userKeys.all, 'list'] as const,
};

// Multi-tenant management. `tenantKeys.mine` backs the AuthContext membership
// query (switcher + role gating); switching ledgers resets every other query
// (resetLedgerData in invalidation.ts).
export const tenantKeys = {
  all: ['tenants'] as const,
  mine: () => [...tenantKeys.all, 'mine'] as const,
  current: () => [...tenantKeys.all, 'current'] as const,
  members: () => [...tenantKeys.all, 'members'] as const,
  memberCandidates: () => [...tenantKeys.all, 'memberCandidates'] as const,
};

/** Agent Chat, and the ledger's agents. */
export const chatKeys = {
  all: ['chat'] as const,
  lists: () => [...chatKeys.all, 'list'] as const,
  list: (params: object) => [...chatKeys.lists(), params] as const,
  detail: (uuid: string) => [...chatKeys.all, 'conversation', uuid] as const,
  counts: () => [...chatKeys.all, 'counts'] as const,
  directory: () => [...chatKeys.all, 'people'] as const,
  allRuns: () => [...chatKeys.all, 'runs'] as const,
  runs: (params: object) => [...chatKeys.allRuns(), 'list', params] as const,
  run: (uuid: string) => [...chatKeys.allRuns(), 'run', uuid] as const,
  allLinked: () => [...chatKeys.all, 'linked'] as const,
  linked: (type: string) => [...chatKeys.allLinked(), type] as const,
  agents: () => [...chatKeys.all, 'agents'] as const,
};

export const organizationKeys = {
  all: ['organizations'] as const,
  list: () => [...organizationKeys.all, 'list'] as const,
  detail: (uuid: string) => [...organizationKeys.all, 'detail', uuid] as const,
  members: (uuid: string) => [...organizationKeys.all, 'members', uuid] as const,
  invitations: (uuid: string) => [...organizationKeys.all, 'invitations', uuid] as const,
  simplefin: (uuid: string) => [...organizationKeys.all, 'simplefin', uuid] as const,
  priceSync: (uuid: string) => [...organizationKeys.all, 'priceSync', uuid] as const,
  priceSyncRuns: (uuid: string) => [...organizationKeys.all, 'priceSyncRuns', uuid] as const,
};

/**
 * Retirement planning. A plan's model is the engine's input for that plan (a scenario merged
 * over the base), so any write to a plan, its rows, the household's people or an account's
 * retirement facts invalidates `retirementKeys.all`: every model reads them.
 */
export const retirementKeys = {
  all: ['retirement'] as const,
  people: () => [...retirementKeys.all, 'people'] as const,
  plans: () => [...retirementKeys.all, 'plans'] as const,
  /** Every plan's model: what a change elsewhere (transactions, accounts, budget items, categories) moves. */
  models: () => [...retirementKeys.all, 'model'] as const,
  model: (planUuid: string) => [...retirementKeys.models(), planUuid] as const,
  cashFlows: (planUuid: string) => [...retirementKeys.all, 'cashFlows', planUuid] as const,
  statement: (personUuid: string) => [...retirementKeys.all, 'statement', personUuid] as const,
};

/**
 * Paychecks, their employers, the paycheck category tree and the employers' category rules. A
 * paycheck write invalidates `paycheckKeys.all` (lists, details, the summary, the employers'
 * counts and the tree's line counts all read it); an employer, category or rule write does too,
 * since paychecks show their names.
 */
export const paycheckKeys = {
  all: ['paychecks'] as const,
  lists: () => [...paycheckKeys.all, 'list'] as const,
  list: (params: Record<string, unknown>) => [...paycheckKeys.lists(), params] as const,
  detail: (uuid: string) => [...paycheckKeys.all, 'detail', uuid] as const,
  latest: (person: string, employer: string) => [...paycheckKeys.all, 'latest', person, employer] as const,
  summary: (params: Record<string, unknown>) => [...paycheckKeys.all, 'summary', params] as const,
  employers: (includeArchived: boolean) => [...paycheckKeys.all, 'employers', { includeArchived }] as const,
  categories: () => [...paycheckKeys.all, 'categories'] as const,
  rules: (employer: string) => [...paycheckKeys.all, 'rules', employer] as const,
};

/**
 * W-2s and their documents. A W-2 write invalidates `w2Keys.all` and the employers (under
 * `paycheckKeys`), whose `w2_count` it changes; an employer write invalidates these too, since a
 * W-2 shows its employer's name and EIN.
 */
export const w2Keys = {
  all: ['w2s'] as const,
  lists: () => [...w2Keys.all, 'list'] as const,
  list: (params: Record<string, unknown>) => [...w2Keys.lists(), params] as const,
  summaries: () => [...w2Keys.all, 'summary'] as const,
  summary: (params: Record<string, unknown>) => [...w2Keys.summaries(), params] as const,
  detail: (uuid: string) => [...w2Keys.all, 'detail', uuid] as const,
};

/** Stock grants and their vests: the list has every vest, so any write of one invalidates them all. */
export const stockGrantKeys = {
  all: ['stock-grants'] as const,
  list: () => [...stockGrantKeys.all, 'list'] as const,
  detail: (uuid: string) => [...stockGrantKeys.all, 'detail', uuid] as const,
  vest: (uuid: string) => [...stockGrantKeys.all, 'vest', uuid] as const,
};

/** Tax filings: the years, one year, and the transactions its payments may be. A write names the year in the third place. */
export const taxFilingKeys = {
  all: ['tax-filings'] as const,
  list: () => [...taxFilingKeys.all, 'list'] as const,
  detail: (uuid: string) => [...taxFilingKeys.all, 'detail', uuid] as const,
  candidates: (uuid: string) => [...taxFilingKeys.all, 'candidates', uuid] as const,
};

/**
 * Pay years: each person's tax year, its comparison of the W-2s with the paystubs, and whether it
 * is closed (the paycheck and W-2 pages read that for their locks). A close or a reopen
 * invalidates these and the paycheck and W-2 lists; a write that moves the figures (a paycheck, a
 * W-2, an employer, a paycheck category) invalidates these, and so does a write refused because
 * its year was closed meanwhile (PAY_YEAR_CLOSED), so the pages show the lock.
 */
export const payYearKeys = {
  all: ['payYears'] as const,
  lists: () => [...payYearKeys.all, 'list'] as const,
  list: (params: Record<string, unknown>) => [...payYearKeys.lists(), params] as const,
  detail: (personUuid: string, year: number) => [...payYearKeys.all, 'detail', personUuid, year] as const,
};

/**
 * The documents library: its folders, its lists, and each record's documents. A document write
 * invalidates `documentKeys.all` and every record list of documents (invalidateDocuments).
 */
export const documentKeys = {
  all: ['documents'] as const,
  folders: (record?: { kind: string; uuid: string }) => [...documentKeys.all, 'folders', ...(record ? [record.kind, record.uuid] : [])] as const,
  lists: () => [...documentKeys.all, 'list'] as const,
  list: (params: Record<string, unknown>) => [...documentKeys.lists(), params] as const,
  records: (kind: string) => [...documentKeys.all, 'record', kind] as const,
  record: (kind: string, uuid: string) => [...documentKeys.records(kind), uuid] as const,
};
