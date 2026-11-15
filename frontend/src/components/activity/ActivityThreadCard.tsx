import React, { useId, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Button, Dialog, DropdownMenu, Flex, Link, Select, Text, TextArea } from '@radix-ui/themes';
import { Bot, Cog, User as UserIcon } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  ANNOTATION_KINDS,
  ANNOTATION_KIND_LABELS,
  annotationAuthorKind,
  annotationFeedback,
  annotationLearningStatus,
  annotationStatus,
  annotationSubjectType,
  type AnnotationKind,
} from '@nuggets/shared';
import { useAnnotationsQuery, useCreateAnnotationMutation, useUpdateAnnotationMutation } from '../../hooks/queries/annotations';
import type { Annotation, AnnotationThread, UpdateAnnotationInput } from '../../services/api/annotations';
import { apiErrorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import { oneOf } from '../../utils/vocabularyOptions';
import ActivityFeed, { FeedEntry } from '../ActivityFeed';
import FormActions from '../FormActions';
import { FormField } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';
import StatusDot from '../StatusDot';
import { TONE_TEXT } from '../displayTones';
import { CARD_PAD_X, LABEL_INK, cx, scaled } from '../templateStyles';
import {
  attention,
  authorName,
  confidenceWord,
  entryDay,
  entryMoment,
  kindLabel,
  reviewState,
  statusLabel,
  statusWordTone,
  subjectTypeLabel,
  threadConfidence,
} from './threadDisplay';

/** The reasons a dismissal offers in one tap; each goes to the agent as the reason it was wrong. */
const DISMISS_REASONS = ['Wrong budget item', 'Wrong person'] as const;

/** The kinds a person replies with, the commonest first: an answer moves a waiting thread on. */
const REPLY_KINDS: readonly AnnotationKind[] = ['answer', 'note', 'question', 'observation'];

/** The icon square before a thread: gold for the agent's, plain for a member's or the system's. */
const AUTHOR_TILE: Record<string, { className: string; icon: React.ReactNode }> = {
  [annotationAuthorKind.enum.agent]: { className: 'bg-[var(--amber-3)] text-[var(--amber-11)]', icon: <Bot size={18} /> },
  [annotationAuthorKind.enum.user]: { className: 'bg-[var(--gray-3)] text-[var(--gray-11)]', icon: <UserIcon size={18} /> },
  [annotationAuthorKind.enum.system]: { className: 'bg-[var(--gray-3)] text-[var(--gray-11)]', icon: <Cog size={18} /> },
};

/** A thread's root and the replies under it, oldest first, out of its record's whole timeline. */
function threadEntries(annotations: readonly Annotation[], rootUuid: string): { root: Annotation | undefined; replies: Annotation[] } {
  const inThread = new Set([rootUuid]);
  const replies: Annotation[] = [];
  // The timeline is oldest first, so a reply's parent has always been seen.
  for (const entry of annotations) {
    if (entry.parent_uuid && inThread.has(entry.parent_uuid)) {
      inThread.add(entry.uuid);
      replies.push(entry);
    }
  }
  return { root: annotations.find((entry) => entry.uuid === rootUuid), replies };
}

const feedKind = (authorKind: string): 'agent' | 'person' | 'system' =>
  authorKind === annotationAuthorKind.enum.agent ? 'agent' : authorKind === annotationAuthorKind.enum.system ? 'system' : 'person';

interface ReasonDialogProps {
  /** What the reason is for: dismissing the thread, or only telling the agent it was wrong. */
  mode: 'dismiss' | 'flag';
  busy: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}

/**
 * Asks why the agent was wrong, in the person's own words: the "other reason" of a dismissal,
 * and a flag. Mounted while it is open, so it starts empty each time and keeps what was typed
 * if the save fails.
 */
const ReasonDialog: React.FC<ReasonDialogProps> = ({ mode, busy, onClose, onSubmit }) => {
  const fieldId = useId();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const dismissing = mode === 'dismiss';
  const error = missing ? 'Say what it got wrong, in a few words.' : undefined;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const text = reason.trim();
    if (!text) {
      setMissing(true);
      return;
    }
    onSubmit(text);
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="460px">
        <Dialog.Title>{dismissing ? 'Dismiss and say why' : 'Flag as incorrect'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Your reason goes to the agent, which uses it to get the next one right.
        </Dialog.Description>
        <form onSubmit={submit} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="What did it get wrong?" htmlFor={fieldId} error={error}>
              <TextArea
                id={fieldId}
                size="3"
                rows={3}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissing(false);
                }}
                {...fieldErrorProps(fieldId, error)}
              />
            </FormField>
            <FormActions>
              <Button type="button" size="3" variant="soft" color="gray" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" size="3" loading={busy}>
                {dismissing ? 'Dismiss' : 'Flag incorrect'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

interface ThreadPanelProps {
  thread: AnnotationThread;
  /** Opens the reason dialog for a flag. */
  onFlag: () => void;
  /** Sends a change to the thread's root (a verdict). */
  onPatch: (updates: UpdateAnnotationInput, done: string, failed: string) => void;
  busy: boolean;
}

/** A thread opened under its card: the replies, the verdict on the agent's entry, and the reply box. */
const ThreadPanel: React.FC<ThreadPanelProps> = ({ thread, onFlag, onPatch, busy }) => {
  const replyId = useId();
  // A record's timeline is read by its uuid, which only a transaction's thread carries.
  const canLoad = thread.subject_type === annotationSubjectType.enum.transaction && !!thread.subject_uuid;
  const { data, isLoading, isError } = useAnnotationsQuery(thread.subject_type, thread.subject_uuid ?? undefined, canLoad);
  const createMutation = useCreateAnnotationMutation();
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<AnnotationKind>('answer');

  const { root, replies } = useMemo(() => threadEntries(data?.annotations ?? EMPTY_LIST, thread.uuid), [data, thread.uuid]);
  const isAgent = thread.author_kind === annotationAuthorKind.enum.agent;

  const send = () => {
    const text = body.trim();
    if (!text) return;
    createMutation.mutate(
      { parent_uuid: thread.uuid, kind, body: text },
      {
        onSuccess: () => {
          setBody('');
          setKind('answer');
          toast.success('Reply sent');
        },
        onError: (error) => toast.error(apiErrorMessage(error, 'Could not send your reply')),
      },
    );
  };

  return (
    <Flex direction="column" gap="4" mt="4" pt="4" pl={{ initial: '0', sm: scaled(52) }} className="border-t border-[var(--hairline-soft)]" data-thread-panel="">
      {canLoad && isLoading ? (
        <Text color="gray" className="note-text">Loading the thread…</Text>
      ) : canLoad && isError ? (
        <Text color="red" className="note-text">The replies didn’t load. You can still reply.</Text>
      ) : !canLoad && thread.reply_count > 0 ? (
        // Only a transaction's timeline can be read from here.
        <Text color="gray" className="note-text">The replies to this one can’t be shown here.</Text>
      ) : replies.length > 0 ? (
        <ActivityFeed label="Replies">
          {replies.map((reply) => (
            <FeedEntry
              key={reply.uuid}
              who={authorName(reply)}
              when={entryMoment(reply.created_at)}
              kind={feedKind(reply.author_kind)}
              meta={<Badge color="gray" size="1">{kindLabel(reply.kind)}</Badge>}
            >
              <span className="whitespace-pre-wrap">{reply.body}</span>
            </FeedEntry>
          ))}
        </ActivityFeed>
      ) : (
        <Text color="gray" className="note-text">No replies yet.</Text>
      )}

      {/* A verdict on the agent's entry is what it learns from. */}
      {isAgent && (
        <Flex align="center" gap="3" wrap="wrap" data-feedback="">
          {root?.feedback === annotationFeedback.enum.correct ? (
            <StatusDot tone="green">Confirmed correct</StatusDot>
          ) : root?.feedback === annotationFeedback.enum.incorrect ? (
            <Flex direction="column" gap="1">
              <StatusDot tone="red">Marked incorrect</StatusDot>
              {root.feedback_reason && <Text color="gray" className="note-text">Reason: {root.feedback_reason}</Text>}
              {root.learning_status === annotationLearningStatus.enum.pending && (
                <Text color="gray" className="note-text">The agent hasn’t taken this in yet.</Text>
              )}
              {root.learning_status === annotationLearningStatus.enum.applied && (
                <Text color="gray" className="note-text">The agent has learned from it.</Text>
              )}
            </Flex>
          ) : (
            <>
              <Text color="gray" className="note-text">Did the agent get this right?</Text>
              <Flex gap="2" wrap="wrap">
                <Button
                  type="button"
                  size="2"
                  variant="soft"
                  color="gray"
                  disabled={busy}
                  onClick={() => onPatch({ feedback: 'correct' }, 'Marked as correct', 'Could not save your verdict')}
                >
                  Looks good
                </Button>
                <Button type="button" size="2" variant="soft" color="gray" disabled={busy} onClick={onFlag}>
                  Flag incorrect
                </Button>
              </Flex>
            </>
          )}
        </Flex>
      )}

      <Flex direction="column" gap="2">
        <FormField label="Reply" htmlFor={replyId}>
          <TextArea
            id={replyId}
            size="2"
            rows={2}
            placeholder="Answer the question, or add a note…"
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </FormField>
        <Flex align="center" justify="between" gap="2" wrap="wrap">
          <Select.Root size="2" value={kind} onValueChange={(value) => setKind(oneOf(ANNOTATION_KINDS, value) ?? 'answer')}>
            <Select.Trigger aria-label="Reply type" />
            <Select.Content>
              {REPLY_KINDS.map((option) => (
                <Select.Item key={option} value={option}>{ANNOTATION_KIND_LABELS[option]}</Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          <Button type="button" size="2" onClick={send} disabled={!body.trim()} loading={createMutation.isPending}>
            Send reply
          </Button>
        </Flex>
      </Flex>
    </Flex>
  );
};

interface ActivityThreadCardProps {
  thread: AnnotationThread;
  /** Resolves the thread by hand (the page records it and counts it). */
  onResolve: (thread: AnnotationThread) => void;
  /** A resolve is running: the Resolve buttons wait. */
  resolving: boolean;
}

/**
 * One thread of the Agent activity page: who wrote it and what kind of entry it is, the
 * transaction it is about, when and where it was filed, and the entry itself as the reason.
 * A waiting thread can be dismissed (saying why teaches the agent), replied to or resolved; a
 * settled one says how it ended and can be reopened.
 */
const ActivityThreadCard: React.FC<ActivityThreadCardProps> = ({ thread, onResolve, resolving }) => {
  const titleId = useId();
  const panelId = useId();
  const updateMutation = useUpdateAnnotationMutation();
  const [threadOpen, setThreadOpen] = useState(false);
  const [reasonFor, setReasonFor] = useState<'dismiss' | 'flag' | null>(null);

  const waiting = thread.status === annotationStatus.enum.open;
  const isAgent = thread.author_kind === annotationAuthorKind.enum.agent;
  const isTransaction = thread.subject_type === annotationSubjectType.enum.transaction;
  const href = isTransaction && thread.subject_uuid ? `/transactions/${thread.subject_uuid}` : null;
  const title = thread.subject_label || subjectTypeLabel(thread.subject_type);
  const tile = AUTHOR_TILE[thread.author_kind] ?? AUTHOR_TILE[annotationAuthorKind.enum.user]!;
  const confidence = isAgent ? threadConfidence(thread.meta) : null;
  const sure = confidence === null ? null : confidenceWord(confidence);
  const asks = attention(thread);
  const review = thread.subject_review_status ? reviewState(thread.subject_review_status) : null;
  const busy = updateMutation.isPending;

  const patch = (updates: UpdateAnnotationInput, done: string, failed: string, after?: () => void) => {
    updateMutation.mutate(
      { uuid: thread.uuid, updates },
      {
        onSuccess: () => {
          toast.success(done);
          after?.();
        },
        onError: (error) => toast.error(apiErrorMessage(error, failed)),
      },
    );
  };

  /** Dismisses the thread; with a reason, the agent is told it was wrong and why. */
  const dismiss = (reason?: string) =>
    patch(
      reason ? { status: 'dismissed', feedback: 'incorrect', feedback_reason: reason } : { status: 'dismissed' },
      reason ? 'Dismissed, and the agent will be told why' : 'Dismissed',
      'Could not dismiss this activity',
      () => setReasonFor(null),
    );

  const submitReason = (reason: string) => {
    if (reasonFor === 'dismiss') dismiss(reason);
    else patch({ feedback: 'incorrect', feedback_reason: reason }, 'Flagged as incorrect', 'Could not save your verdict', () => setReasonFor(null));
  };

  const meta: React.ReactNode[] = [
    <span key="when" title={entryMoment(thread.created_at)}>{entryDay(thread.created_at)}</span>,
    authorName(thread),
  ];
  // A transaction's budget item, when the thread still has its transaction.
  if (href) meta.push(thread.subject_budget_item_name ?? 'No budget item');
  if (review) {
    meta.push(
      <Text key="review" weight="medium" className={cx('whitespace-nowrap', TONE_TEXT[review.tone])}>
        {review.label}
      </Text>,
    );
  }
  if (thread.reply_count > 0) meta.push(`${thread.reply_count} ${thread.reply_count === 1 ? 'reply' : 'replies'}`);

  const replyButton = (
    <Button type="button" size="2" variant="soft" color="gray" aria-expanded={threadOpen} aria-controls={panelId} onClick={() => setThreadOpen((open) => !open)}>
      Reply
    </Button>
  );

  return (
    <Box asChild px={CARD_PAD_X} py="18px" className="border-b border-[var(--hairline-soft)] last:border-b-0">
      <article aria-labelledby={titleId} data-thread={thread.uuid}>
        <Flex gap="4" align="start" wrap="wrap">
          <Flex gap="4" align="start" minWidth="0" flexGrow="1" flexShrink="1" flexBasis="320px">
            <Flex
              align="center"
              justify="center"
              flexShrink="0"
              width={scaled(36)}
              height={scaled(36)}
              className={cx('rounded-[var(--radius-3)]', tile.className)}
              aria-hidden="true"
            >
              {tile.icon}
            </Flex>
            <Flex direction="column" gap="6px" minWidth="0" flexGrow="1">
              <Flex align="center" gap="2" wrap="wrap">
                <Badge
                  color={isAgent ? 'gold' : 'gray'}
                  variant="soft"
                  radius="full"
                  size="1"
                  className="px-2 text-[length:calc(11px*var(--scaling))] font-bold uppercase tracking-[0.12em]"
                >
                  {kindLabel(thread.kind)}
                </Badge>
                {sure && (
                  <Text size="1" weight="medium" className={TONE_TEXT[sure.tone]} data-confidence="">
                    {sure.label}
                  </Text>
                )}
                {asks && (
                  <Text size="1" weight="medium" className={TONE_TEXT[asks.tone]}>
                    {asks.label}
                  </Text>
                )}
              </Flex>
              <Text as="div" id={titleId} weight="bold" className="break-words text-[length:calc(15px*var(--scaling))] leading-[calc(22px*var(--scaling))]">
                {href ? (
                  <Link asChild color="gray" highContrast underline="hover">
                    <RouterLink to={href}>{title}</RouterLink>
                  </Link>
                ) : (
                  title
                )}
              </Text>
              <Text as="div" color="gray" className="note-text">
                {meta.map((part, index) => (
                  <React.Fragment key={index}>
                    {index > 0 && ' · '}
                    {part}
                  </React.Fragment>
                ))}
              </Text>
              <Box px="3" py="2" className="border-l-2 border-[var(--accent-9)] bg-[var(--surface-subtle)]">
                <Text as="div" className={cx('note-text whitespace-pre-wrap break-words', LABEL_INK)}>
                  {thread.body}
                </Text>
              </Box>
            </Flex>
          </Flex>

          {/* One width at desktop, whatever the buttons, so every row's text ends on the same line. */}
          <Flex
            gap="2"
            align="center"
            wrap="wrap"
            justify={{ initial: 'start', md: 'end' }}
            minWidth={{ initial: '0', md: scaled(240) }}
            className="self-center"
          >
            {waiting ? (
              <>
                {isAgent ? (
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      <Button type="button" size="2" variant="soft" color="gray" disabled={busy}>
                        Dismiss
                      </Button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end">
                      <DropdownMenu.Label>Why dismiss it?</DropdownMenu.Label>
                      {DISMISS_REASONS.map((reason) => (
                        <DropdownMenu.Item key={reason} onSelect={() => dismiss(reason)}>
                          {reason}
                        </DropdownMenu.Item>
                      ))}
                      <DropdownMenu.Item onSelect={() => setReasonFor('dismiss')}>Other reason…</DropdownMenu.Item>
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item onSelect={() => dismiss()}>Just dismiss it</DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                ) : (
                  <Button type="button" size="2" variant="soft" color="gray" disabled={busy} onClick={() => dismiss()}>
                    Dismiss
                  </Button>
                )}
                {replyButton}
                <Button type="button" size="2" disabled={resolving || busy} onClick={() => onResolve(thread)}>
                  Resolve
                </Button>
              </>
            ) : (
              <>
                <Text weight="medium" className={cx('note-text', TONE_TEXT[statusWordTone(thread.status)])} data-status-word="">
                  {statusLabel(thread.status)}
                </Text>
                {replyButton}
                <Button
                  type="button"
                  size="2"
                  variant="soft"
                  color="gray"
                  disabled={busy}
                  onClick={() => patch({ status: 'open' }, 'Reopened', 'Could not reopen this activity')}
                >
                  Reopen
                </Button>
              </>
            )}
          </Flex>
        </Flex>

        {threadOpen && (
          <Box id={panelId}>
            <ThreadPanel thread={thread} onFlag={() => setReasonFor('flag')} onPatch={patch} busy={busy} />
          </Box>
        )}
        {reasonFor && <ReasonDialog mode={reasonFor} busy={busy} onClose={() => setReasonFor(null)} onSubmit={submitReason} />}
      </article>
    </Box>
  );
};

export default ActivityThreadCard;
