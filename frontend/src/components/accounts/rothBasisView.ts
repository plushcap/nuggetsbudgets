import type { BasisEntry, BasisRule, RetirementBasisAnswer } from '@nuggets/shared';
import { centsOf } from '../../utils/currency';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { BASIS_KIND_LABEL, BASIS_RULE_SOURCE_LABEL } from './rothBasisWords';

/**
 * What the Roth basis tab shows, as pure functions of the basis answer: the summary, the layers
 * with their five-year dates, the Roth entries (the opening basis as one row), the rules in words
 * and the untagged deposits. The tab only lays them out.
 */

/** A conversion is free of the 10% from January 1 of the fifth tax year after its own (its year the first). */
export const CONVERSION_FREE_YEARS = 5;
/** Earnings are qualified five tax years after the first Roth contribution's. */
export const QUALIFIED_YEARS = 5;

const money = (cents: number): string => ledgerMoney(cents / 100);

export interface RothSummary {
  rothBalanceCents: number | null;
  /** How the Roth balance is read: the whole account, or a mixed account's share of its balance. */
  rothBalanceNote: string;
  basisCents: number;
  /** The Roth balance less the basis, below 0 when the basis is more (shown red); null without a balance. */
  impliedEarningsCents: number | null;
  untaggedCount: number;
  untaggedCents: number;
  basisOverBalanceCents: number;
}

export function rothSummary(basis: RetirementBasisAnswer, accountBalanceCents: number | null): RothSummary {
  const { layers } = basis;
  const share =
    basis.account.tax_treatment === 'mixed' && accountBalanceCents !== null && accountBalanceCents !== 0 && layers.roth_balance_cents !== null
      ? `${Number(((layers.roth_balance_cents / accountBalanceCents) * 100).toFixed(2))}% of ${money(accountBalanceCents)}`
      : basis.account.tax_treatment === 'mixed'
        ? 'The Roth share of the balance'
        : 'The whole account';
  return {
    rothBalanceCents: layers.roth_balance_cents,
    rothBalanceNote: share,
    basisCents: layers.basis_cents,
    impliedEarningsCents: layers.roth_balance_cents === null ? null : layers.roth_balance_cents - layers.basis_cents,
    untaggedCount: layers.untagged.count,
    untaggedCents: layers.untagged.cents,
    basisOverBalanceCents: layers.basis_over_balance_cents,
  };
}

/** Whether nothing of the Roth money is recorded yet: the tab's empty state. */
export const nothingRecorded = (basis: RetirementBasisAnswer): boolean => !basis.layers.opening_recorded && basis.entries.every((e) => e.source !== 'roth');

/** Whether there are entries but no opening basis or first Roth year: the plan doesn't use them until one is set. */
export const unusedByPlan = (basis: RetirementBasisAnswer): boolean => !basis.layers.opening_recorded && !nothingRecorded(basis);

/** The entries that need a look, in words: "1 entry no longer fits its transaction; 2 ask you to confirm their tax year". */
export function reviewText(basis: RetirementBasisAnswer): string | null {
  const { stale, to_confirm: toConfirm } = basis.layers;
  const parts = [
    ...(stale > 0 ? [`${stale} ${stale === 1 ? 'transaction’s entries no longer fit it' : 'transactions’ entries no longer fit them'} (its amount changed since), so ${stale === 1 ? 'they don’t' : 'they don’t'} count until fixed`] : []),
    ...(toConfirm > 0 ? [`${toConfirm} ${toConfirm === 1 ? 'entry asks' : 'entries ask'} you to confirm ${toConfirm === 1 ? 'its' : 'their'} tax year or split`] : []),
  ];
  return parts.length === 0 ? null : `${parts.join('; ')}.`;
}

export type LayerTone = 'free' | 'waiting' | 'note';
export interface LayerRow {
  key: string;
  label: string;
  cents: number;
  status: string;
  tone: LayerTone;
  /** The earnings row, set apart. */
  earnings?: boolean;
}

/** The layers, as the tab lists them: contributions, each conversion with its five-year date, then earnings. */
export function layerRows(basis: RetirementBasisAnswer, todayYear: number): LayerRow[] {
  const { layers } = basis;
  const years = layers.contribution_years;
  const rows: LayerRow[] = [
    {
      key: 'contributions',
      label: years ? `Contributions (${years.first === years.last ? years.first : `${years.first}–${years.last}`})` : 'Contributions',
      cents: layers.contributions_cents,
      status: 'Can come out any time, tax-free',
      tone: 'free',
    },
  ];
  for (const conversion of layers.conversions) {
    const freeYear = conversion.tax_year + CONVERSION_FREE_YEARS;
    rows.push({
      key: `conversion-${conversion.tax_year}`,
      label: `Conversion · ${conversion.tax_year}`,
      cents: conversion.cents,
      status: freeYear <= todayYear ? `Free of the 10% since Jan 1, ${freeYear}` : `Free of the 10% from Jan 1, ${freeYear}`,
      tone: freeYear <= todayYear ? 'free' : 'waiting',
    });
  }
  const first = layers.first_tax_year;
  rows.push({
    key: 'earnings',
    label: 'Earnings',
    cents: Math.max(0, layers.earnings_cents ?? 0),
    status:
      first === null
        ? 'No first Roth year recorded: the five-year clock is unknown'
        : `First Roth year ${first}: tax-free after 59½ (five years ${first + QUALIFIED_YEARS <= todayYear ? 'met in' : 'from'} ${first + QUALIFIED_YEARS})`,
    tone: 'note',
    earnings: true,
  });
  return rows;
}

export interface EntryRow {
  key: string;
  date: string;
  kind: string;
  taxYear: number | null;
  cents: number;
  from: string;
  /** The transaction it describes, to open; null for one with none. */
  transactionUuid: string | null;
  /** An entry with no transaction that isn't the opening basis (a conversion recorded here): it can be removed. */
  removableUuids: string[];
  /** Its transaction changed since (amount or sign): it doesn't count until it's fixed, on the transaction's Tax source. */
  stale: boolean;
  /** A rule (or the plan's split) asks to confirm it: the entry's uuid, to confirm; null otherwise. */
  confirmUuid: string | null;
}

/** Which entries the tab lists: the Roth basis's, or those that need a look (stale, or to confirm), of any source. */
export type EntryFilter = 'roth' | 'review';

/** Where an entry came from, in words. */
function fromOf(entry: BasisEntry, workplace: boolean): string {
  if (entry.origin === 'rule') return entry.rule_name ? `Rule: ${entry.rule_name}` : 'Rule';
  if (entry.origin === 'default_split') return workplace ? 'Payroll split' : 'Plan split';
  if (!entry.transaction_uuid) return entry.notes ? `Typed: ${entry.notes}` : 'Typed';
  return entry.origin === 'agent' ? 'Tagged by an agent' : 'Tagged deposit';
}

/**
 * The Roth entries, newest first (the pre-tax and employer money of a workplace plan isn't Roth
 * basis), with the opening basis as one row that says what it is made of.
 */
export function entryRows(basis: RetirementBasisAnswer, filter: EntryFilter = 'roth'): EntryRow[] {
  const workplace = basis.account.workplace;
  const review = filter === 'review';
  const opening = review ? [] : basis.entries.filter((e) => e.opening && e.source === 'roth');
  const rows: EntryRow[] = basis.entries
    .filter((e) => (review ? e.stale || e.needs_confirmation : !e.opening && e.source === 'roth'))
    .map((e) => ({
      key: e.uuid,
      date: e.entry_date,
      kind: review && e.source !== 'roth' ? `${BASIS_KIND_LABEL[e.kind]} · ${BASIS_RULE_SOURCE_LABEL[e.source].toLowerCase()}` : e.kind === 'contribution' && workplace ? 'Roth deferral' : BASIS_KIND_LABEL[e.kind],
      taxYear: e.tax_year,
      cents: centsOf(e.amount),
      from: fromOf(e, workplace),
      transactionUuid: e.transaction_uuid,
      removableUuids:
        e.transaction_uuid || review
          ? []
          : [e.uuid, ...basis.entries.filter((o) => !o.transaction_uuid && !o.opening && o.kind === 'conversion' && o.source !== 'roth' && o.entry_date === e.entry_date && centsOf(o.amount) === -centsOf(e.amount)).map((o) => o.uuid)],
      stale: e.stale,
      confirmUuid: e.needs_confirmation && !e.stale ? e.uuid : null,
    }));
  if (opening.length > 0) {
    const contributions = opening.filter((e) => e.kind === 'opening').reduce((sum, e) => sum + centsOf(e.amount), 0);
    const conversions = opening.filter((e) => e.kind === 'conversion').sort((a, b) => a.tax_year - b.tax_year);
    const parts = [
      ...(contributions > 0 ? [`${money(contributions)} contributions`] : []),
      ...conversions.map((c) => `${c.tax_year} conversion ${money(centsOf(c.amount))}`),
    ];
    rows.push({
      key: 'opening',
      date: opening[0]?.entry_date ?? '',
      kind: 'Opening basis',
      taxYear: null,
      cents: opening.reduce((sum, e) => sum + centsOf(e.amount), 0),
      from: parts.length > 0 ? `Typed: ${parts.join(' + ')}` : 'Typed',
      transactionUuid: null,
      removableUuids: [],
      stale: false,
      confirmUuid: null,
    });
  }
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** A rule in words: "A transfer from Family Checking is a contribution", and what it does with the tax year. */
export function ruleSentence(rule: BasisRule): { sentence: string; detail: string } {
  const what = rule.result_source === 'plan_split' ? 'split by the plan' : rule.result_kind === 'contribution' ? `a ${rule.result_source === 'roth' ? '' : `${BASIS_RULE_SOURCE_LABEL[rule.result_source].toLowerCase()} `}contribution` : `a ${BASIS_KIND_LABEL[rule.result_kind].toLowerCase()}`;
  const subject =
    rule.counterpart_account_name !== null
      ? `A transfer ${rule.direction === 'in' ? 'from' : 'to'} ${rule.counterpart_account_name}`
      : rule.match_text !== null
        ? `${rule.direction === 'in' ? 'A deposit' : 'A withdrawal'} ${rule.match_method === 'regex' ? 'matching' : 'saying'} “${rule.match_text}”`
        : rule.direction === 'in'
          ? 'A deposit'
          : 'A withdrawal';
  const detail = [
    rule.tax_year_rule === 'ask_if_before_april_15' ? 'Jan 1–Apr 15 asks which tax year' : 'taxed in the year it arrives',
    ...(rule.is_active ? [] : ['off']),
  ].join(' · ');
  return { sentence: `${subject} is ${what}`, detail };
}

/** The untagged deposits' notice, in words: "Oct 2 ($750.00) and Nov 1 ($500.00), both from Family Checking." */
export function untaggedText(basis: RetirementBasisAnswer, formatDay: (day: string) => string): string {
  const shown = basis.untagged_transactions;
  if (shown.length === 0) return '';
  const items = shown.map((d) => `${formatDay(d.transaction_date)} (${money(centsOf(d.amount))})`);
  const list = items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  const more = basis.layers.untagged.count > shown.length ? `, and ${basis.layers.untagged.count - shown.length} more` : '';
  const sources = [...new Set(shown.map((d) => d.from_account_name))];
  const from = sources.length === 1 && sources[0] ? `, ${shown.length === 1 ? 'from' : shown.length === 2 ? 'both from' : 'all from'} ${sources[0]}` : '';
  return `${list}${more}${from}.`;
}
