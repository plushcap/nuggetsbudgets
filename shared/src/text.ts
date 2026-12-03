/**
 * Small text helpers the pages, the server's messages and the MCP tools share. Each keeps one way
 * of writing a count or a list, so two places never say the same thing differently.
 */

/** "1 item", "3 items", "1234 items": the count as plain digits, never grouped. */
export const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * "1 item", "1,234 items": the count grouped as `locale` writes numbers (the reader's own when
 * undefined, as `toLocaleString()` does).
 */
export const counted = (count: number, one: string, many: string, locale?: string): string =>
  `${count.toLocaleString(locale)} ${count === 1 ? one : many}`;

/** "A", "A and B", "A, B and C" ("or" in place of "and" when given). Empty for no names. */
export const joinNames = (names: readonly string[], word = 'and'): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${word} ${names[names.length - 1]}`;

/** The word with its first letter a capital: "pending" → "Pending"; empty stays empty. */
export const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);
