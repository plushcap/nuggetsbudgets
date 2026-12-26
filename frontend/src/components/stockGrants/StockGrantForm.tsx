import React, { useId, useMemo, useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, useNavigate } from 'react-router-dom';
import { Box, Button, Flex, Grid, IconButton, Link as TextLink, Select, Text, TextArea, TextField } from '@radix-ui/themes';
import { Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { STOCK_VESTS_MAX, type StockGrant } from '@nuggets/shared';
import { useCreateStockGrantMutation, useEmployersQuery, useHouseholdPeopleQuery, useUpdateStockGrantMutation } from '../../hooks/queries';
import { useSecuritiesQuery } from '../../hooks/queries/investments';
import type { StockGrantFormData } from '../../types/forms';
import { decimalTextProblem } from '../../utils/decimalText';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage, errorCode } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { SHARE_PLACES, nextVestRow, scheduledShares, stockGrantBody } from '../../utils/stockGrants';
import FormActions from '../FormActions';
import FormCard from '../FormCard';
import FormSection, { FormField, fieldHintId } from '../FormSection';
import PageLoader from '../PageLoader';
import RadixDatePicker from '../RadixDatePicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { requiredDay } from '../forms/typedDates';
import FormSelectRoot from '../forms/FormSelectRoot';
import { EmployerField, NoHouseholdPeopleNotice, PersonField } from '../payRecords/PayRecordFields';
import EmployerDialog from '../paychecks/EmployerDialog';

const shareText = z.string().superRefine((text, ctx) => {
  const problem = decimalTextProblem(text, SHARE_PLACES);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** The form's own checks, before anything is sent; the server checks the same and more. */
const stockGrantFormSchema = z
  .object({
    person_uuid: z.string().min(1, 'Choose whose grant it is.'),
    employer_uuid: z.string().min(1, 'Choose the employer.'),
    security_uuid: z.string().min(1, 'Choose the stock.'),
    grant_date: requiredDay('Pick the day it was granted.'),
    grant_number: z.string().max(60, 'A grant number must be 60 characters or fewer.'),
    shares: shareText,
    vests: z.array(z.object({ uuid: z.string().nullable(), vest_date: requiredDay('Pick the day it vests.'), shares: shareText })),
    notes: z.string().max(1000, 'Notes must be 1000 characters or fewer.'),
  })
  .superRefine((form, ctx) => {
    const seen = new Set<string>();
    form.vests.forEach((vest, index) => {
      if (vest.vest_date !== '' && seen.has(vest.vest_date)) ctx.addIssue({ code: 'custom', path: ['vests', index, 'vest_date'], message: 'Another vest is on this day: add their shares together.' });
      seen.add(vest.vest_date);
    });
    if (scheduledShares(form)?.over) ctx.addIssue({ code: 'custom', path: ['shares'], message: 'The vests below add up to more shares than this.' });
  });

interface StockGrantFormProps {
  /** The grant being edited; left out to add one. */
  grant?: StockGrant;
  initial: StockGrantFormData;
  cancelPath: string;
}

/**
 * The add and edit form of a stock grant: whose it is, from whom, of what stock, the day and the
 * shares, then its vests, a day and a share count each. Saving replaces the whole grant; a vest
 * that was there keeps what is recorded on it, one taken out goes.
 */
const StockGrantForm: React.FC<StockGrantFormProps> = ({ grant, initial, cancelPath }) => {
  const navigate = useNavigate();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const create = useCreateStockGrantMutation();
  const update = useUpdateStockGrantMutation();
  const [addingEmployer, setAddingEmployer] = useState(false);
  const peopleQuery = useHouseholdPeopleQuery();
  const employersQuery = useEmployersQuery(true);
  const securitiesQuery = useSecuritiesQuery();
  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    setError,
    formState: { errors },
  } = useForm<StockGrantFormData>({ defaultValues: initial, resolver: zodResolver(stockGrantFormSchema) });
  const vests = useFieldArray({ control, name: 'vests' });
  const employerUuid = useWatch({ control, name: 'employer_uuid' });
  const [shares, rows] = useWatch({ control, name: ['shares', 'vests'] });
  const schedule = scheduledShares({ shares, vests: rows });

  const allEmployers = employersQuery.data ?? EMPTY_LIST;
  const employers = useMemo(() => allEmployers.filter((e) => !e.archived || e.uuid === employerUuid), [allEmployers, employerUuid]);
  // The grant's own stock even when it is no longer among the active ones.
  const securities = useMemo(() => {
    const list = (securitiesQuery.data ?? []).map(({ uuid, ticker, name }) => ({ uuid, ticker, name }));
    return grant && !list.some((s) => s.uuid === grant.security.uuid) ? [grant.security, ...list] : list;
  }, [securitiesQuery.data, grant]);

  const save = async (values: StockGrantFormData) => {
    try {
      const body = stockGrantBody(values);
      const saved = grant ? await update.mutateAsync({ uuid: grant.uuid, body }) : await create.mutateAsync(body);
      toast.success(grant ? 'Stock grant saved' : 'Stock grant added');
      navigate(`/paychecks/stock-grants/${saved.grant.uuid}`);
    } catch (error) {
      logger.error({ err: error, grantUuid: grant?.uuid }, 'Failed to save stock grant');
      if (errorCode(error) === 'GRANT_NUMBER_TAKEN') {
        setError('grant_number', { message: apiErrorMessage(error, 'There is a grant with this number already.') }, { shouldFocus: true });
        return;
      }
      toast.error(apiErrorMessage(error, 'Failed to save the stock grant'));
    }
  };

  if (peopleQuery.isLoading || employersQuery.isLoading || securitiesQuery.isLoading) return <PageLoader label="Loading the form…" />;
  const people = peopleQuery.data?.people ?? EMPTY_LIST;

  return (
    <>
      <FormCard onSubmit={(event) => void handleSubmit(save)(event)} label={grant ? 'Edit stock grant' : 'Add stock grant'}>
        <FormSection title="The grant">
          {people.length === 0 && <NoHouseholdPeopleNotice record="stock grant" />}
          <Controller
            control={control}
            name="person_uuid"
            render={({ field }) => <PersonField id={id('person')} label="Whose it is" people={people} value={field.value} onValueChange={field.onChange} error={errors.person_uuid} />}
          />
          <Controller
            control={control}
            name="employer_uuid"
            render={({ field }) => (
              <EmployerField id={id('employer')} employers={employers} value={field.value} onValueChange={field.onChange} error={errors.employer_uuid} onAddEmployer={() => setAddingEmployer(true)} />
            )}
          />
          <FormField
            label="Stock"
            htmlFor={id('stock')}
            required
            error={errors.security_uuid?.message}
            hint={
              <>
                Not listed? Add it in{' '}
                <TextLink asChild>
                  <Link to="/investments/securities">Securities</Link>
                </TextLink>
                .
              </>
            }
          >
            <Controller
              control={control}
              name="security_uuid"
              render={({ field }) => (
                <FormSelectRoot size="3" value={field.value} onValueChange={field.onChange}>
                  <Select.Trigger id={id('stock')} placeholder="Choose the stock" {...fieldErrorProps(id('stock'), errors.security_uuid, fieldHintId(id('stock')))} />
                  <Select.Content>
                    {securities.map((s) => (
                      <Select.Item key={s.uuid} value={s.uuid}>
                        {`${s.ticker} · ${s.name}`}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </FormSelectRoot>
              )}
            />
          </FormField>
          <FormField label="Granted on" labelId={id('date-label')} htmlFor={id('date')} required error={errors.grant_date?.message}>
            <Controller
              control={control}
              name="grant_date"
              render={({ field }) => (
                <RadixDatePicker
                  id={id('date')}
                  aria-labelledby={id('date-label')}
                  aria-describedby={fieldErrorDescribedBy(id('date'), errors.grant_date)}
                  value={field.value}
                  onChange={field.onChange}
                  placeholder="Pick the grant date"
                  size="3"
                />
              )}
            />
          </FormField>
          <FormField label="Shares granted" htmlFor={id('shares')} required error={errors.shares?.message}>
            <TextField.Root id={id('shares')} size="3" inputMode="decimal" autoComplete="off" {...register('shares')} {...fieldErrorProps(id('shares'), errors.shares)} />
          </FormField>
          <FormField label="Grant number" htmlFor={id('number')} error={errors.grant_number?.message} hint="Optional: the employer’s own number for it.">
            <TextField.Root id={id('number')} size="3" autoComplete="off" maxLength={60} {...register('grant_number')} {...fieldErrorProps(id('number'), errors.grant_number, fieldHintId(id('number')))} />
          </FormField>
        </FormSection>

        <FormSection title="Vests" columns={1} description="The day each part becomes yours, and how many shares, from the grant’s vesting schedule. Past ones too.">
          {vests.fields.map((row, index) => {
            const rowErrors = errors.vests?.[index];
            const at = (name: string) => id(`vest-${row.id}-${name}`);
            return (
              <Box key={row.id} role="group" aria-label={`Vest ${index + 1}`}>
                <Flex gap="3" align="end">
                  <Box flexGrow="1">
                    <Grid columns={{ initial: '1', sm: '2' }} gap="3">
                      <FormField label="Vests on" labelId={at('date-label')} htmlFor={at('date')} required error={rowErrors?.vest_date?.message}>
                        <Controller
                          control={control}
                          name={`vests.${index}.vest_date`}
                          render={({ field }) => (
                            <RadixDatePicker
                              id={at('date')}
                              aria-labelledby={at('date-label')}
                              aria-describedby={fieldErrorDescribedBy(at('date'), rowErrors?.vest_date)}
                              value={field.value}
                              onChange={field.onChange}
                              size="3"
                            />
                          )}
                        />
                      </FormField>
                      <FormField label="Shares" htmlFor={at('shares')} required error={rowErrors?.shares?.message}>
                        <TextField.Root id={at('shares')} size="3" inputMode="decimal" autoComplete="off" {...register(`vests.${index}.shares`)} {...fieldErrorProps(at('shares'), rowErrors?.shares)} />
                      </FormField>
                    </Grid>
                  </Box>
                  <IconButton type="button" size="3" variant="ghost" color="gray" aria-label={`Remove vest ${index + 1}`} onClick={() => vests.remove(index)}>
                    <Trash2 size={16} />
                  </IconButton>
                </Flex>
              </Box>
            );
          })}
          <Flex align="center" gap="3" wrap="wrap">
            <Button type="button" size="2" variant="soft" onClick={() => vests.append(nextVestRow(getValues()))} disabled={vests.fields.length >= STOCK_VESTS_MAX}>
              <Plus size={14} aria-hidden="true" />
              Add a vest
            </Button>
            {schedule && rows.length > 0 && (
              <Text size="2" color={schedule.over ? 'red' : 'gray'} aria-live="polite">
                {schedule.over ? `${schedule.left} shares too many` : schedule.left === '0' ? 'Every share is scheduled' : `${schedule.scheduled} scheduled, ${schedule.left} still to add`}
              </Text>
            )}
          </Flex>
        </FormSection>

        <FormSection title="Notes" columns={1}>
          <FormField label="Notes" htmlFor={id('notes')} error={errors.notes?.message}>
            <TextArea id={id('notes')} size="3" rows={3} maxLength={1000} {...register('notes')} {...fieldErrorProps(id('notes'), errors.notes)} />
          </FormField>
        </FormSection>
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(cancelPath)}>
            Cancel
          </Button>
          <Button size="3" type="submit" loading={create.isPending || update.isPending}>
            {grant ? 'Save changes' : 'Add stock grant'}
          </Button>
        </FormActions>
      </FormCard>
      {/* Outside the form: a submit in the dialog's own form would reach this one through React's tree. */}
      <EmployerDialog
        open={addingEmployer}
        employer={null}
        onClose={() => setAddingEmployer(false)}
        onSaved={(saved) => setValue('employer_uuid', saved.uuid, { shouldDirty: true, shouldValidate: true })}
      />
    </>
  );
};

export default StockGrantForm;
