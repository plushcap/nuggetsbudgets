import { errorCode, errorResponseData } from './errors';

/**
 * What a refused budget item says when the request filed both sides of one savings move (409
 * SAVINGS_MOVE_ONE_SIDE, both of its uuids among `uuids`): the server's own words are about a
 * side whose other side was filed before, which isn't what happened. Null for any other error.
 */
export function bothSidesRefusal(error: unknown, uuids: readonly string[]): string | null {
  if (errorCode(error) !== 'SAVINGS_MOVE_ONE_SIDE') return null;
  const body = errorResponseData(error);
  const sides = [body?.transaction_uuid, body?.other_transaction_uuid];
  if (!sides.every((uuid) => typeof uuid === 'string' && uuids.includes(uuid))) return null;
  return 'Both sides of a savings move are among these transactions, and only one side counts in the budget. Leave one side out, or give it its budget item on its own page.';
}

/**
 * What a transaction's page says when a savings move's side was refused a Transfer line (400
 * SAVINGS_MOVE_ITEM_KIND): this side given one, or the pair made a savings move while a side has
 * one (`transaction_uuid` names the side filed under it, `uuid` is the page's). A savings move
 * counts in the budget by its filed side's actual, which a Transfer line's never adds to a total.
 * Null for any other error.
 */
export function savingsMoveItemKindRefusal(error: unknown, uuid: string): string | null {
  if (errorCode(error) !== 'SAVINGS_MOVE_ITEM_KIND') return null;
  const filed = errorResponseData(error)?.transaction_uuid;
  if (typeof filed === 'string' && filed !== uuid) {
    return 'The other side of this pair is filed under a transfer line, which counts in none of the budget’s totals, so the pair can’t be a savings move. Choose an income or an expense line for that side, or none, first.';
  }
  return 'A savings move counts in the budget under an income or an expense line. A transfer line counts in none of its totals: choose another budget item, or none.';
}
