import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { merchantCreateSchema, type MerchantRuleMatches } from '@nuggets/shared';
import type { Tag } from '../services/api';
import { createMerchantRule } from '../services/api';
import { useCreateMerchantMutation, useTagsQuery } from '../hooks/queries';
import { useApplyRuleMatches, useConfirmedTake } from '../hooks/useApplyRuleMatches';
import { useConfirmation } from '../hooks/useConfirmation';
import { useMerchantImageUpload } from '../hooks/useMerchantImageUpload';
import { useNameRuleSuggestion } from '../hooks/useNameRuleSuggestion';
import ConfirmationDialog from '../components/ConfirmationDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer from '../components/PageContainer';
import FormCard from '../components/FormCard';
import FormActions from '../components/FormActions';
import MerchantFormFields, { type MerchantFormData, createDefaultMerchantForm } from '../components/forms/MerchantFormFields';
import MerchantImageField from '../components/merchants/MerchantImageField';
import MerchantNameRuleField from '../components/merchants/MerchantNameRuleField';
import { merchantFields, merchantPaths } from '../components/merchants/merchantFields';
import { takeConfirmation, takeableCount } from '../components/merchants/ruleTakeText';
import { EMPTY_LIST } from '../utils/emptyList';
import { errorMessage } from '../utils/errors';

/**
 * A new merchant: its logo (uploaded once the merchant is saved), details, auto-tag and
 * instructions, and a matching rule suggested from its name. Saving creates the merchant, then
 * the rule (the routes can't do both at once), then gives it the rule's matches when asked: when
 * some are under merchants the import created, it asks first (naming what moves and what is
 * merged away) and takes them in one request, as counted. When the rule or the apply fails, the
 * merchant stays, the message says what was and wasn't done, and the page goes on to the
 * merchant's rules.
 */
const AddMerchantPage: React.FC = () => {
  const navigate = useNavigate();
  const [autoTag, setAutoTag] = useState<Tag | null>(null);
  const [saving, setSaving] = useState(false);
  const image = useMerchantImageUpload();
  const createMerchantMutation = useCreateMerchantMutation();
  const { data: tags = EMPTY_LIST } = useTagsQuery();

  const form = useForm<MerchantFormData>({
    defaultValues: createDefaultMerchantForm(),
    resolver: zodResolver(merchantCreateSchema) as never,
  });
  const { handleSubmit, getValues, control } = form;
  const name = useWatch({ control, name: 'name' }) ?? '';
  const ruleSuggestion = useNameRuleSuggestion(name);
  const applyMatches = useApplyRuleMatches();
  const { confirmAsync, dialogProps } = useConfirmation();
  const takeMatches = useConfirmedTake(confirmAsync, { confirmText: 'Move them', cancelText: 'Not now' });

  /**
   * The rule, once the merchant is saved, and its matches when asked (`take`: the count to take
   * them by, when some are under auto-created merchants); false when either failed (and said so).
   */
  const saveRule = async (merchant: { uuid: string; name: string }, take: MerchantRuleMatches | null): Promise<boolean> => {
    const rule = ruleSuggestion.ruleToSave;
    if (!rule) return true;
    try {
      await createMerchantRule(merchant.uuid, rule);
    } catch (error) {
      toast.error(`${merchant.name} was added, but its rule wasn’t: ${errorMessage(error, 'it could not be saved')}. Add it on this page.`, { duration: 10000 });
      return false;
    }
    if (!ruleSuggestion.applyNow) {
      toast.success('Merchant and rule added');
      return true;
    }
    try {
      const matched = { method: rule.method, text: rule.matching_text };
      // Confirmed before saving; asked again only when the matches changed meanwhile.
      const result = take ? await takeMatches(merchant, matched, take, { asked: true }) : await applyMatches(merchant, matched);
      toast.success(result ? `Merchant and rule added. ${result.message}` : 'Merchant and rule added');
      return true;
    } catch (error) {
      toast.error(`${merchant.name} and its rule were added, but giving it the matching transactions failed: ${errorMessage(error, 'try Find transactions on this page')}.`, { duration: 10000 });
      return false;
    }
  };

  const onSubmit = async () => {
    // Nothing is saved while the rule to add with it can't be.
    if (ruleSuggestion.blocked) {
      toast.error(ruleSuggestion.blocked);
      return;
    }
    let merchant;
    let take: MerchantRuleMatches | null = null;
    try {
      setSaving(true);
      // A rule changed since it was last counted is counted now: one that would also take other
      // merchants' transactions isn't saved without the person having seen that.
      let stop: string | null;
      try {
        stop = await ruleSuggestion.checkBeforeSave();
      } catch (error) {
        stop = `Couldn’t check the rule, so nothing was saved: ${errorMessage(error, 'try again')}`;
      }
      if (stop) {
        toast.error(stop);
        setSaving(false);
        return;
      }
      // Matches under auto-created merchants move, and those merchants may be merged away: asked
      // first, from the count the take is then checked against.
      if (ruleSuggestion.ruleToSave && ruleSuggestion.applyNow) {
        let count: MerchantRuleMatches | null;
        try {
          count = await ruleSuggestion.countForSave();
        } catch (error) {
          toast.error(`Couldn’t check the rule, so nothing was saved: ${errorMessage(error, 'try again')}`);
          setSaving(false);
          return;
        }
        if (count && count.autoCreatedCount > 0 && takeableCount(count) - count.closedCount > 0) {
          const confirmation = takeConfirmation(count, getValues().name.trim() || 'the merchant');
          const confirmed = await confirmAsync({ ...confirmation, variant: 'warning', confirmText: 'Add and move', cancelText: 'Cancel' });
          if (!confirmed) {
            setSaving(false);
            return;
          }
          take = count;
        }
      }
      merchant = await createMerchantMutation.mutateAsync(merchantFields(getValues(), autoTag?.id ?? null, 'omit'));
      await image.uploadFor(merchant, 'Merchant created but image upload failed');
    } catch (error) {
      toast.error(errorMessage(error, 'Failed to create merchant'));
      setSaving(false);
      return;
    }
    try {
      if (!ruleSuggestion.ruleToSave) {
        toast.success('Merchant created successfully');
        navigate(merchantPaths.list);
        return;
      }
      // The merchant is saved: whatever happens to the rule, it stays.
      navigate((await saveRule(merchant, take)) ? merchantPaths.list : merchantPaths.rules(merchant));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer width="form">
      <SettingsPageHeader eyebrow="Settings · Merchants" title="Add merchant" backPath={merchantPaths.list} />

      <FormCard onSubmit={handleSubmit(onSubmit)}>
        <MerchantFormFields
          form={form}
          tags={tags}
          autoTag={autoTag}
          onAutoTagChange={setAutoTag}
          imageSlot={<MerchantImageField upload={image} />}
        />
        <MerchantNameRuleField suggestion={ruleSuggestion} hasName={name.trim() !== ''} />
        <FormActions>
          <Button size="3" type="button" variant="soft" color="gray" onClick={() => navigate(merchantPaths.list)}>
            Cancel
          </Button>
          <Button size="3" type="submit" disabled={saving} loading={saving}>
            Add merchant
          </Button>
        </FormActions>
      </FormCard>
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default AddMerchantPage;
