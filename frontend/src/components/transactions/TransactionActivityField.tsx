import React, { useState } from 'react';
import { Badge, Box, Button, Flex, Link, Select, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import {
  ACTIVITY_KIND_INFO,
  ACTIVITY_SOURCES,
  ACTIVITY_SOURCE_INFO,
  activitySource,
  amountCents,
  centsAmount,
  counted,
  type ActivityKind,
  type ActivityTypes,
  type TransactionActivity,
  type TransactionActivitySetInput,
} from '@nuggets/shared';
import { useActivityTypesQuery, useSetTransactionActivityMutation } from '../../hooks/queries';
import { logger } from '../../utils/logger';
import { sharesText } from '../investments/LotsTable';
import { KeyValueRow } from '../KeyValueList';
import { ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import ActivityTypeOptions from './ActivityTypeOptions';
import { FieldCaption, FieldStatus } from './TransactionFieldParts';

const CAPTION_ID = 'transaction-activity';
const SOURCE_ID = 'transaction-activity-source';
const HINT_ID = 'transaction-activity-hint';
const AUTOMATIC = 'automatic';
const NO_SOURCE = 'none';

/** The field a transaction's answers carry; an older answer in the cache may have none. */
type WithActivity = { activity?: TransactionActivity | null | undefined };

/** Where a transaction's activity type came from, in a sentence. */
export function activitySourceText(activity: TransactionActivity): string {
  if (activity.set_by === 'person') return 'Chosen by hand: it stays, whatever Nuggets finds.';
  if (activity.set_by === 'wording') return 'Chosen by hand for every row of this account that says the same.';
  if (activity.set_by === 'found') return 'Nuggets worked it out from the bank’s wording. Choose another to correct it.';
  return 'The bank’s wording doesn’t say what it is. Choose a type for the reports to count it.';
}

/** The sources of its parts, each once, in words: "Pre-tax, Employer match". */
const sourcesText = (activity: TransactionActivity): string =>
  [...new Set(activity.details.flatMap((detail) => (detail.source ? [ACTIVITY_SOURCE_INFO[detail.source].label] : [])))].join(', ');

/** Its type, and its source where it has one: "Contribution · Pre-tax". Null when it has neither. */
export function activityShort(activity: TransactionActivity): string | null {
  // "Employer match · Employer match" says it once.
  const sources = sourcesText(activity);
  return [activity.name, sources === activity.name ? '' : sources].filter(Boolean).join(' · ') || null;
}

/** The types a row of the list says by its transaction type or its tax type mark already. */
const SAID_ALREADY: ReadonlySet<ActivityKind> = new Set(['dividend', 'dividend_reinvestment', 'opening_balance', 'balance_adjustment']);

/** A row's mark: what it is in an investment account, amber when its money goes the other way. Nothing for the rest. */
export const ActivityBadge: React.FC<{ transaction: WithActivity }> = ({ transaction: { activity } }) => {
  if (!activity?.kind || (SAID_ALREADY.has(activity.kind) && !activity.type_uuid && !activity.sign_unusual)) return null;
  return (
    <Badge color={activity.sign_unusual ? 'amber' : 'gray'} variant="soft" size="1" {...(activity.sign_unusual ? { title: 'Its money goes the other way than this type’s usually does' } : {})}>
      {activity.name}
    </Badge>
  );
};

/** The activity type among a transaction's facts, with its parts under it when it has several. Nothing outside an investment account. */
export const ActivityFact: React.FC<{ transaction: WithActivity }> = ({ transaction: { activity } }) => {
  if (!activity) return null;
  const parts = activity.details.length > 1 ? `${activity.details.length} parts: ${activity.details.map((detail) => [detail.source ? ACTIVITY_SOURCE_INFO[detail.source].label : 'No source', ledgerMoney(detail.amount)].join(' ')).join(', ')}` : null;
  const detail = activity.details.length === 1 ? activity.details[0] : undefined;
  const shares = detail?.shares ? `${sharesText(Number(detail.shares))} shares${detail.investment ? ` of ${detail.investment}` : ''}` : (detail?.investment ?? null);
  const note = parts ?? shares;
  return <KeyValueRow label="Activity type" value={activityShort(activity) ?? 'Not set'} {...(note ? { valueNote: note } : {})} />;
};

/** A choice of the picker as the kind, and the ledger's own type, it stands for. */
function choiceOf(value: string, types: ActivityTypes | undefined): Pick<TransactionActivitySetInput, 'kind' | 'type_uuid'> | null {
  if (value === AUTOMATIC) return { kind: null };
  if (value in ACTIVITY_KIND_INFO) return { kind: value as ActivityKind, type_uuid: null };
  const kind = types?.kinds.find((one) => one.types.some((type) => type.uuid === value));
  return kind ? { kind: kind.kind, type_uuid: value } : null;
}

type FieldProps = { transaction: { uuid: string; amount: number | string } & WithActivity };

/**
 * What a row of an investment account is, while the page is in edit mode: its activity type, and in
 * a retirement account its source. Each is saved as it is chosen (PUT /transactions/:uuid/activity),
 * and changes neither the amount nor the balance.
 */
export const TransactionActivityField: React.FC<FieldProps> = ({ transaction }) => (transaction.activity ? <ActivityPicker transaction={transaction} activity={transaction.activity} /> : null);

const ActivityPicker: React.FC<FieldProps & { activity: TransactionActivity }> = ({ transaction, activity }) => {
  const { data: types } = useActivityTypesQuery();
  const setActivity = useSetTransactionActivityMutation();
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const byHand = activity.set_by === 'person' || activity.set_by === 'wording';
  // A bank row that adds up several contributions has a source for each, from the imported file.
  const parts = activity.details.length;
  const detail = parts === 1 ? activity.details[0] : undefined;
  const same = { kind: activity.kind, type_uuid: activity.type_uuid };
  const bankCents = amountCents(transaction.amount);
  const countedCents = amountCents(activity.amount);

  const save = async (body: TransactionActivitySetInput, saved?: string) => {
    try {
      const { activity: answer } = await setActivity.mutateAsync({ uuid: transaction.uuid, body });
      setSavedAt(new Date());
      toast.success(saved ?? `Activity type: ${(answer && activityShort(answer)) ?? 'none'}`);
    } catch (error) {
      logger.error({ err: error, transactionUuid: transaction.uuid }, 'Failed to set the activity type');
      // Toasted by the mutation (meta.errorMessage).
    }
  };
  const chooseType = (value: string) => {
    const choice = choiceOf(value, types);
    // Automatic, on a row that has the answer given for its wording, takes that answer back.
    if (choice) void save({ ...choice, same_wording: choice.kind === null && activity.set_by === 'wording' });
  };

  return (
    <Box gridColumn="1 / -1">
      <Flex gap="3" wrap="wrap">
        <Box flexGrow="1" flexBasis="200px">
          <FieldCaption id={CAPTION_ID}>
            Activity type
            <FieldStatus isSaving={setActivity.isPending} lastSaveTime={savedAt} />
          </FieldCaption>
          <Select.Root size="3" value={byHand ? (activity.type_uuid ?? activity.kind ?? AUTOMATIC) : AUTOMATIC} onValueChange={chooseType} disabled={setActivity.isPending}>
            <Select.Trigger className="w-full" aria-labelledby={CAPTION_ID} aria-describedby={HINT_ID} />
            <Select.Content position="popper">
              <Select.Item value={AUTOMATIC}>{activity.set_by === 'found' ? `Automatic: ${activity.name ?? ''}` : 'Automatic'}</Select.Item>
              <ActivityTypeOptions types={types} />
            </Select.Content>
          </Select.Root>
        </Box>
        {activity.takes_source && activity.kind && parts <= 1 && (
          <Box flexGrow="1" flexBasis="200px">
            <FieldCaption id={SOURCE_ID}>Source</FieldCaption>
            <Select.Root
              size="3"
              value={detail?.source ?? NO_SOURCE}
              onValueChange={(value) => void save({ ...same, source: value === NO_SOURCE ? null : activitySource.parse(value) })}
              disabled={setActivity.isPending}
            >
              <Select.Trigger className="w-full" aria-labelledby={SOURCE_ID} />
              <Select.Content position="popper">
                <Select.Item value={NO_SOURCE}>Not set</Select.Item>
                {ACTIVITY_SOURCES.map((source) => (
                  <Select.Item key={source} value={source}>
                    {ACTIVITY_SOURCE_INFO[source].label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </Box>
        )}
      </Flex>
      <Text as="p" id={HINT_ID} size="1" color="gray" mt="1">
        {activitySourceText(activity)} {activity.kind && ACTIVITY_KIND_INFO[activity.kind].help} {detail?.source && ACTIVITY_SOURCE_INFO[detail.source].help}{' '}
        <Link asChild underline="always">
          <RouterLink to="/help#activity-types">What the types mean</RouterLink>
        </Link>
      </Text>
      {activity.set_by === 'person' && activity.kind && (
        <Flex mt="2">
          <Button size="1" variant="soft" color="gray" disabled={setActivity.isPending} onClick={() => void save({ ...same, same_wording: true }, 'Saved for every row of this account that says the same')}>
            Use for every row that says the same
          </Button>
        </Flex>
      )}
      {parts <= 1 && countedCents !== bankCents ? (
        <Box mt="2">
          <Notice
            variant="line"
            actions={
              <Button size="1" variant="soft" color="gray" disabled={setActivity.isPending} onClick={() => void save({ ...same, amount: null }, 'The reports count the bank’s amount')}>
                Count the bank’s amount
              </Button>
            }
          >
            The activity report counts {ledgerMoney(activity.amount)}. The balance keeps the bank’s {ledgerMoney(transaction.amount)}.
          </Notice>
        </Box>
      ) : (
        activity.sign_unusual &&
        activity.kind && (
          <Box mt="2">
            <Notice
              variant="line"
              tone="warn"
              actions={
                parts <= 1 ? (
                  <Button size="1" variant="soft" disabled={setActivity.isPending} onClick={() => void save({ ...same, amount: centsAmount(-bankCents) }, 'The reports count it the other way')}>
                    Count it as {ledgerMoney(centsAmount(-bankCents))}
                  </Button>
                ) : undefined
              }
            >
              {activity.name} money usually goes the other way{parts > 1 ? `, in ${counted(parts, 'part', 'parts')}` : ''}. If the bank has the sign wrong, the reports can count the right one. The balance doesn’t change.
            </Notice>
          </Box>
        )
      )}
    </Box>
  );
};
