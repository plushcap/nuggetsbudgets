import React, { useEffect, useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Box, Button, Dialog, Flex, Select, Table, Text, TextArea, TextField } from '@radix-ui/themes';
import type { BillOccurrence, BillStatus, UnplacedBillPayment } from '@nuggets/shared';
import {
  useBillDueDatesQuery,
  useBillPaymentCandidatesQuery,
  useLinkBillPaymentMutation,
  usePlaceBillPaymentMutation,
  useResolveBillOccurrenceMutation,
} from '../../hooks/queries';
import CurrencyInput from '../CurrencyInput';
import { amountRangeProblem, nullableAmountInput } from '../forms/optionalAmount';
import PageLoader from '../PageLoader';
import FormActions from '../FormActions';
import FormSection, { FormField } from '../FormSection';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import RadixDatePicker, { INVALID_TYPED_DATE_MESSAGE, isTypedDateValid } from '../RadixDatePicker';
import StatusDot, { type StatusTone } from '../StatusDot';
import { MoneyCell, MoneyHeaderCell } from '../TableCard';
import { DateUtils } from '../../utils/dateUtils';
import { useSeededState } from '../../hooks/useSeededState';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';

export const statusWords: Record<BillStatus, string> = {
  paid: 'Paid',
  partly_paid: 'Partly paid',
  overdue: 'Overdue',
  due_soon: 'Due soon',
  upcoming: 'Upcoming',
  skipped: 'Skipped',
};

export const statusTone: Record<BillStatus, StatusTone> = {
  paid: 'green',
  partly_paid: 'amber',
  overdue: 'red',
  due_soon: 'amber',
  upcoming: 'gray',
  skipped: 'gray',
};

/** A due date's status as the page shows it everywhere: a dot and the word, in the status's colour. */
export const BillStatusDot: React.FC<{ status: BillStatus }> = ({ status }) => (
  <StatusDot tone={statusTone[status]}>{statusWords[status]}</StatusDot>
);

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error && error.message) || fallback;

interface OccurrenceDialogProps {
  occurrence: BillOccurrence | null;
  onClose: () => void;
}

/** Pick a transaction to link to a due date: the bill's own by default, or search everything. */
export const LinkPaymentDialog: React.FC<OccurrenceDialogProps> = ({ occurrence, onClose }) => {
  // A new due date starts with an empty search.
  const [words, setWords] = useSeededState(() => '', [occurrence?.uuid]);
  const [query, setQuery] = useSeededState(() => '', [occurrence?.uuid]);
  const candidates = useBillPaymentCandidatesQuery(occurrence?.uuid ?? null, query);
  const link = useLinkBillPaymentMutation();

  const choose = async (transactionUuid: string) => {
    if (!occurrence) return;
    try {
      await link.mutateAsync({ occurrenceUuid: occurrence.uuid, transactionUuid });
      toast.success(`Linked to ${occurrence.bill.name}`);
      onClose();
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t link that transaction'));
    }
  };

  return (
    <Dialog.Root open={!!occurrence} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="760px">
        <Dialog.Title>Link a payment</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {occurrence && `${occurrence.bill.name}, due ${DateUtils.formatForDisplay(occurrence.due_date)}. `}
          Showing this bill’s recent payments; search to pick any transaction.
        </Dialog.Description>

        <Flex direction="column" gap="4">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setQuery(words.trim());
            }}
          >
            <Flex gap="2">
              <TextField.Root
                size="3"
                value={words}
                onChange={(event) => setWords(event.target.value)}
                placeholder="Search description, merchant or budget item"
                aria-label="Search transactions"
                className="grow"
              />
              <Button type="submit" size="3" variant="soft" color="gray">Search</Button>
            </Flex>
          </form>

          {candidates.isPending ? (
            <PageLoader minHeight="8rem" />
          ) : (candidates.data ?? []).length === 0 ? (
            <Text size="2" color="gray">No transactions found.</Text>
          ) : (
            <>
              {/* Four columns from the `sm` breakpoint; under it rows, which fit a phone's dialog. */}
              <Box display={{ initial: 'none', sm: 'block' }}>
                <Table.Root size="2" variant="surface">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>Description</Table.ColumnHeaderCell>
                      <MoneyHeaderCell>Amount</MoneyHeaderCell>
                      <Table.ColumnHeaderCell />
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {(candidates.data ?? []).map((candidate) => (
                      <Table.Row key={candidate.transaction_uuid} align="center">
                        <Table.Cell className="whitespace-nowrap">{DateUtils.formatForDisplay(candidate.date)}</Table.Cell>
                        <Table.Cell>
                          <Text as="div" weight="medium">{candidate.description ?? 'No description'}</Text>
                          <Text as="div" color="gray" className="note-text">
                            {[candidate.account, candidate.budget_item].filter(Boolean).join(' · ')}
                            {candidate.linked_due_date && ` · pays the ${DateUtils.formatForDisplay(candidate.linked_due_date)} bill`}
                          </Text>
                        </Table.Cell>
                        <MoneyCell><Money amount={candidate.amount} /></MoneyCell>
                        <Table.Cell justify="end">
                          <Button size="2" variant="soft" color="gray" loading={link.isPending} onClick={() => choose(candidate.transaction_uuid)}>
                            {candidate.linked_due_date ? 'Move here' : 'Link'}
                          </Button>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table.Root>
              </Box>
              <Box display={{ initial: 'block', sm: 'none' }} className="border-t border-[var(--hairline-soft)]">
                {(candidates.data ?? []).map((candidate) => (
                  <Flex key={candidate.transaction_uuid} align="center" gap="3" py="3" className="border-b border-[var(--hairline-soft)]">
                    <Flex direction="column" gap="1" flexGrow="1" minWidth="0">
                      <Flex justify="between" align="baseline" gap="3">
                        <Text size="2" weight="medium">{candidate.description ?? 'No description'}</Text>
                        <Text size="2" weight="bold" className="whitespace-nowrap"><Money amount={candidate.amount} /></Text>
                      </Flex>
                      <Text as="div" color="gray" className="note-text">
                        {[DateUtils.formatForDisplay(candidate.date), candidate.account, candidate.budget_item].filter(Boolean).join(' · ')}
                        {candidate.linked_due_date && ` · pays the ${DateUtils.formatForDisplay(candidate.linked_due_date)} bill`}
                      </Text>
                    </Flex>
                    <Button size="2" variant="soft" color="gray" loading={link.isPending} onClick={() => choose(candidate.transaction_uuid)}>
                      {candidate.linked_due_date ? 'Move here' : 'Link'}
                    </Button>
                  </Flex>
                ))}
              </Box>
            </>
          )}

          <FormActions>
            <Dialog.Close><Button size="3" variant="soft" color="gray">Close</Button></Dialog.Close>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

interface MarkPaidValues {
  paid_date: string;
  paid_amount: number | null;
  note: string;
}

/** Mark a due date paid without a transaction: paid from an account Nuggets doesn't track. */
export const MarkPaidDialog: React.FC<OccurrenceDialogProps & { today: string }> = ({ occurrence, onClose, today }) => {
  const resolve = useResolveBillOccurrenceMutation();
  const { control, register, handleSubmit, reset, formState: { errors } } = useForm<MarkPaidValues>({
    defaultValues: { paid_date: today, paid_amount: null, note: '' },
  });

  useEffect(() => {
    if (occurrence) reset({ paid_date: today, paid_amount: occurrence.expected, note: occurrence.note ?? '' });
  }, [occurrence, reset, today]);

  const onSubmit = async (values: MarkPaidValues) => {
    if (!occurrence) return;
    try {
      await resolve.mutateAsync({
        occurrenceUuid: occurrence.uuid,
        body: { resolution: 'paid_manually', paid_date: values.paid_date, paid_amount: values.paid_amount, note: values.note || null },
      });
      toast.success(`${occurrence.bill.name} marked paid`);
      onClose();
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t mark it paid'));
    }
  };

  return (
    <Dialog.Root open={!!occurrence} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>Mark paid by hand</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          For a payment Nuggets has no transaction for{occurrence ? `: ${occurrence.bill.name}, due ${DateUtils.formatForDisplay(occurrence.due_date)}` : ''}.
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <Flex direction="column" gap="4">
            <FormSection>
              <FormField label="Paid on" htmlFor="bill-paid-date" labelId="bill-paid-date-label" error={errors.paid_date?.message}>
                <Controller
                  control={control}
                  name="paid_date"
                  rules={{ required: 'Give the date it was paid.', validate: (value) => isTypedDateValid(value) || INVALID_TYPED_DATE_MESSAGE }}
                  render={({ field }) => (
                    <RadixDatePicker
                      id="bill-paid-date"
                      size="3"
                      value={field.value}
                      onChange={field.onChange}
                      aria-labelledby="bill-paid-date-label"
                      aria-describedby={fieldErrorDescribedBy('bill-paid-date', errors.paid_date)}
                    />
                  )}
                />
              </FormField>
              <FormField label="Amount paid" htmlFor="bill-paid-amount" error={errors.paid_amount?.message}>
                <Controller
                  control={control}
                  name="paid_amount"
                  rules={{ validate: (value) => (value != null && value > 0 ? (amountRangeProblem(value) ?? true) : 'Give the amount paid.') }}
                  render={({ field }) => (
                    <CurrencyInput id="bill-paid-amount" {...nullableAmountInput(field.value, field.onChange)} {...fieldErrorProps('bill-paid-amount', errors.paid_amount)} />
                  )}
                />
              </FormField>
              <FormField label="Note" htmlFor="bill-paid-note" span="full">
                <TextArea id="bill-paid-note" size="3" placeholder="Optional: paid in cash, from another account…" {...register('note')} />
              </FormField>
            </FormSection>
            <FormActions>
              <Dialog.Close><Button type="button" size="3" variant="soft" color="gray">Cancel</Button></Dialog.Close>
              <Button type="submit" size="3" loading={resolve.isPending}>Mark paid</Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** Skip a due date this time (a waived or paused bill), so it isn't overdue. */
export const SkipDialog: React.FC<OccurrenceDialogProps> = ({ occurrence, onClose }) => {
  const resolve = useResolveBillOccurrenceMutation();
  const { register, handleSubmit, reset } = useForm<{ note: string }>({ defaultValues: { note: '' } });

  useEffect(() => {
    if (occurrence) reset({ note: occurrence.note ?? '' });
  }, [occurrence, reset]);

  const onSubmit = async ({ note }: { note: string }) => {
    if (!occurrence) return;
    try {
      await resolve.mutateAsync({ occurrenceUuid: occurrence.uuid, body: { resolution: 'skipped', note: note || null } });
      toast.success(`${occurrence.bill.name} skipped this time`);
      onClose();
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t skip it'));
    }
  };

  return (
    <Dialog.Root open={!!occurrence} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Skip this time</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {occurrence && `${occurrence.bill.name}, due ${DateUtils.formatForDisplay(occurrence.due_date)}, won’t count as due or overdue. Later due dates are unchanged.`}
        </Dialog.Description>
        <form onSubmit={handleSubmit(onSubmit)}>
          <Flex direction="column" gap="4">
            <FormSection columns={1}>
              <FormField label="Why" htmlFor="bill-skip-note">
                <TextArea id="bill-skip-note" size="3" placeholder="Optional: waived, paused, credit applied…" {...register('note')} />
              </FormField>
            </FormSection>
            <FormActions>
              <Dialog.Close><Button type="button" size="3" variant="soft" color="gray">Cancel</Button></Dialog.Close>
              <Button type="submit" size="3" loading={resolve.isPending}>Skip</Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/** Assign a bill payment no due date took to one of the bill's due dates, including a future one. */
export const PlacePaymentDialog: React.FC<{ payment: UnplacedBillPayment | null; onClose: () => void }> = ({ payment, onClose }) => {
  const fieldId = `${useId()}-due-date`;
  const dueDates = useBillDueDatesQuery(payment?.bill.uuid ?? null);
  const place = usePlaceBillPaymentMutation();
  // A new payment starts with no due date chosen.
  const [dueDate, setDueDate] = useSeededState<string | null>(() => null, [payment?.transaction_uuid]);

  const submit = async () => {
    if (!payment || !dueDate) return;
    try {
      await place.mutateAsync({ billUuid: payment.bill.uuid, transactionUuid: payment.transaction_uuid, dueDate });
      toast.success(`Assigned to the ${DateUtils.formatForDisplay(dueDate)} ${payment.bill.name} bill`);
      onClose();
    } catch (error) {
      toast.error(errorMessage(error, 'Couldn’t assign that payment'));
    }
  };

  return (
    <Dialog.Root open={!!payment} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="480px">
        <Dialog.Title>Which due date does it pay?</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {payment && `${ledgerMoney(payment.amount)} on ${DateUtils.formatForDisplay(payment.date)}, in ${payment.bill.name}.`}
        </Dialog.Description>
        <Flex direction="column" gap="4">
          {dueDates.isPending ? (
            <PageLoader minHeight="6rem" />
          ) : dueDates.isError ? (
            <Notice tone="danger">{errorMessage(dueDates.error, 'Couldn’t load the due dates.')}</Notice>
          ) : (
            <FormSection columns={1}>
              <FormField label="Due date" htmlFor={fieldId}>
                <Select.Root size="3" value={dueDate ?? undefined} onValueChange={setDueDate}>
                  <Select.Trigger id={fieldId} placeholder="Choose a due date" />
                  <Select.Content>
                    {(dueDates.data ?? []).map((due) => (
                      <Select.Item key={due.due_date} value={due.due_date}>
                        {DateUtils.formatForDisplay(due.due_date)} · {ledgerMoney(due.expected)} · {statusWords[due.status]}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FormField>
            </FormSection>
          )}
          <FormActions>
            <Dialog.Close><Button type="button" size="3" variant="soft" color="gray">Cancel</Button></Dialog.Close>
            <Button size="3" onClick={submit} disabled={!dueDate} loading={place.isPending}>Assign</Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};
