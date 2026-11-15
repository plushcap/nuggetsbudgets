import {
  ANNOTATION_KIND_LABELS,
  ANNOTATION_STATUS_LABELS,
  REVIEW_STATUS_LABELS,
  annotationAuthorKind,
  annotationSeverity,
  annotationStatus,
  transactionReviewStatus,
  vocabularyLabel,
} from '@nuggets/shared';
import type { AnnotationThread } from '../../services/api/annotations';
import { formatInstantDate } from '../../utils/dateUtils';
import type { StatusTone } from '../displayTones';

/**
 * How the Agent activity page words a thread: who wrote it, what its status and its
 * transaction's review state read as, and how sure the agent said it was.
 */

/** Who wrote an entry: the agent's own name, "System", or the member's first name. */
export const authorName = (entry: { author_kind: string; agent_name: string | null; author_first_name: string | null }): string => {
  if (entry.author_kind === annotationAuthorKind.enum.agent) return entry.agent_name || 'Agent';
  if (entry.author_kind === annotationAuthorKind.enum.system) return 'System';
  return entry.author_first_name || 'A member';
};

/** An entry's kind as a word ("Question"); a value from before the list stays as it is. */
export const kindLabel = (kind: string): string => vocabularyLabel(ANNOTATION_KIND_LABELS, kind);

/** A thread's status as the page says it: an open one is waiting for someone. */
export const statusLabel = (status: string): string =>
  status === annotationStatus.enum.open ? 'Waiting' : vocabularyLabel(ANNOTATION_STATUS_LABELS, status);

const STATUS_TONES: Record<string, StatusTone> = {
  open: 'amber',
  answered: 'green',
  resolved: 'green',
  acknowledged: 'gray',
  dismissed: 'gray',
};

export const statusWordTone = (status: string): StatusTone => STATUS_TONES[status] ?? 'gray';

const REVIEW_TONES: Record<string, StatusTone> = {
  [transactionReviewStatus.enum.reviewed]: 'green',
  [transactionReviewStatus.enum['needs review']]: 'amber',
  [transactionReviewStatus.enum.flagged]: 'red',
};

/** The subject transaction's review state, in sentence case, and its colour. */
export const reviewState = (status: string): { label: string; tone: StatusTone } => {
  const label = vocabularyLabel(REVIEW_STATUS_LABELS, status);
  return { label: label.charAt(0) + label.slice(1).toLowerCase(), tone: REVIEW_TONES[status] ?? 'gray' };
};

/** What a thread asks of the household, when it asks anything: its severity, else that it wants a banner. */
export const attention = (thread: Pick<AnnotationThread, 'severity' | 'notify'>): { label: string; tone: StatusTone } | null => {
  if (thread.severity === annotationSeverity.enum.action_required) return { label: 'Action required', tone: 'red' };
  if (thread.severity === annotationSeverity.enum.warning) return { label: 'Warning', tone: 'amber' };
  if (thread.notify) return { label: 'Needs attention', tone: 'amber' };
  return null;
};

/**
 * From this confidence up, the agent calls itself sure: the floor the app's own matcher gives
 * a rule match (BudgetItemMatcher: 0.90 for a description rule, 0.98 for a merchant's).
 */
export const HIGH_CONFIDENCE = 0.9;
/** Under this it is a guess: the matcher's history-based matches start at 0.5 and an unsure agent asks. */
const MEDIUM_CONFIDENCE = 0.6;

/**
 * How sure the agent said it was: the `confidence` (0 to 1) it wrote into the entry's `meta`,
 * which the agent tools ask for. Null when it wrote none, or wrote something else there.
 */
export function threadConfidence(meta: unknown): number | null {
  if (typeof meta !== 'object' || meta === null) return null;
  const value = (meta as { confidence?: unknown }).confidence;
  return typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
}

/** A confidence as the card says it: "High confidence · 92%". */
export function confidenceWord(confidence: number): { label: string; tone: StatusTone } {
  const percent = `${Math.round(confidence * 100)}%`;
  if (confidence >= HIGH_CONFIDENCE) return { label: `High confidence · ${percent}`, tone: 'green' };
  if (confidence >= MEDIUM_CONFIDENCE) return { label: `Medium confidence · ${percent}`, tone: 'amber' };
  return { label: `Low confidence · ${percent}`, tone: 'amber' };
}

/** The day an entry was written ("Nov 12, 2026"). */
export const entryDay = (createdAt: string): string =>
  formatInstantDate(createdAt, undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** The day and time an entry was written, for a reply and for a card's date on hover. */
export const entryMoment = (createdAt: string): string =>
  formatInstantDate(createdAt, undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** A subject type as words ("budget_item" is "Budget item"). */
export const subjectTypeLabel = (subjectType: string): string => {
  const words = subjectType.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
