import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Dialog, Flex, IconButton, Text, TextField } from '@radix-ui/themes';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { ORDER_NUMBER_PLACEHOLDER, storeCreateSchema, type Store } from '@nuggets/shared';
import { useMerchantsQuery, useSaveStoreMutation } from '../../hooks/queries';
import { useFormReset } from '../../hooks/useFormReset';
import type { StoreFields } from '../../services/api';
import { EMPTY_LIST } from '../../utils/emptyList';
import { apiErrorMessage } from '../../utils/errors';
import FormActions from '../FormActions';
import { FormField, fieldHintId } from '../FormSection';
import RadixMerchantSelector from '../RadixMerchantSelector';
import { fieldErrorDescribedBy, fieldErrorProps } from '../forms/FieldError';

interface StoreForm {
  name: string;
  order_link: string;
  merchants: { uuid: string; name: string }[];
}

/** What the server checks of each field, on the text as typed: the server trims and reads it. */
const checked = (field: 'name' | 'order_link') =>
  z.string().superRefine((value, context) => {
    const result = storeCreateSchema.shape[field].safeParse(value);
    if (!result.success) context.addIssue({ code: 'custom', message: result.error.issues[0]?.message ?? 'Check this field' });
  });
const schema = z.object({ name: checked('name'), order_link: checked('order_link'), merchants: z.array(z.object({ uuid: z.string(), name: z.string() })) });

/** A store: its name, the link to an order there, and the merchants its charges come in under. `store` null adds one. */
const StoreDialog: React.FC<{ store: Store | null; open: boolean; onOpenChange: (open: boolean) => void }> = ({ store, open, onOpenChange }) => {
  const save = useSaveStoreMutation();
  const { data: merchants = EMPTY_LIST } = useMerchantsQuery({ lite: true }, { enabled: open });
  const defaults: StoreForm = { name: store?.name ?? '', order_link: store?.order_link ?? '', merchants: store?.merchants ?? [] };
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<StoreForm>({ defaultValues: defaults, resolver: zodResolver(schema) });
  useFormReset(reset, defaults, [open]);

  const submit = async ({ name, order_link, merchants: chosen }: StoreForm) => {
    const fields: StoreFields = { name, order_link, merchant_uuids: chosen.map((merchant) => merchant.uuid) };
    try {
      await save.mutateAsync({ uuid: store?.uuid ?? null, fields });
      toast.success(store ? 'Store saved' : 'Store added');
      onOpenChange(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t save the store'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>{store ? `Edit ${store.name}` : 'Add a store'}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          The merchants tell Nuggets which transactions to look for its orders’ charges among.
        </Dialog.Description>
        <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
          <Flex direction="column" gap="4">
            <FormField label="Name" htmlFor="store-name" required error={errors.name?.message}>
              <TextField.Root id="store-name" size="3" maxLength={100} {...register('name')} {...fieldErrorProps('store-name', errors.name)} />
            </FormField>
            <FormField
              label="Link to an order"
              htmlFor="store-order-link"
              error={errors.order_link?.message}
              hint={`An order’s address at the store, with ${ORDER_NUMBER_PLACEHOLDER} where its number goes. Each order then opens there.`}
            >
              <TextField.Root
                id="store-order-link"
                size="3"
                type="url"
                placeholder={`https://store.example/orders/${ORDER_NUMBER_PLACEHOLDER}`}
                {...register('order_link')}
                {...fieldErrorProps('store-order-link', errors.order_link, fieldHintId('store-order-link'))}
              />
            </FormField>
            <Controller
              control={control}
              name="merchants"
              render={({ field }) => (
                <FormField label="Merchants" labelId="store-merchants-label" htmlFor="store-merchants" hint="A merchant belongs to one store: adding it here takes it from another.">
                  <Flex direction="column" gap="2">
                    {field.value.map((merchant) => (
                      <Flex key={merchant.uuid} align="center" justify="between" gap="2" px="3" py="1" className="rounded-[var(--radius-2)] bg-[var(--surface-subtle)]">
                        <Text size="2" className="min-w-0 break-words">
                          {merchant.name}
                        </Text>
                        <IconButton type="button" size="2" variant="ghost" color="gray" aria-label={`Remove ${merchant.name}`} onClick={() => field.onChange(field.value.filter((one) => one.uuid !== merchant.uuid))}>
                          <X size={14} aria-hidden="true" />
                        </IconButton>
                      </Flex>
                    ))}
                    <RadixMerchantSelector
                      id="store-merchants"
                      aria-labelledby="store-merchants-label"
                      aria-describedby={fieldErrorDescribedBy('store-merchants', undefined, fieldHintId('store-merchants'))}
                      value=""
                      onChange={() => {}}
                      onSelectMerchant={(merchant) => {
                        if (merchant) field.onChange([...field.value, { uuid: merchant.uuid, name: merchant.name }]);
                      }}
                      merchants={merchants.filter((merchant) => !field.value.some((one) => one.uuid === merchant.uuid))}
                      placeholder="Add a merchant…"
                    />
                  </Flex>
                </FormField>
              )}
            />
            <FormActions>
              <Dialog.Close>
                <Button size="3" type="button" variant="soft" color="gray">
                  Cancel
                </Button>
              </Dialog.Close>
              <Button size="3" type="submit" loading={save.isPending}>
                {store ? 'Save' : 'Add store'}
              </Button>
            </FormActions>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default StoreDialog;
