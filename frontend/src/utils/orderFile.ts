import { STORE_ORDERS_IMPORT_MAX, storeCreateSchema, storeOrderInput, type StoreOrderInput } from '@nuggets/shared';

/** What an orders file holds, its orders as the server takes them: the fields it knows, each checked as it checks it. */
export interface OrderFile {
  /** The store's name, when the file says it. */
  store: string | null;
  /** The store's link to an order, for a store made from the file. */
  orderLink: string | null;
  orders: StoreOrderInput[];
  items: number;
  charges: number;
}

/** The most one request carries, in bytes: under the server's 1 MB. */
const BATCH_BYTES = 400_000;
const PROBLEMS_SHOWN = 5;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
/** Whether a text in `value` has a null character, which the database can't hold. */
const hasNull = (value: unknown): boolean =>
  typeof value === 'string' ? value.includes('\0') : typeof value === 'object' && value !== null && Object.values(value).some(hasNull);

/**
 * An orders file read: `{ "store": "…", "orders": [ … ] }`, or the list of orders alone. The orders
 * have the fields an agent's import has (`storeOrderInput`). A file with an order that can't be read
 * is refused whole, saying which. What only the server can tell (a person it doesn't know) stops the
 * import there.
 */
export function readOrderFile(text: string): { file: OrderFile; problems: null } | { file: null; problems: string[] } {
  const refuse = (...problems: string[]) => ({ file: null, problems });
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return refuse('This isn’t a JSON file.');
  }
  const whole = isRecord(content) ? content : { orders: content };
  const orders = whole.orders;
  if (!Array.isArray(orders) || orders.length === 0) return refuse('The file has no orders: it needs a list of them under “orders”.');

  const problems: string[] = [];
  const store = textOf(whole.store);
  const orderLink = textOf(whole.order_link);
  const made = storeCreateSchema.safeParse({ name: store ?? 'Store', order_link: orderLink });
  if (hasNull([store, orderLink])) problems.push('The store: it has a character that can’t be saved (a null).');
  if (!made.success) problems.push(`The store: ${made.error.issues[0]?.message ?? 'not readable'}`);
  const read: StoreOrderInput[] = [];
  const numbers = new Set<string>();
  let items = 0;
  let charges = 0;
  for (const [index, order] of orders.entries()) {
    const checked = storeOrderInput.safeParse(order);
    const number = isRecord(order) ? textOf(order.order_number) : null;
    const name = number === null ? `Order ${index + 1} of the file` : `Order ${number}`;
    if (!checked.success) {
      const issue = checked.error.issues[0];
      const where = issue?.path.join('.');
      problems.push(`${name}: ${where ? `${where}: ` : ''}${issue?.message ?? 'not readable'}`);
      continue;
    }
    const { data } = checked;
    if (numbers.has(data.order_number)) problems.push(`${name} is in the file twice.`);
    if (hasNull(data)) problems.push(`${name} has a character that can’t be saved (a null).`);
    numbers.add(data.order_number);
    read.push(data);
    items += data.items?.length ?? 0;
    charges += data.charges?.length ?? 0;
  }
  if (problems.length > PROBLEMS_SHOWN) return refuse(...problems.slice(0, PROBLEMS_SHOWN), `…and ${problems.length - PROBLEMS_SHOWN} more.`);
  if (problems.length > 0) return refuse(...problems);
  return { file: { store, orderLink, orders: read, items, charges }, problems: null };
}

/** The orders in the batches they are sent in: as many as one import takes, and no more text than one request carries. */
export function orderBatches<T>(orders: readonly T[]): T[][] {
  const batches: T[][] = [];
  let batch: T[] = [];
  const encoder = new TextEncoder();
  let size = 0;
  for (const order of orders) {
    const bytes = encoder.encode(JSON.stringify(order)).length;
    if (batch.length > 0 && (batch.length === STORE_ORDERS_IMPORT_MAX || size + bytes > BATCH_BYTES)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(order);
    size += bytes;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}
