import React, { useMemo, useState } from 'react';
import { Badge, Box, Button, Dialog, Flex, RadioGroup, Select, Text, TextArea } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import {
  ANNOTATION_KINDS,
  ANNOTATION_KIND_LABELS,
  ANNOTATION_STATUS_LABELS,
  annotationAuthorKind,
  annotationFeedback,
  annotationKind,
  annotationLearningStatus,
  annotationStatus,
  vocabularyLabel,
  type AnnotationKind,
  type AnnotationSubjectType,
} from '@nuggets/shared';
import { useAnnotationsQuery, useCreateAnnotationMutation, useUpdateAnnotationMutation } from '../hooks/queries/annotations';
import type { Annotation } from '../services/api/annotations';
import { oneOf } from '../utils/vocabularyOptions';
import ActivityFeed, { FeedEntry } from './ActivityFeed';
import FormActions from './FormActions';
import { FormField } from './FormSection';
import SectionCard from './SectionCard';

interface RecordActivityProps {
  subjectType: AnnotationSubjectType;
  subjectUuid: string;
}

type BadgeColor = React.ComponentProps<typeof Badge>['color'];

const KIND_COLOR: Record<string, BadgeColor> = {
  question: 'amber',
  answer: 'green',
  decision: 'blue',
  reasoning: 'gray',
  observation: 'gray',
  correction: 'purple',
  flag: 'red',
  note: 'gray',
};

// Kinds a human can post from the composer (agent-only kinds are omitted).
const HUMAN_KINDS: AnnotationKind[] = ['note', 'answer', 'question', 'observation'];

/** The reason that is written out, not picked. */
const OTHER_REASON = 'Something else';

/**
 * What is most often wrong with what an agent did to a record, to pick from when flagging it.
 * The reason is kept with the entry as text, which the agent reads when it learns from it.
 */
const FLAG_REASONS: Partial<Record<AnnotationSubjectType, readonly string[]>> = {
  transaction: ['Wrong budget item', 'Wrong merchant', 'Wrong budget period', 'Wrong tags'],
};

const authorLabel = (a: Annotation): string => {
  if (a.author_kind === annotationAuthorKind.enum.agent) return a.agent_name || 'Agent';
  if (a.author_kind === annotationAuthorKind.enum.system) return 'System';
  return a.author_first_name || 'User';
};

const authorKind = (a: Annotation): 'agent' | 'system' | 'person' =>
  a.author_kind === annotationAuthorKind.enum.agent ? 'agent' : a.author_kind === annotationAuthorKind.enum.system ? 'system' : 'person';

/** When an entry was written, as "Nov 12, 9:41 PM" (with the year once it isn't this one). */
const formatWhen = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
};

/** The badges after an entry's name and time: what it is, and where its thread stands. */
const EntryMeta: React.FC<{ a: Annotation; isReply: boolean }> = ({ a, isReply }) => (
  <>
    {a.kind !== annotationKind.enum.note && (
      <Badge color={KIND_COLOR[a.kind] ?? 'gray'} variant="soft" size="1">
        {vocabularyLabel(ANNOTATION_KIND_LABELS, a.kind)}
      </Badge>
    )}
    {!isReply && a.status !== annotationStatus.enum.open && (
      <Badge color="gray" variant="surface" size="1">
        {vocabularyLabel(ANNOTATION_STATUS_LABELS, a.status)}
      </Badge>
    )}
    {!isReply && a.feedback === annotationFeedback.enum.incorrect && (
      <Badge color="red" variant="soft" size="1">
        Marked incorrect
      </Badge>
    )}
    {!isReply && a.feedback === annotationFeedback.enum.correct && (
      <Badge color="green" variant="soft" size="1">
        Confirmed
      </Badge>
    )}
    {!isReply && a.learning_status === annotationLearningStatus.enum.pending && (
      <Badge color="amber" variant="surface" size="1">
        Learning pending
      </Badge>
    )}
    {!isReply && a.learning_status === annotationLearningStatus.enum.applied && (
      <Badge color="green" variant="surface" size="1">
        Learned
      </Badge>
    )}
    {a.edited && (
      <Text color="gray" className="note-text">
        (edited)
      </Text>
    )}
  </>
);

interface FlagDialogProps {
  /** The agent's entry being flagged, or null while the dialog is closed. */
  entry: Annotation | null;
  reasons: readonly string[];
  saving: boolean;
  onCancel: () => void;
  onSubmit: (reason: string) => void;
}

/**
 * "This is wrong": pick what is wrong with the agent's entry, and add what it should have been.
 * The reason is saved with the entry (feedback_reason), where the agent's learning reads it.
 */
const FlagDialog: React.FC<FlagDialogProps> = ({ entry, reasons, saving, onCancel, onSubmit }) => {
  const choices = [...reasons, OTHER_REASON];
  const [picked, setPicked] = useState<string>(choices[0] ?? OTHER_REASON);
  const [detail, setDetail] = useState('');
  // Each entry starts from a fresh form (React's way to reset state when a prop changes).
  const [forEntry, setForEntry] = useState<string | null>(null);
  if ((entry?.uuid ?? null) !== forEntry) {
    setForEntry(entry?.uuid ?? null);
    setPicked(choices[0] ?? OTHER_REASON);
    setDetail('');
  }

  const typed = detail.trim();
  const reason = picked === OTHER_REASON ? typed : typed ? `${picked}: ${typed}` : picked;

  return (
    <Dialog.Root
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <Dialog.Content maxWidth="460px">
        <Dialog.Title>What’s wrong with this?</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Your reason is kept with {entry ? authorLabel(entry) : 'the agent'}’s entry, so the agent can learn from it.
        </Dialog.Description>
        <Flex direction="column" gap="4">
          <RadioGroup.Root value={picked} onValueChange={setPicked} aria-label="Reason" size="2">
            {choices.map((choice) => (
              <RadioGroup.Item key={choice} value={choice}>
                {choice}
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
          <FormField
            label={picked === OTHER_REASON ? 'Why is this incorrect?' : 'What should it have been?'}
            htmlFor="flag-reason-detail"
            required={picked === OTHER_REASON}
            hint={picked === OTHER_REASON ? undefined : 'Optional, but the more you say the better the agent does next time.'}
          >
            <TextArea
              id="flag-reason-detail"
              size="3"
              rows={3}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              {...(picked === OTHER_REASON ? {} : { 'aria-describedby': 'flag-reason-detail-hint' })}
            />
          </FormField>
          <FormActions>
            <Button type="button" size="3" variant="soft" color="gray" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" size="3" color="red" disabled={!reason || saving} loading={saving} onClick={() => onSubmit(reason)}>
              Flag as wrong
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/**
 * A record's thread: what the agent did and why, what people said back, and a box to reply or
 * ask. Entries are grouped into threads (a root and its replies), oldest first; a thread can be
 * replied to, resolved or reopened, and an agent's entry confirmed ("Looks good") or flagged
 * ("This is wrong"), which opens the reason picker that teaches the agent.
 */
export const RecordActivity: React.FC<RecordActivityProps> = ({ subjectType, subjectUuid }) => {
  const { data, isLoading } = useAnnotationsQuery(subjectType, subjectUuid);
  const createMutation = useCreateAnnotationMutation();
  const updateMutation = useUpdateAnnotationMutation();

  const [body, setBody] = useState('');
  const [kind, setKind] = useState<AnnotationKind>('note');
  const [replyTo, setReplyTo] = useState<Annotation | null>(null);
  const [flagFor, setFlagFor] = useState<Annotation | null>(null);

  const annotations = useMemo(() => data?.annotations ?? [], [data]);

  // Group into threads: roots (no parent) with their replies, preserving order.
  const threads = useMemo(() => {
    const roots = annotations.filter((a) => !a.parent_uuid);
    const childrenByParent = new Map<string, Annotation[]>();
    for (const a of annotations) {
      if (a.parent_uuid) {
        const list = childrenByParent.get(a.parent_uuid) ?? [];
        list.push(a);
        childrenByParent.set(a.parent_uuid, list);
      }
    }
    return roots.map((root) => ({ root, replies: childrenByParent.get(root.uuid) ?? [] }));
  }, [annotations]);

  const handlePost = () => {
    const trimmed = body.trim();
    if (!trimmed || createMutation.isPending) return;
    createMutation.mutate(
      replyTo
        ? { parent_uuid: replyTo.uuid, kind, body: trimmed }
        : { subject_type: subjectType, subject_uuid: subjectUuid, kind, body: trimmed },
      {
        onSuccess: () => {
          setBody('');
          setKind('note');
          setReplyTo(null);
        },
        onError: () => toast.error('Could not post your message'),
      },
    );
  };

  const startReply = (root: Annotation) => {
    setReplyTo(root);
    document.getElementById(`record-activity-reply-${subjectUuid}`)?.focus();
  };

  const threadActions = (root: Annotation) => (
    <Flex mt="2" gap="4" align="center" wrap="wrap">
      <Button type="button" variant="ghost" color="gray" size="1" onClick={() => startReply(root)}>
        Reply
      </Button>
      {root.status === annotationStatus.enum.resolved ? (
        <Button
          type="button"
          variant="ghost"
          color="gray"
          size="1"
          onClick={() => updateMutation.mutate({ uuid: root.uuid, updates: { status: 'open' } })}
          disabled={updateMutation.isPending}
        >
          Reopen
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          color="gray"
          size="1"
          onClick={() => updateMutation.mutate({ uuid: root.uuid, updates: { status: 'resolved' } })}
          disabled={updateMutation.isPending}
        >
          Resolve
        </Button>
      )}
      {/* Feedback on an agent decision drives the learning loop. */}
      {root.author_kind === annotationAuthorKind.enum.agent && !root.feedback && (
        <>
          <Button
            type="button"
            variant="ghost"
            color="green"
            size="1"
            onClick={() => updateMutation.mutate({ uuid: root.uuid, updates: { feedback: 'correct' } })}
            disabled={updateMutation.isPending}
          >
            Looks good
          </Button>
          <Button type="button" variant="ghost" color="red" size="1" onClick={() => setFlagFor(root)}>
            This is wrong
          </Button>
        </>
      )}
    </Flex>
  );

  const entryBody = (a: Annotation, isReply: boolean) => (
    <>
      <span className="whitespace-pre-wrap">{a.body}</span>
      {!isReply && a.feedback === annotationFeedback.enum.incorrect && a.feedback_reason && (
        <Text as="div" color="red" className="note-text" mt="1">
          Reason: {a.feedback_reason}
        </Text>
      )}
    </>
  );

  // The box grows with what is typed, up to six lines.
  const rows = Math.min(6, Math.max(1, body.split('\n').length));

  return (
    <SectionCard
      label="Activity"
      padded
      {...(annotations.length > 0
        ? {
            aside: (
              <Text color="gray" className="note-text">
                {annotations.length === 1 ? '1 entry' : `${annotations.length} entries`}
              </Text>
            ),
          }
        : {})}
    >
      {isLoading ? (
        <Text as="p" size="2" color="gray">
          Loading activity…
        </Text>
      ) : threads.length === 0 ? (
        <Text as="p" size="2" color="gray">
          No activity yet. Notes and agent reasoning for this record will appear here.
        </Text>
      ) : (
        <ActivityFeed label="Activity">
          {threads.map(({ root, replies }) => (
            <React.Fragment key={root.uuid}>
              <FeedEntry who={authorLabel(root)} when={formatWhen(root.created_at)} kind={authorKind(root)} meta={<EntryMeta a={root} isReply={false} />}>
                {entryBody(root, false)}
                {threadActions(root)}
              </FeedEntry>
              {replies.map((reply) => (
                <FeedEntry
                  key={reply.uuid}
                  reply
                  who={authorLabel(reply)}
                  when={formatWhen(reply.created_at)}
                  kind={authorKind(reply)}
                  meta={<EntryMeta a={reply} isReply />}
                >
                  {entryBody(reply, true)}
                </FeedEntry>
              ))}
            </React.Fragment>
          ))}
        </ActivityFeed>
      )}

      {/* The reply box */}
      <Flex direction="column" gap="2" mt="3" pt="4" className="border-t border-[var(--hairline-soft)]">
        {replyTo && (
          <Flex align="center" gap="3" wrap="wrap">
            <Text color="gray" className="note-text">
              Replying to {authorLabel(replyTo)}.
            </Text>
            <Button type="button" variant="ghost" color="gray" size="1" onClick={() => setReplyTo(null)}>
              Cancel reply
            </Button>
          </Flex>
        )}
        <Flex gap="2" align="end" wrap="wrap">
          <Box flexGrow="1" flexBasis="240px" minWidth="0">
            <TextArea
              id={`record-activity-reply-${subjectUuid}`}
              aria-label={replyTo ? 'Reply' : 'New entry'}
              placeholder={replyTo ? `Reply to ${authorLabel(replyTo)}…` : 'Add a note or ask the agent…'}
              size="3"
              rows={rows}
              resize="none"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends, as a chat box does; Shift+Enter starts a new line. On a touch
                // keyboard, which has no Shift+Enter, Enter is a new line and Send sends.
                const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !touch) {
                  e.preventDefault();
                  handlePost();
                }
              }}
              className="[min-height:calc(40px*var(--scaling))]"
            />
          </Box>
          <Flex gap="2" align="center" flexGrow={{ initial: '1', sm: '0' }} justify="end">
            <Select.Root size="3" value={kind} onValueChange={(value) => setKind(oneOf(ANNOTATION_KINDS, value) ?? 'note')}>
              <Select.Trigger aria-label="Entry type" variant="surface" />
              <Select.Content>
                {HUMAN_KINDS.map((k) => (
                  <Select.Item key={k} value={k}>
                    {ANNOTATION_KIND_LABELS[k]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            <Button type="button" size="3" onClick={handlePost} disabled={!body.trim() || createMutation.isPending}>
              {replyTo ? 'Reply' : 'Send'}
            </Button>
          </Flex>
        </Flex>
      </Flex>

      <FlagDialog
        entry={flagFor}
        reasons={FLAG_REASONS[subjectType] ?? []}
        saving={updateMutation.isPending}
        onCancel={() => setFlagFor(null)}
        onSubmit={(reason) =>
          updateMutation.mutate(
            { uuid: flagFor?.uuid ?? '', updates: { feedback: 'incorrect', feedback_reason: reason } },
            {
              onSuccess: () => setFlagFor(null),
              onError: () => toast.error('Could not save your feedback'),
            },
          )
        }
      />
    </SectionCard>
  );
};

export default RecordActivity;
