import React from 'react';
import { Button, Flex } from '@radix-ui/themes';
import { annotationAuthorKind, annotationStatus } from '@nuggets/shared';
import Notice, { type NoticeTone } from './Notice';
import { useAnnotationsQuery, useUpdateAnnotationMutation } from '../hooks/queries/annotations';
import type { Annotation } from '../services/api/annotations';

interface RecordNotifyBannerProps {
  subjectType: string;
  subjectUuid: string;
}

// A banner's tone by how much it asks: the page's notices, with its buttons.
const SEVERITY_TONE: Record<string, NoticeTone> = { action_required: 'danger', warning: 'warn', question: 'warn', info: 'info' };

const toneOf = (a: Annotation): NoticeTone => SEVERITY_TONE[a.severity ?? 'question'] ?? 'warn';

/**
 * Surfaces open annotations flagged `notify` (e.g. an agent question) as a
 * banner at the top of a record's page. Shares the React
 * Query cache with <RecordActivity>, so no extra fetch.
 */
export const RecordNotifyBanner: React.FC<RecordNotifyBannerProps> = ({ subjectType, subjectUuid }) => {
  const { data } = useAnnotationsQuery(subjectType, subjectUuid);
  const updateMutation = useUpdateAnnotationMutation();

  const banners = (data?.annotations ?? []).filter(
    (a: Annotation) => !a.parent_uuid && a.notify && a.status === annotationStatus.enum.open,
  );
  if (banners.length === 0) return null;

  const setStatus = (uuid: string, status: 'acknowledged' | 'dismissed') =>
    updateMutation.mutate({ uuid, updates: { status, notify: false } });

  return (
    <Flex direction="column" gap="2">
      {banners.map((a) => (
        <Notice
          key={a.uuid}
          tone={toneOf(a)}
          title={a.author_kind === annotationAuthorKind.enum.agent ? a.agent_name || 'Agent' : 'Note'}
          actions={
            <>
              <Button type="button" size="2" variant="soft" color="gray" onClick={() => setStatus(a.uuid, 'acknowledged')} disabled={updateMutation.isPending}>
                Acknowledge
              </Button>
              <Button type="button" size="2" variant="ghost" color="gray" onClick={() => setStatus(a.uuid, 'dismissed')} disabled={updateMutation.isPending}>
                Dismiss
              </Button>
            </>
          }
        >
          <span className="whitespace-pre-wrap">{a.body}</span>
        </Notice>
      ))}
    </Flex>
  );
};

export default RecordNotifyBanner;
