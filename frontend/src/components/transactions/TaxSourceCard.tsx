import React, { useId } from 'react';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { Button, Card, Checkbox, Flex, Grid, IconButton, Select, Text } from '@radix-ui/themes';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import CurrencyInput from '../CurrencyInput';
import FormActions from '../FormActions';
import Notice from '../Notice';
import { FormField } from '../FormSection';
import { Money } from '../LedgerMoneyFormat';
import { nullableAmountInput } from '../forms/optionalAmount';
import { ruleSentence } from '../accounts/rothBasisView';
import { usePutTransactionBasis, useTransactionBasisQuery } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { apiErrorMessage } from '../../utils/errors';
import { ROLLOVER_NOTE, hasRollover, newTaxSourceRow, partsFor, remainderNote, taxSourceBody, taxSourceFormOf, taxSourceTotals, taxYearChoices, type TaxSourceForm } from './taxSourceForm';

const NOTE_COLOR = { green: 'green', amber: 'amber', red: 'red' } as const;

/**
 * The Tax source card in a retirement account's transaction's side column: which money it is,
 * part by part (source, tax year, amount), with "Split $x of $y" and the remainder, green at $0
 * and amber otherwise (saving with a remainder is allowed: it shows as untagged). It says when a
 * rule or the plan's split filled it in. Saved through the replace route only; the transaction
 * itself never changes. Nothing shows for another account's transaction. The form's logic is
 * taxSourceForm.ts.
 */
const TaxSourceCard: React.FC<{ transactionUuid: string }> = ({ transactionUuid }) => {
  const ids = useId();
  const query = useTransactionBasisQuery(transactionUuid);
  const put = usePutTransactionBasis();
  const basis = query.data;
  const empty: TaxSourceForm = { rows: [] };
  const { control, handleSubmit, reset } = useForm<TaxSourceForm>({ defaultValues: basis ? taxSourceFormOf(basis) : empty });
  useFormReset(reset, basis ? taxSourceFormOf(basis) : empty, [basis]);
  const rows = useFieldArray({ control, name: 'rows' });
  const watched = useWatch({ control, name: 'rows' }) ?? [];

  if (!basis?.eligible) return null;
  const title = 'Tax source';
  const description = 'Which money this is. Feeds the Roth basis and the retirement plan’s tax.';
  if (basis.ineligible_reason) {
    return (
      <SectionCard label={title} description={description} padded>
        <Text size="2" color="gray">
          {basis.ineligible_reason}
        </Text>
      </SectionCard>
    );
  }
  const { totalCents, usedCents, leftCents } = taxSourceTotals(basis, watched);
  const note = remainderNote(basis, watched);
  const years = taxYearChoices(basis, watched);
  const choices = partsFor(basis);
  const byPlan = basis.entries.length > 0 && basis.entries.every((e) => e.origin === 'default_split');
  const toConfirm = basis.entries.some((e) => e.needs_confirmation);

  const onSubmit = async (form: TaxSourceForm) => {
    const made = taxSourceBody(basis, form);
    if ('problem' in made) {
      toast.error(made.problem);
      return;
    }
    try {
      await put.mutateAsync({ transactionUuid, body: made.body });
      toast.success('Tax source saved');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not save the tax source'));
    }
  };

  return (
    <SectionCard label={title} description={description} padded>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <Flex direction="column" gap="3">
          {basis.rule && (
            <Notice tone="success">Filled in by a rule: {ruleSentence(basis.rule).sentence.replace(/^./, (c) => c.toLowerCase())}.</Notice>
          )}
          {byPlan && <Notice tone="success">Filled in from the retirement plan’s contribution settings for this account.</Notice>}
          {toConfirm && <Notice tone="warn">Check the tax year{byPlan ? ' and the split' : ''}: it was filled in without all it needed, and saving confirms it.</Notice>}
          {rows.fields.map((field, i) => (
            <Card key={field.id} size="1" variant="surface">
              <Flex direction="column" gap="3">
                {/* The part's source, with its remove button at the card's top right; then its year, as wide as "2026" needs, and
                    its amount in the rest. Every field is size 3, as the amount is: 40px, with 16px text on a phone (iOS zooms into less). */}
                <Grid columns="1fr auto" gap="2" align="end">
                  <FormField label="Source" htmlFor={`${ids}-part-${i}`}>
                    <Controller
                      control={control}
                      name={`rows.${i}.part`}
                      render={({ field: f }) => (
                        <Select.Root size="3" value={f.value} onValueChange={f.onChange}>
                          <Select.Trigger id={`${ids}-part-${i}`} className="w-full" />
                          <Select.Content>
                            {choices.map((c) => (
                              <Select.Item key={c.value} value={c.value}>
                                {c.label}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      )}
                    />
                  </FormField>
                  <IconButton type="button" size="3" variant="outline" color="gray" aria-label={`Remove part ${i + 1}`} onClick={() => rows.remove(i)}>
                    <X size={14} />
                  </IconButton>
                </Grid>
                <Grid columns="auto 1fr" gap="2">
                  <FormField label="Tax year" htmlFor={`${ids}-year-${i}`}>
                    <Controller
                      control={control}
                      name={`rows.${i}.taxYear`}
                      render={({ field: f }) => (
                        <Select.Root size="3" value={f.value} onValueChange={f.onChange}>
                          <Select.Trigger id={`${ids}-year-${i}`} className="w-full" />
                          <Select.Content>
                            {years.map((y) => (
                              <Select.Item key={y} value={y}>
                                {y}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select.Root>
                      )}
                    />
                  </FormField>
                  <FormField label="Amount" htmlFor={`${ids}-amount-${i}`}>
                    <Controller
                      control={control}
                      name={`rows.${i}.amount`}
                      render={({ field: f }) => <CurrencyInput id={`${ids}-amount-${i}`} {...nullableAmountInput(f.value, f.onChange)} onBlur={f.onBlur} placeholder="0.00" />}
                    />
                  </FormField>
                </Grid>
                {watched[i]?.part === 'roth_conversion' && (
                  <Controller
                    control={control}
                    name={`rows.${i}.taxable`}
                    render={({ field: f }) => (
                      <Flex direction="column" gap="2">
                        <FormField label="Taxable when converted" htmlFor={`${ids}-taxable-${i}`} hint="Empty: all of it. Only this part owes the 10% within five years.">
                          <CurrencyInput id={`${ids}-taxable-${i}`} {...nullableAmountInput(f.value, f.onChange)} onBlur={f.onBlur} placeholder="All of it" />
                        </FormField>
                        <Text as="label" size="1">
                          <Flex gap="2" align="center">
                            <Checkbox checked={f.value === 0} onCheckedChange={(checked) => f.onChange(checked === true ? 0 : null)} />
                            Converted from after-tax money (a backdoor Roth): none of it taxable
                          </Flex>
                        </Text>
                      </Flex>
                    )}
                  />
                )}
              </Flex>
            </Card>
          ))}
          <Flex>
            <Button
              type="button"
              size="1"
              variant="ghost"
              onClick={() => rows.append(newTaxSourceRow(basis, watched.length === 1 ? 'employer' : 'pre_tax', leftCents > 0 ? leftCents / 100 : null))}
            >
              Add a part
            </Button>
          </Flex>
          <KeyValueList density="compact">
            <KeyValueRow
              label="Split"
              value={
                <>
                  <Money amount={usedCents / 100} /> of <Money amount={totalCents / 100} />
                </>
              }
            />
            <KeyValueRow label="Remainder" tone={NOTE_COLOR[note.tone]} value={<Money amount={leftCents / 100} />} total />
          </KeyValueList>
          <Text size="1" color={NOTE_COLOR[note.tone] === 'green' ? 'gray' : NOTE_COLOR[note.tone]}>
            {note.text}
          </Text>
          {hasRollover(watched) && (
            <Text size="1" color="amber">
              {ROLLOVER_NOTE}
            </Text>
          )}
          <FormActions>
            <Button type="submit" disabled={put.isPending || leftCents < 0}>
              {put.isPending ? 'Saving…' : 'Save tax source'}
            </Button>
          </FormActions>
        </Flex>
      </form>
    </SectionCard>
  );
};

export default TaxSourceCard;
