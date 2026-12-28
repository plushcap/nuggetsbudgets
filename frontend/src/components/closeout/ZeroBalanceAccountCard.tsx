import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ACCOUNT_TYPE_LABELS, assetType, vocabularyLabel } from '@nuggets/shared';
import { Link } from 'react-router-dom';
import { MoreHorizontal } from 'lucide-react';
import type { Account, BudgetPeriod, ZeroBalanceAccount } from '../../services/api';
import { shortDay, todayLocal } from '../../utils/dateUtils';
import { centsOf, centsToAmount } from '../../utils/currency';
import { Button, DropdownMenu, Flex, IconButton, Text } from '@radix-ui/themes';
import TransferModal from '../transfer/TransferModal';
import type { TransferFormData } from '../transfer/TransferForm';
import MoveBalanceToNextPeriodModal from './MoveBalanceToNextPeriodModal';
import { budgetKeys } from '../../hooks/queries/keys';
import MonogramTile from '../MonogramTile';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { periodMonth } from './periodMonth';
import { CARD_PAD_X, cx } from '../templateStyles';
import { TONE_TEXT } from '../displayTones';
import { eyebrowText } from '../Eyebrow';
import { accountNumberTail } from '../../utils/accountNumber';

interface ZeroBalanceAccountCardProps {
  account: ZeroBalanceAccount;
  periodId: string;
  /** Full account rows, to resolve this account's id/type/default-pay-from for the transfer. */
  fullAccounts: Account[];
  budgetPeriods: BudgetPeriod[];
  /** The period is closed: only what reads (its transactions) is offered, not the moves and transfers. */
  readOnly?: boolean;
  /** The row is a closed month's, as it stood at the close: its balance is the one it had then. */
  atClose?: boolean;
}

/**
 * One zero-balance account of the period, a row of the Close-Out list: its monogram and name,
 * the bank's balance with its day (the ledger's where there is none), what the period left in it
 * and what would bring that to zero, and its actions. An account
 * the period left unbalanced shows them as buttons (its transactions, move the balance to the
 * next period, post a transfer); a balanced one shows its transactions and keeps the other two
 * in a menu, since both still work there.
 */
const ZeroBalanceAccountCard: React.FC<ZeroBalanceAccountCardProps> = ({
  account,
  periodId,
  fullAccounts,
  budgetPeriods,
  readOnly = false,
  atClose = false,
}) => {
  const [transferOpen, setTransferOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const queryClient = useQueryClient();

  // Resolve this (source) period and the next chronological period for the
  // "move balance to next period" action.
  const sortedPeriods = [...budgetPeriods].sort(
    (a, b) => a.year - b.year || a.month_number - b.month_number
  );
  const sourcePeriod = budgetPeriods.find((p) => p.uuid === periodId) ?? null;
  const sourceIdx = sortedPeriods.findIndex((p) => p.uuid === periodId);
  const nextPeriod = sourceIdx >= 0 && sourceIdx < sortedPeriods.length - 1
    ? sortedPeriods[sourceIdx + 1]
    : null;

  // The full account row carries the numeric id, Asset/Liability type, and the
  // configured default pay-from account — none of which are on ZeroBalanceAccount.
  const full = fullAccounts.find((a) => a.uuid === account.uuid);

  const getAdjustmentText = (): string => {
    if (account.is_balanced) {
      return 'Balanced';
    }

    const amount = ledgerMoney(account.adjustment_needed);
    if (account.adjustment_direction === 'credit') {
      return `Needs credit of ${amount}`;
    } else if (account.adjustment_direction === 'debit') {
      return `Needs debit of ${amount}`;
    }
    return 'Balanced';
  };

  // Prefill the transfer with what the row says the period needs, not the account's
  // whole balance. adjustment_direction is the zero-balance audit's (AccountQueries'
  // zeroBalanceAudit), from the sum of the period's own transactions on this account,
  // pre-signed: 'credit' when it is below zero, so money comes in (a liability's charges are
  // paid from its pay-from account, an asset is topped up); 'debit' when it is above, so money
  // goes out (an asset's surplus is swept out). Either way the transfer, in this period, brings
  // the period to zero. adjustment_needed is that sum's size, sent in whole cents at two
  // decimals. A balanced period prefills no amount, and the usual direction (a liability
  // is paid, an asset swept out), so the button still serves another transfer. All fields stay
  // editable in the modal.
  const buildInitialValues = (): Partial<TransferFormData> => {
    if (!full) return {};
    const transaction_date = todayLocal();
    const budget_period_id = budgetPeriods.find((p) => p.uuid === periodId)?.id ?? null;
    const counterparty = full.default_pay_from_account_id ?? null;
    const direction = account.adjustment_direction;
    const neededCents = Math.abs(centsOf(account.adjustment_needed));
    const amount = direction !== 'balanced' && neededCents > 0 ? centsToAmount(neededCents) : null;
    const moneyIn = direction === 'credit' || (direction === 'balanced' && full.type === assetType.enum.Liability);

    if (moneyIn && full.type === assetType.enum.Liability) {
      return {
        type: 'payment',
        destination_account_id: full.id,
        source_account_id: counterparty,
        amount,
        transaction_date,
        budget_period_id,
        description: `Payment: ${full.name}`,
      };
    }
    return {
      type: 'transfer',
      source_account_id: moneyIn ? counterparty : full.id,
      destination_account_id: moneyIn ? full.id : counterparty,
      amount,
      transaction_date,
      budget_period_id,
      description: `Transfer: ${full.name}`,
    };
  };

  // Whose account it is, where the ledger says: the tile takes the institution's letters and the
  // name reads "Institution · Account", as the accounts are told apart on a statement. The audit's
  // own row has no institution; an account with none (or whose full row isn't known) goes by its name.
  const institution = full?.institution_name || null;

  // The bank's own balance and the moment it is from, to check the period's figure against. None for
  // an account no sync has reported on, one disconnected since (its last figure stays, and no sync
  // will replace it), nor a closed month's row, which shows its close: those show the ledger's balance.
  const bank =
    !atClose && full?.import_account_id && full.import_balance_date && full.import_balance !== null
      ? { balance: full.import_balance, day: full.import_balance_date }
      : null;

  // The row's figure in whole cents, so its sign and zero aren't a float's.
  const periodCents = centsOf(account.period_balance);
  // The next period by its month ("December"), as the button names it.
  const moveLabel = nextPeriod ? `Move to ${periodMonth(nextPeriod)}` : 'Move to next period';
  // What the period left: nothing is green, a shortfall red, a surplus the text's own ink.
  const balanceTone = account.is_balanced ? TONE_TEXT.green : periodCents < 0 ? TONE_TEXT.red : TONE_TEXT.ink;

  return (
    <Flex
      asChild
      align="center"
      gap="14px"
      wrap="wrap"
      px={CARD_PAD_X}
      py="14px"
      className="border-b border-[var(--hairline-soft)] last:border-b-0"
    >
      <li>
        <MonogramTile name={institution ?? account.name} />
        <Flex direction="column" flexGrow="1" flexShrink="1" flexBasis="180px" minWidth="0">
          <Text size="2" weight="medium" className="[overflow-wrap:anywhere]">
            {institution ? `${institution} · ${account.name}` : account.name}
          </Text>
          <Text color="gray" className="note-text">
            {eyebrowText(vocabularyLabel(ACCOUNT_TYPE_LABELS, account.account_type), accountNumberTail(full?.account_number))}
            {bank ? (
              <>
                {' · bank balance '}
                <Money amount={bank.balance} /> <span className="whitespace-nowrap">as of {shortDay(bank.day)}</span>
              </>
            ) : (
              <>
                {atClose ? ' · balance at close ' : ' · current balance '}
                <Money amount={account.current_balance} />
              </>
            )}
          </Text>
        </Flex>

        <Flex direction="column" align="end" flexShrink="0" ml="auto">
          <Text size="2" weight="bold" className={balanceTone}>
            <Money amount={centsToAmount(periodCents)} />
          </Text>
          <Text className={cx('note-text', account.is_balanced ? TONE_TEXT.green : TONE_TEXT.red)}>{getAdjustmentText()}</Text>
        </Flex>

        {/* The actions wrap among themselves where the row is too narrow for them (a phone). */}
        <Flex align="center" gap="2" wrap="wrap" minWidth="0">
          {/* One control, a link styled as a button: a Link around a Button nested two. */}
          <Button asChild size="2" variant="soft" color="gray">
            <Link to={`/accounts/${account.uuid}`}>Transactions</Link>
          </Button>
          {readOnly ? null : account.is_balanced ? (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <IconButton size="2" variant="soft" color="gray" aria-label={`More for ${account.name}`}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {full && <DropdownMenu.Item onSelect={() => setTransferOpen(true)}>Post transfer</DropdownMenu.Item>}
                <DropdownMenu.Item onSelect={() => setMoveOpen(true)}>{moveLabel}</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          ) : (
            <>
              <Button size="2" variant="soft" color="gray" onClick={() => setMoveOpen(true)}>
                {moveLabel}
              </Button>
              {full && (
                <Button size="2" onClick={() => setTransferOpen(true)}>
                  Post transfer
                </Button>
              )}
            </>
          )}
        </Flex>

        <TransferModal
          open={transferOpen}
          onClose={() => setTransferOpen(false)}
          accounts={fullAccounts}
          budgetPeriods={budgetPeriods}
          initialValues={buildInitialValues()}
          onSuccess={() => setTransferOpen(false)}
        />

        <MoveBalanceToNextPeriodModal
          open={moveOpen}
          onClose={() => setMoveOpen(false)}
          accountUuid={account.uuid}
          accountName={account.name}
          periodBalance={account.period_balance}
          sourcePeriodUuid={periodId}
          sourcePeriodName={sourcePeriod?.name ?? 'this period'}
          nextPeriodName={nextPeriod?.name ?? null}
          onSuccess={() => queryClient.invalidateQueries({ queryKey: budgetKeys.all })}
        />
      </li>
    </Flex>
  );
};

export default ZeroBalanceAccountCard;
