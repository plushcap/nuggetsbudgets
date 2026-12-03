/**
 * Narrowing for caught values. A `catch` binding is `unknown`: anything can be thrown, so read
 * an Error's fields through these rather than typing the binding `any`.
 */

/** An Error's message, or the thrown value as a string. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The `code` a thrown value carries, when it is a string: a Postgres SQLSTATE (`'23505'`), a Node
 * system error (`'ENOENT'`, `'EXDEV'`), a mailer's (`'EAUTH'`), or one of the app's own.
 */
export function errorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  return typeof err.code === 'string' ? err.code : undefined;
}

/** The constraint a Postgres error names (pg's `DatabaseError.constraint`), if any. */
export function errorConstraint(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('constraint' in err)) return undefined;
  return typeof err.constraint === 'string' ? err.constraint : undefined;
}

/** The SQLSTATE of each kind of constraint a write can break (Postgres's class 23). */
const VIOLATIONS = {
  /** unique_violation: a unique key or index already has the value. */
  unique: '23505',
  /**
   * foreign_key_violation: the row a key points at isn't there (a delete committed while the
   * write waited for its key check), or a row being deleted is still pointed at.
   */
  foreignKey: '23503',
  /** check_violation: a CHECK constraint, or a trigger raising one by name. */
  check: '23514',
  /** restrict_violation: a delete of a row an ON DELETE RESTRICT key points at. */
  restrict: '23001',
} as const;

/** A kind of constraint {@link violates} tells apart. */
export type ConstraintKind = keyof typeof VIOLATIONS;

/**
 * Whether `err` is Postgres refusing a write on a constraint of `kind`: any one, or one of
 * `constraints` (a name, or names), by the name the error carries (pg's
 * `DatabaseError.constraint`). How a service turns a broken constraint into its refusal.
 */
export function violates(err: unknown, kind: ConstraintKind, constraints?: string | readonly string[]): boolean {
  if (errorCode(err) !== VIOLATIONS[kind]) return false;
  if (constraints === undefined) return true;
  const name = errorConstraint(err);
  return name !== undefined && (typeof constraints === 'string' ? name === constraints : constraints.includes(name));
}
