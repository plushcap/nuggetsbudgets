import React from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import toast from 'react-hot-toast';
import { Button } from '@radix-ui/themes';
import { RETIREMENT_SPENDING_CURVES, type RetirementPlan, type RetirementPlanSettings, type RetirementSpendingCurve } from '@nuggets/shared';
import FormCard from '../FormCard';
import FormSection from '../FormSection';
import FormActions from '../FormActions';
import { useFormReset } from '../../hooks/useFormReset';
import { useUpdateRetirementPlanMutation } from '../../hooks/queries/retirement';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { SelectField, TextNumberField, choicesOf, numberText } from './formParts';
import { storedSettings } from './planChanges';
import { SPENDING_CURVE_LABELS } from './retirementText';

const curveSchema = z
  .object({
    spending_curve: z.enum(RETIREMENT_SPENDING_CURVES),
    slow_go_age: numberText('Slow-go age', 50, 120, { decimals: 0 }),
    slow_go_percent: numberText('Slow-go change', -100, 100, { decimals: 3 }),
    no_go_age: numberText('No-go age', 50, 120, { decimals: 0 }),
    no_go_percent: numberText('No-go change', -100, 100, { decimals: 3 }),
    survivor_spending_percent: numberText('Survivor spending', 0, 100, { decimals: 3 }),
  })
  .refine((v) => Number(v.slow_go_age) < Number(v.no_go_age), { message: 'The slow-go age comes before the no-go age', path: ['no_go_age'] });

interface CurveForm {
  spending_curve: RetirementSpendingCurve;
  slow_go_age: string;
  slow_go_percent: string;
  no_go_age: string;
  no_go_percent: string;
  survivor_spending_percent: string;
}

const formOf = (settings: RetirementPlanSettings): CurveForm => ({
  spending_curve: settings.spending_curve,
  slow_go_age: String(settings.phases.slow_go_age),
  slow_go_percent: String(settings.phases.slow_go_percent),
  no_go_age: String(settings.phases.no_go_age),
  no_go_percent: String(settings.phases.no_go_percent),
  survivor_spending_percent: String(settings.survivor_spending_percent),
});

/**
 * Spending in retirement: how the items that follow the curve fall with age, and the share a
 * survivor spends. The plan's settings: saved with the rest of them (a scenario's as its changes).
 */
const SpendingCurveCard: React.FC<{ settings: RetirementPlanSettings; plan: RetirementPlan; base: RetirementPlan; isScenario: boolean }> = ({ settings, plan, base, isScenario }) => {
  const update = useUpdateRetirementPlanMutation();
  const initial = formOf(settings);
  const { control, handleSubmit, reset, formState } = useForm<CurveForm>({ defaultValues: initial, resolver: zodResolver(curveSchema) });
  useFormReset(reset, initial, [JSON.stringify(initial)]);
  const curve = useWatch({ control, name: 'spending_curve' });
  const { errors } = formState;
  const id = (name: string) => `spending-curve-${name}`;

  const save = async (values: CurveForm) => {
    const next: RetirementPlanSettings = {
      ...settings,
      spending_curve: values.spending_curve,
      phases: { slow_go_age: Number(values.slow_go_age), slow_go_percent: Number(values.slow_go_percent), no_go_age: Number(values.no_go_age), no_go_percent: Number(values.no_go_percent) },
      survivor_spending_percent: Number(values.survivor_spending_percent),
    };
    try {
      await update.mutateAsync({ uuid: plan.uuid, data: { settings: storedSettings(next, base, isScenario), if_updated_at: plan.updated_at } });
      toast.success('Spending in retirement saved');
    } catch (err) {
      logger.error({ err }, 'Failed to save the spending curve');
      toast.error(apiErrorMessage(err, 'Couldn’t save it'));
    }
  };

  return (
    <FormCard onSubmit={handleSubmit(save)} label="Spending in retirement">
      <FormSection heading="title" title="Spending in retirement" description="In today’s dollars. For the budget items marked to follow the curve.">
        <SelectField control={control} name="spending_curve" id={id('curve')} label="Spending curve" choices={choicesOf(SPENDING_CURVE_LABELS)} />
        <TextNumberField
          control={control}
          name="survivor_spending_percent"
          id={id('survivor')}
          label="After a death, spending is"
          unit="% of before"
          error={errors.survivor_spending_percent}
        />
        {curve === 'phases' && (
          <>
            <TextNumberField control={control} name="slow_go_age" id={id('slow-age')} label="Slow-go from" unit="age" error={errors.slow_go_age} />
            <TextNumberField control={control} name="slow_go_percent" id={id('slow-percent')} label="Slow-go spending" unit="% change" hint="−10 spends a tenth less" error={errors.slow_go_percent} />
            <TextNumberField control={control} name="no_go_age" id={id('no-age')} label="No-go from" unit="age" error={errors.no_go_age} />
            <TextNumberField control={control} name="no_go_percent" id={id('no-percent')} label="No-go spending" unit="% change" hint="From the go-go years’ spending" error={errors.no_go_percent} />
          </>
        )}
      </FormSection>
      <FormActions>
        <Button type="submit" size="3" loading={formState.isSubmitting}>
          Save
        </Button>
      </FormActions>
    </FormCard>
  );
};

export default SpendingCurveCard;
