import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, IconButton, Link as TextLink, Select, Table, Text } from '@radix-ui/themes';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { TAX_FORM_STATUSES, type TaxFormAnswer, type TaxFormStatus } from '@nuggets/shared';
import { useDeleteTaxFormMutation, useSetTaxFormMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { FORM_STATUS_NAMES } from '../../utils/taxFilings';
import EmptyState from '../EmptyState';
import TableCard, { TableRow } from '../TableCard';
import AddTaxFormDialog from './AddTaxFormDialog';

const COLOR = { expected: 'amber', received: 'green', not_needed: 'gray' } as const;
const nameOf = (form: TaxFormAnswer) => `${form.form === 'other' ? 'Other form' : form.form} from ${form.issuer}`;

/**
 * The year's forms, each missing, received or not needed. A W-2's follows from the W-2s page, so it
 * links there; the others are marked here. Only a form added by hand can be taken off.
 */
const TaxFormsCard: React.FC<{ filingUuid: string; forms: readonly TaxFormAnswer[] }> = ({ filingUuid, forms }) => {
  const [adding, setAdding] = useState(false);
  const mark = useSetTaxFormMutation();
  const remove = useDeleteTaxFormMutation();
  const missing = forms.filter((form) => form.status === 'expected').length;

  const setStatus = async (form: TaxFormAnswer, status: TaxFormStatus) => {
    try {
      await mark.mutateAsync({
        uuid: filingUuid,
        body: { ...(form.uuid ? { uuid: form.uuid } : {}), form: form.form, status, ...(form.account_uuid ? { account_uuid: form.account_uuid } : { issuer: form.issuer }) },
      });
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t mark the form'));
    }
  };
  const takeOff = async (formUuid: string) => {
    try {
      await remove.mutateAsync({ uuid: filingUuid, formUuid });
      toast.success('Form removed');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t remove the form'));
    }
  };

  return (
    <>
      <TableCard
        title="Forms"
        minWidth="0"
        note={forms.length === 0 ? undefined : missing === 0 ? 'All in' : `${missing} missing`}
        actions={
          <Button size="1" variant="soft" onClick={() => setAdding(true)}>
            Add form
          </Button>
        }
        empty={forms.length === 0 ? <EmptyState bare title="No forms expected yet" description="They appear as the year’s paychecks, accounts and loans do. Add any others yourself." /> : undefined}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Form</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {forms.map((form) => (
            <TableRow key={form.uuid ?? form.w2_uuid ?? `${form.form}:${form.account_uuid ?? form.issuer}:${form.person?.uuid ?? ''}`} align="center">
              <Table.RowHeaderCell>
                <Flex direction="column">
                  <Text>{form.form === 'other' ? 'Other form' : form.form}</Text>
                  <Text as="span" color="gray" weight="regular" className="note-text">
                    {[form.issuer, form.person?.name].filter(Boolean).join(' · ')}
                  </Text>
                </Flex>
              </Table.RowHeaderCell>
              <Table.Cell>
                {form.form === 'W-2' && form.from_records ? (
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
                  <Flex align="center" gap="3">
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
                    {!form.from_records && form.uuid && (
                      <IconButton size="1" variant="ghost" color="gray" aria-label={`Remove ${nameOf(form)}`} onClick={() => void takeOff(form.uuid as string)} disabled={remove.isPending}>
                        <Trash2 size={14} />
                      </IconButton>
                    )}
                  </Flex>
                )}
              </Table.Cell>
            </TableRow>
          ))}
        </Table.Body>
      </TableCard>
      <AddTaxFormDialog filingUuid={filingUuid} open={adding} onOpenChange={setAdding} />
    </>
  );
};

export default TaxFormsCard;
