import React from 'react';
import { Select, Table, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { plural, type PaymentCard } from '@nuggets/shared';
import { useAccountsQuery, usePaymentCardsQuery, useSavePaymentCardMutation } from '../../hooks/queries';
import { withAccountNumber } from '../../utils/accountNumber';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import EmptyState from '../EmptyState';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import TableCard from '../TableCard';

/** The answers that aren't an account. */
const UNKNOWN = 'unknown';
const ELSEWHERE = 'elsewhere';

const CardRow: React.FC<{ card: PaymentCard }> = ({ card }) => {
  // Closed accounts too: an old order was paid with one.
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true, { closed: true });
  const save = useSavePaymentCardMutation();
  const labelId = `card-${card.ending}`;
  const value = card.kept === 'account' ? (card.account?.uuid ?? UNKNOWN) : card.kept;
  const offered = card.account && !accounts.some((account) => account.uuid === card.account?.uuid) ? [{ ...card.account, account_number: null }, ...accounts] : accounts;

  const change = async (choice: string) => {
    try {
      await save.mutateAsync(choice === UNKNOWN || choice === ELSEWHERE ? { ending: card.ending, kept: choice } : { ending: card.ending, kept: 'account', account_uuid: choice });
      toast.success('Card saved');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the card'));
    }
  };

  return (
    <Table.Row align="center">
      <Table.RowHeaderCell>
        <Text id={labelId}>Card ending {card.ending}</Text>
        <Text as="p" color="gray" weight="regular" className="note-text">
          {plural(card.charge_count, 'charge', 'charges')}
        </Text>
      </Table.RowHeaderCell>
      <Table.Cell>
        <Select.Root size="2" value={value} onValueChange={(choice) => void change(choice)} disabled={save.isPending}>
          <Select.Trigger aria-labelledby={labelId} />
          <Select.Content>
            <Select.Item value={UNKNOWN}>Not said yet</Select.Item>
            <Select.Item value={ELSEWHERE}>Not kept in Nuggets</Select.Item>
            <Select.Separator />
            {offered.map((account) => (
              <Select.Item key={account.uuid} value={account.uuid}>
                {withAccountNumber(account.name, account.account_number)}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        {card.from_account_number && (
          <Text as="p" color="gray" mt="1" className="note-text">
            From the account’s own number.
          </Text>
        )}
      </Table.Cell>
    </Table.Row>
  );
};

/** The cards the stores' charges show, and the account each is: a charge is looked for there alone. */
const PaymentCardsCard: React.FC = () => {
  const { data: cards, isError, error } = usePaymentCardsQuery();
  if (isError) return <Notice tone="danger">{apiErrorMessage(error, 'The cards didn’t load. Reload the page to try again.')}</Notice>;
  if (!cards) return <PageLoader label="Loading cards…" />;
  return (
    <TableCard
      title="Cards"
      description="Say which account each card is, and its charges are looked for there. A card that isn’t kept in Nuggets has no transaction to find."
      minWidth="0"
      empty={cards.length === 0 ? <EmptyState bare compact title="No cards yet" description="The cards that orders were paid with are listed here once orders are saved." /> : undefined}
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Card</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {cards.map((card) => (
          <CardRow key={card.ending} card={card} />
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default PaymentCardsCard;
