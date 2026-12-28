import React from 'react';
import { Badge, Button, Dialog, Flex, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { CHARGE_CANDIDATE_DAYS, plural, type ChargeCandidate, type StoreOrderCharge } from '@nuggets/shared';
import { useChargeCandidatesQuery, useUpdateChargeMutation } from '../../hooks/queries';
import { mediumDate } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import DividedList from '../chat/DividedList';
import EmptyState from '../EmptyState';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import { transactionName } from './orderDisplay';

const daysWords = (days: number): string => (days === 0 ? 'the same day' : `${plural(days, 'day', 'days')} apart`);

const Candidate: React.FC<{ candidate: ChargeCandidate; saving: boolean; onLink: () => void }> = ({ candidate, saving, onLink }) => {
  const name = transactionName(candidate);
  return (
    <Flex asChild align="center" justify="between" gap="3" py="3">
      <li>
        <Flex direction="column" gap="1" minWidth="0">
          <Text size="2" weight="medium" className="break-words">
            {name}
          </Text>
          <Text color="gray" className="note-text">
            {mediumDate(candidate.transaction_date)}, {daysWords(candidate.days_apart)} · {candidate.account_name}
          </Text>
          {(candidate.same_card || candidate.store_merchant) && (
            <Flex gap="1" wrap="wrap">
              {candidate.same_card && <Badge color="green">Same card</Badge>}
              {candidate.store_merchant && <Badge color="gray">This store’s merchant</Badge>}
            </Flex>
          )}
        </Flex>
        <Flex align="center" gap="3" flexShrink="0">
          <Text size="2" weight="medium">
            <Money amount={candidate.amount} tone="negative" />
          </Text>
          <Button size="2" variant="soft" disabled={saving} onClick={onLink} aria-label={`Link ${name} of ${mediumDate(candidate.transaction_date)}`}>
            Link
          </Button>
        </Flex>
      </li>
    </Flex>
  );
};

const Candidates: React.FC<{ charge: StoreOrderCharge; onDone: () => void }> = ({ charge, onDone }) => {
  const { data: candidates, isError, error } = useChargeCandidatesQuery(charge.uuid);
  const update = useUpdateChargeMutation();
  const link = async (transactionUuid: string) => {
    try {
      await update.mutateAsync({ uuid: charge.uuid, change: { transaction_uuid: transactionUuid } });
      toast.success('Transaction linked');
      onDone();
    } catch (failure) {
      toast.error(apiErrorMessage(failure, 'Couldn’t link the transaction'));
    }
  };
  if (isError) return <Notice tone="danger">{apiErrorMessage(error, 'The transactions didn’t load. Close this and try again.')}</Notice>;
  if (!candidates) return <PageLoader label="Looking for its transaction…" />;
  if (candidates.length === 0) {
    return (
      <EmptyState
        bare
        compact
        level={3}
        title="No transaction fits"
        description={`Nothing of ${ledgerMoney(charge.amount)} within ${CHARGE_CANDIDATE_DAYS} days of it is without an order. It may not have reached the bank yet, or the store charged it in another amount.`}
      />
    );
  }
  return (
    <DividedList>
      {candidates.map((candidate) => (
        <Candidate key={candidate.uuid} candidate={candidate} saving={update.isPending} onLink={() => void link(candidate.uuid)} />
      ))}
    </DividedList>
  );
};

/** The transactions a charge may be: of its amount, near its day, with no order yet. One is linked by hand. */
const LinkChargeDialog: React.FC<{ charge: StoreOrderCharge | null; onClose: () => void }> = ({ charge, onClose }) => (
  <Dialog.Root open={charge !== null} onOpenChange={(open) => !open && onClose()}>
    <Dialog.Content maxWidth="560px">
      <Dialog.Title>Find its transaction</Dialog.Title>
      <Dialog.Description size="2" color="gray" mb="4">
        {charge && `The store charged ${ledgerMoney(charge.amount)} on ${mediumDate(charge.charge_date)}${charge.payment_method ? `, on ${charge.payment_method}` : ''}.`}
      </Dialog.Description>
      {charge && <Candidates key={charge.uuid} charge={charge} onDone={onClose} />}
      <Flex justify="end" mt="4">
        <Dialog.Close>
          <Button size="3" variant="soft" color="gray">
            Close
          </Button>
        </Dialog.Close>
      </Flex>
    </Dialog.Content>
  </Dialog.Root>
);

export default LinkChargeDialog;
