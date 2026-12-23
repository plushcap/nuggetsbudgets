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
export type AnnotationSubjectType = z.infer<typeof annotationSubjectType>;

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
export type AnnotationKind = z.infer<typeof annotationKind>;

/** Who authored an entry. `author_user_id` is audit-only. */
export const annotationAuthorKind = z.enum(['agent', 'user', 'system']);
export type AnnotationAuthorKind = z.infer<typeof annotationAuthorKind>;

/** Thread lifecycle (root rows only). */
export const annotationStatus = z.enum(['open', 'answered', 'resolved', 'dismissed', 'acknowledged']);
export type AnnotationStatus = z.infer<typeof annotationStatus>;

/** Banner severity (root rows only). */
export const annotationSeverity = z.enum(['info', 'question', 'warning', 'action_required']);
export type AnnotationSeverity = z.infer<typeof annotationSeverity>;

/** Human verdict on an agent entry (drives the learning loop). */
export const annotationFeedback = z.enum(['correct', 'incorrect']);
export type AnnotationFeedback = z.infer<typeof annotationFeedback>;

/** Whether the agent has folded an `incorrect` verdict back into its instructions. */
export const annotationLearningStatus = z.enum(['pending', 'applied', 'ignored']);
export type AnnotationLearningStatus = z.infer<typeof annotationLearningStatus>;
