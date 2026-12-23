import { z } from 'zod';

/**
 * The words of the retired annotations table: the notes agents and people left on a record before
 * Agent Chat (conversations.ts), where its threads are now. Nothing writes it; it goes with the
 * table in a later release.
 */

/** The record types a note was on. */
export const annotationSubjectType = z.enum([
  'transaction',
  'account',
  'merchant',
  'security',
  'budget_item',
  'budget_period_item',
  'category',
  'tag',
]);

/** What an entry represents. */
export const annotationKind = z.enum([
  'reasoning',
  'question',
  'answer',
  'observation',
  'decision',
  'flag',
  'correction',
  'note',
]);

/** Who authored an entry. `author_user_id` is audit-only. */
export const annotationAuthorKind = z.enum(['agent', 'user', 'system']);

/** Thread lifecycle (root rows only). */
export const annotationStatus = z.enum(['open', 'answered', 'resolved', 'dismissed', 'acknowledged']);

/** Banner severity (root rows only). */
export const annotationSeverity = z.enum(['info', 'question', 'warning', 'action_required']);

/** Human verdict on an agent entry (drives the learning loop). */
export const annotationFeedback = z.enum(['correct', 'incorrect']);

/** Whether the agent has folded an `incorrect` verdict back into its instructions. */
export const annotationLearningStatus = z.enum(['pending', 'applied', 'ignored']);
