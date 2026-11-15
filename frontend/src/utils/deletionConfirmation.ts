/**
 * The typed confirmation of Data management's Delete transactions: the person types the word
 * and the count the preview found, as the page shows them ("DELETE 1,204"), before Delete
 * turns on. The server deletes only what that preview found (its selectionKey), so a count
 * that changed since is refused there too (409 PREVIEW_OUTDATED).
 */

/** What to type to delete `count` transactions: "DELETE" and the count with its thousands separators. */
export const typedConfirmationPhrase = (count: number): string => `DELETE ${count.toLocaleString('en-US')}`;

/**
 * Whether `typed` confirms deleting `count` transactions: exactly the phrase, capitals, one space
 * and every digit and separator, with only whitespace around it let go (a paste may carry a space or a tab).
 * Nothing confirms a deletion of none.
 */
export const confirmsDeletion = (typed: string, count: number): boolean =>
  count > 0 && typed.trim() === typedConfirmationPhrase(count);
