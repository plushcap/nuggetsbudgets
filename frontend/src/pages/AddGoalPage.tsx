import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { UNREADABLE_REQUIRED_AMOUNT_MESSAGE, withUnreadableAmounts } from '../components/forms/optionalAmount';
import { goalCreateSchema } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { compareCalendarDates } from '../utils/dateUtils';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useNavigate } from 'react-router-dom';
import { useCreateGoalMutation, useUploadGoalImageMutation } from '../hooks/queries/goals';
import toast from 'react-hot-toast';
import PageHeader from '../components/PageHeader';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import { Button } from '@radix-ui/themes';
import GoalFormFields, { type GoalFormData, createDefaultGoalForm } from '../components/forms/GoalFormFields';
import PageContainer from '../components/PageContainer';

const AddGoalPage: React.FC = () => {
  const navigate = useNavigate();
  const createGoalMutation = useCreateGoalMutation();
  const uploadGoalImageMutation = useUploadGoalImageMutation();
  const loading = createGoalMutation.isPending || uploadGoalImageMutation.isPending;

  // Image (File) kept outside RHF; uploaded separately after the goal is created.
  const [goalImage, setGoalImage] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  const { today } = useHouseholdToday();
  const form = useForm<GoalFormData>({
    defaultValues: createDefaultGoalForm(),
    resolver: withUnreadableAmounts(zodResolver(goalCreateSchema), { target_amount: UNREADABLE_REQUIRED_AMOUNT_MESSAGE }) as never,
  });
  const { handleSubmit, getValues } = form;

  // GoalFormFields has checked it (imageUploadProblem), and says beside the button why not.
  const handleImageChange = (file: File) => {
    setGoalImage(file);
    const reader = new FileReader();
    reader.onloadend = () => setImagePreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const removeImage = () => {
    setGoalImage(null);
    setImagePreview(null);
  };

  const onSubmit = async () => {
    // name / target_amount (> 0) / target_date are validated by goalCreateSchema.
    // The future-date check stays here (it's not part of the API schema).
    const formData = { ...getValues(), goal_image: goalImage };

    // Calendar days, compared as such, against the household's day: today itself is allowed.
    if (compareCalendarDates(formData.target_date, today) < 0) {
      toast.error('Target date must be in the future');
      return;
    }

    try {
      const response = await createGoalMutation.mutateAsync(formData);
      const newGoal = response.goal;

      if (formData.goal_image instanceof File) {
        try {
          await uploadGoalImageMutation.mutateAsync({ uuid: newGoal.uuid, formData: formData.goal_image });
        } catch (error) {
          logger.error({ err: error }, 'Failed to upload goal image');
          toast.error('Goal created but image upload failed');
        }
      }

      toast.success('Goal created successfully!');
      navigate('/goals');
    } catch (error) {
      logger.error({ err: error }, 'Failed to create goal');
      toast.error('Failed to create goal');
    }
  };

  return (
    <PageContainer width="form">
      <PageHeader
        eyebrow="Planning · Goals"
        title="New goal"
        subtitle="Something you’re saving toward. Link the accounts it is saved in once it is created."
        backPath="/goals"
        backLabel="Back to goals"
      />

      <FormCard onSubmit={handleSubmit(onSubmit)}>
        <GoalFormFields
          form={form}
          imagePreview={imagePreview}
          onImageChange={handleImageChange}
          onRemoveImage={removeImage}
          mode="add"
        />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate('/goals')}>
            Cancel
          </Button>
          <Button size="3" type="submit" disabled={loading} loading={loading}>
            Create goal
          </Button>
        </FormActions>
      </FormCard>
    </PageContainer>
  );
};

export default AddGoalPage;
