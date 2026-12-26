import React, { useMemo } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, Select } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { plural, type StockGrant } from '@nuggets/shared';
import { useStockGrantLastDayMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import { apiErrorMessage } from '../../utils/errors';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import RadixDatePicker from '../RadixDatePicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';
import { optionalDay } from '../forms/typedDates';
import FormSelectRoot from '../forms/FormSelectRoot';

interface LastDayForm {
  job: string;
  last_day: string;
}

const schema = z.object({
  job: z.string().min(1, 'Choose the job.'),
  last_day: optionalDay,
});

/** Each person and employer the grants name, as one choice. */
function jobsOf(grants: readonly StockGrant[]) {
  const jobs = new Map<string, { key: string; person_uuid: string; employer_uuid: string; label: string; last_day: string }>();
  for (const grant of grants) {
    const key = `${grant.person.uuid}:${grant.employer.uuid}`;
    const job = jobs.get(key) ?? { key, person_uuid: grant.person.uuid, employer_uuid: grant.employer.uuid, label: `${grant.person.name} at ${grant.employer.name}`, last_day: '' };
    // The day recorded already: every vest it forfeited has it.
    job.last_day = grant.vests.find((vest) => vest.forfeited_on !== null)?.forfeited_on ?? job.last_day;
    jobs.set(key, job);
  }
  return [...jobs.values()];
}

/**
 * The last day someone worked for an employer: every vest after it is marked forfeited, on all of
 * that person's grants there. Clearing the day brings them back.
 */
const LastDayDialog: React.FC<{ grants: readonly StockGrant[]; open: boolean; onOpenChange: (open: boolean) => void }> = ({ grants, open, onOpenChange }) => {
  const save = useStockGrantLastDayMutation();
  const jobs = useMemo(() => jobsOf(grants), [grants]);
  const only = jobs.length === 1 ? jobs[0] : undefined;
  const defaults: LastDayForm = { job: only?.key ?? '', last_day: only?.last_day ?? '' };
  const {
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<LastDayForm>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open]);

  const submit = async ({ job: key, last_day }: LastDayForm) => {
    const job = jobs.find((j) => j.key === key);
    if (!job) return;
    try {
      const { forfeited } = await save.mutateAsync({ person_uuid: job.person_uuid, employer_uuid: job.employer_uuid, last_day: last_day || null });
      if (last_day === '') toast.success('Last day cleared');
      else if (forfeited === 0) toast('No vests come after that day, so there was nothing to forfeit.');
      else toast.success(`${plural(forfeited, 'vest', 'vests')} forfeited`);
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the last day'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="460px">
        <Dialog.Title>Last day at a job</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          Vests after this day are marked forfeited; the day is kept on them. To try out a layoff that hasn’t happened, use a retirement scenario instead.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Job" htmlFor="last-day-job" required error={errors.job?.message}>
              <Controller
                control={control}
                name="job"
                render={({ field }) => (
                  <FormSelectRoot
                    size="3"
                    value={field.value}
                    onValueChange={(key) => {
                      field.onChange(key);
                      setValue('last_day', jobs.find((job) => job.key === key)?.last_day ?? '');
                    }}
                  >
                    <Select.Trigger id="last-day-job" placeholder="Choose the job" {...fieldErrorProps('last-day-job', errors.job)} />
                    <Select.Content>
                      {jobs.map((job) => (
                        <Select.Item key={job.key} value={job.key}>
                          {job.label}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </FormSelectRoot>
                )}
              />
            </FormField>
            <FormField label="Last day" labelId="last-day-label" htmlFor="last-day" error={errors.last_day?.message} hint="Leave it empty to bring the forfeited vests back.">
              <Controller
                control={control}
                name="last_day"
                render={({ field }) => (
                  <RadixDatePicker
                    id="last-day"
                    aria-labelledby="last-day-label"
                    aria-describedby={fieldErrorDescribedBy('last-day', errors.last_day, fieldHintId('last-day'))}
                    value={field.value}
                    onChange={field.onChange}
                    clearable
                    size="3"
                  />
                )}
              />
            </FormField>
            <FormActions>
              <Dialog.Close>
                <Button size="3" type="button" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button size="3" type="submit" loading={save.isPending}>
                Save
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default LastDayDialog;
