import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, IconButton, Link as TextLink, Select, Table, Text } from '@radix-ui/themes';
import { Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { TAX_FORM_STATUSES, type TaxFormAnswer, type TaxFormStatus } from '@nuggets/shared';
import { useDeleteTaxFormMutation, useSetTaxFormMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import { apiErrorMessage } from '../../utils/errors';
import { FORM_STATUS_NAMES, formKindName, taxFormBody } from '../../utils/taxFilings';
import EmptyState from '../EmptyState';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../TableCard';
import TaxFormDialog from './TaxFormDialog';

const COLOR = { expected: 'amber', received: 'green', not_needed: 'gray' } as const;
const nameOf = (form: TaxFormAnswer) => `${formKindName(form.form)} from ${form.issuer}`;
/** A W-2 of a job here: recorded, changed and deleted on the W-2s page. */
const isJobsW2 = (form: TaxFormAnswer) => form.form === 'W-2' && form.from_records && form.account_uuid === null;
/** One the records expect is given a uuid when it is first marked: keyed by what it is, its row stays, and so does the focus in it. */
const rowKey = (form: TaxFormAnswer) =>
  form.w2_uuid ?? (form.uuid !== null && !form.from_records ? form.uuid : `${form.form}:${form.account_uuid ?? form.issuer}:${form.person?.uuid ?? ''}`);

interface TaxFormsCardProps {
  filingUuid: string;
  forms: readonly TaxFormAnswer[];
  confirmAsync: UseConfirmationReturn['confirmAsync'];
}

/**
 * The year's forms, each missing, received or not needed. A W-2's follows from the W-2s page, so it
 * links there. One added by hand is changed and removed here. One an account is known to send would
 * be expected again if its row went, so removing it marks it not needed; those are out of the list
 * until asked for.
 */
const TaxFormsCard: React.FC<TaxFormsCardProps> = ({ filingUuid, forms, confirmAsync }) => {
  // The form stays while the dialog closes, so its words don't change on the way out.
  const [dialog, setDialog] = useState<{ open: boolean; form: TaxFormAnswer | null }>({ open: false, form: null });
  const [showNotNeeded, setShowNotNeeded] = useState(false);
  const mark = useSetTaxFormMutation();
  const remove = useDeleteTaxFormMutation();
  const missing = forms.filter((form) => form.status === 'expected').length;
  const notNeeded = forms.filter((form) => form.status === 'not_needed').length;
  const listed = showNotNeeded ? forms : forms.filter((form) => form.status !== 'not_needed');

  const setStatus = async (form: TaxFormAnswer, status: TaxFormStatus) => {
    try {
      await mark.mutateAsync({ uuid: filingUuid, body: taxFormBody(form, { ...form, status }) });
      if (status === 'not_needed') toast.success('Form marked not needed');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t mark the form'));
    }
  };
  const requestDelete = async (form: TaxFormAnswer, formUuid: string) => {
    const confirmed = await confirmAsync({
      title: 'Remove form',
      message: `Remove the ${nameOf(form)} from this year? Its document stays in Documents.`,
      confirmText: 'Remove',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync({ uuid: filingUuid, formUuid });
      toast.success('Form removed');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t remove the form'));
    }
  };

  const removeButton = (form: TaxFormAnswer, onClick: () => void) => (
    <IconButton size="1" variant="ghost" color="gray" aria-label={`Remove ${nameOf(form)}`} onClick={onClick} disabled={remove.isPending || mark.isPending}>
      <Trash2 size={14} />
    </IconButton>
  );
  const actionsOf = (form: TaxFormAnswer) => {
    if (form.from_records) return isJobsW2(form) || form.status === 'not_needed' ? null : removeButton(form, () => void setStatus(form, 'not_needed'));
    const { uuid } = form;
    return (
      <>
        <IconButton size="1" variant="ghost" color="gray" aria-label={`Edit ${nameOf(form)}`} onClick={() => setDialog({ open: true, form })}>
          <Pencil size={14} />
        </IconButton>
        {uuid && removeButton(form, () => void requestDelete(form, uuid))}
      </>
    );
  };

  return (
    <>
      <TableCard
        title="Forms"
        minWidth="0"
        note={forms.length === 0 ? undefined : missing === 0 ? 'All in' : `${missing} missing`}
        actions={
          <Button size="1" variant="soft" onClick={() => setDialog({ open: true, form: null })}>
            Add form
          </Button>
        }
        empty={
          listed.length > 0 ? undefined : notNeeded > 0 ? (
            <EmptyState bare title="No forms needed" description="Every form of this year is marked not needed." />
          ) : (
            <EmptyState bare title="No forms expected yet" description="They appear as the year’s paychecks, accounts and loans do. Add any others yourself." />
          )
        }
        footer={
          notNeeded > 0 && (
            <Flex align="center">
              <Button size="1" variant="ghost" color="gray" aria-expanded={showNotNeeded} onClick={() => setShowNotNeeded((shown) => !shown)}>
                {`${showNotNeeded ? 'Hide' : 'Show'} ${notNeeded} not needed`}
              </Button>
            </Flex>
          )
        }
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Form</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {listed.map((form) => (
            <TableRow key={rowKey(form)} align="center">
              <Table.RowHeaderCell>
                <Flex direction="column">
                  <Text>{formKindName(form.form)}</Text>
                  <Text as="span" color="gray" weight="regular" className="note-text">
                    {[form.issuer, form.person?.name].filter(Boolean).join(' · ')}
                  </Text>
                </Flex>
              </Table.RowHeaderCell>
              <Table.Cell>
                {isJobsW2(form) ? (
                  form.w2_uuid ? (
                    <TextLink asChild size="2">
                      <Link to={`/paychecks/w2s/${form.w2_uuid}`} aria-label={`Received: W-2 from ${form.issuer}`}>
                        Received
                      </Link>
                    </TextLink>
                  ) : (
                    <TextLink asChild size="2">
                      <Link to="/paychecks/w2s/new" aria-label={`Add the W-2 from ${form.issuer}`}>
                        Missing: add it
                      </Link>
                    </TextLink>
                  )
                ) : (
                  <Select.Root size="1" value={form.status} onValueChange={(status) => void setStatus(form, status as TaxFormStatus)} disabled={mark.isPending}>
                    <Select.Trigger variant="soft" color={COLOR[form.status]} aria-label={`${nameOf(form)}: status`} />
                    <Select.Content>
                      {TAX_FORM_STATUSES.map((status) => (
                        <Select.Item key={status} value={status}>
                          {FORM_STATUS_NAMES[status]}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                )}
              </Table.Cell>
              <ActionsCell>{actionsOf(form)}</ActionsCell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>
      <TaxFormDialog filingUuid={filingUuid} form={dialog.form} open={dialog.open} onOpenChange={(open) => setDialog((was) => ({ ...was, open }))} />
    </>
  );
};

export default TaxFormsCard;
