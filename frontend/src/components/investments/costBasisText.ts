import { COST_BASIS_METHODS, type CostBasisMethod, type CostBasisMethods } from '@nuggets/shared';

/** Each method as the account's pages name it: what it is, then a line on what it sells. */
export const METHOD_CHOICES: Record<CostBasisMethod, { label: string; hint: string }> = {
  fifo: { label: 'First in, first out (FIFO)', hint: 'Sells your oldest shares first.' },
  lifo: { label: 'Last in, first out (LIFO)', hint: 'Sells your newest shares first.' },
  hifo: { label: 'Highest cost first (HIFO)', hint: 'Sells the costliest shares first: usually the smallest taxable gain.' },
  specific_id: { label: 'Specific lots', hint: 'You pick the lots at each sale.' },
  average_cost: { label: 'Average cost', hint: 'One average cost for every share. Funds only.' },
};

/** The methods in the order the choices list them. */
export const METHOD_ORDER: readonly CostBasisMethod[] = COST_BASIS_METHODS;

export const methodLabel = (method: CostBasisMethod): string => METHOD_CHOICES[method].label;

/** The method a sale of the security in the account uses: its own (an override) or the account's. */
export function effectiveMethod(methods: Pick<CostBasisMethods, 'method' | 'securities'>, securityUuid: string): { method: CostBasisMethod; own: boolean; dripEnabled: boolean | null } {
  const own = methods.securities.find((s) => s.security_uuid === securityUuid);
  return own ? { method: own.method, own: true, dripEnabled: own.drip_enabled } : { method: methods.method, own: false, dripEnabled: null };
}

/** "a traditional", "an HSA": an account by its tax treatment, after "in". */
export const untaxedAccountPhrase = (treatment: string): string =>
  ({ traditional: 'a traditional', roth: 'a Roth', hsa: 'an HSA', '529': 'a 529', pension: 'a pension', mixed: 'a mixed' } as Record<string, string>)[treatment] ?? 'this';
