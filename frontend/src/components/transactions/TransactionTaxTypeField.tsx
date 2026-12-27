import React, { useState } from 'react';
import { Badge, Box, Flex, Link, Select, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { TAX_TYPE_HELP, TAX_TYPE_LABELS, namesPayer, taxType, type TaxType, type TransactionTaxTypeResponse, type TransactionTaxTypeSetInput } from '@nuggets/shared';
import { useSetTransactionTaxTypeMutation } from '../../hooks/queries';
import { logger } from '../../utils/logger';
import { KeyValueRow } from '../KeyValueList';
import SecurityPicker from '../investments/SecurityPicker';
import { FieldCaption, FieldStatus } from './TransactionFieldParts';

const CAPTION_ID = 'transaction-tax-type';
const PAYER_ID = 'transaction-dividend-payer';
const HINT_ID = 'transaction-tax-type-hint';
const AUTOMATIC = 'automatic';

/** The tax type fields a transaction's answers carry; an older answer in the cache may have none. */
type TaxTypeFields = { [K in keyof TransactionTaxTypeResponse]?: TransactionTaxTypeResponse[K] | undefined };

/** Where a transaction's tax type came from, in a sentence. */
export function taxTypeSourceText(transaction: TaxTypeFields): string {
  if (transaction.tax_type_source === 'manual') return 'Chosen by hand: it stays, whatever Nuggets finds.';
  if (transaction.tax_type === taxType.enum.dividend) return 'Nuggets found it. Choose another to correct it.';
  if (transaction.tax_type_unsure) return 'It may be a dividend. It isn’t counted until you say so.';
  return 'Nuggets found nothing to count for taxes.';
}

/** Its tax type in a few words, for the transaction's facts: null when it has nothing to say. */
export function taxTypeShort(transaction: TaxTypeFields): string | null {
  const payer = transaction.dividend_ticker ? ` from ${transaction.dividend_ticker}` : '';
  if (transaction.tax_type === taxType.enum.dividend) return `${TAX_TYPE_LABELS.dividend}${payer}`;
  if (transaction.tax_type) return TAX_TYPE_LABELS[transaction.tax_type];
  if (transaction.dividend_pair_uuid) return `Reinvested dividend${payer}`;
  return transaction.tax_type_unsure ? 'May be a dividend' : null;
}

/** A row's mark: a dividend, or the purchase one was reinvested in. Nothing for the rest. */
export const TaxTypeBadge: React.FC<{ transaction: TaxTypeFields }> = ({ transaction }) => {
  if (transaction.tax_type === taxType.enum.dividend) return <Badge color="green" variant="soft" size="1">{TAX_TYPE_LABELS.dividend}</Badge>;
  if (transaction.dividend_pair_uuid) return <Badge color="gray" variant="soft" size="1" title="Bought with a dividend">Reinvested</Badge>;
  return transaction.tax_type_unsure ? <Badge color="amber" variant="soft" size="1">Dividend?</Badge> : null;
};

/** The transaction's tax type among its facts, linked to the other row of a reinvested dividend. Nothing when it has none. */
export const TaxTypeFact: React.FC<{ transaction: TaxTypeFields }> = ({ transaction }) => {
  const text = taxTypeShort(transaction);
  if (!text) return null;
  if (!transaction.dividend_pair_uuid) return <KeyValueRow label="Tax type" value={text} />;
  return (
    <KeyValueRow
      label="Tax type"
      value={
        <Link asChild>
          <RouterLink to={`/transactions/${transaction.dividend_pair_uuid}`}>{text}</RouterLink>
        </Link>
      }
      valueNote={transaction.tax_type === null ? 'Opens the dividend it was bought with' : 'Reinvested: opens the purchase'}
    />
  );
};

type FieldProps = { transaction: { uuid: string; description?: string | null | undefined; import_description?: string | null | undefined } & TaxTypeFields };

/**
 * What the transaction is for taxes, while the page is in edit mode, or whatever Nuggets finds.
 * Saved as it is chosen (PUT /transactions/:uuid/tax-type). Its account and which way the money went
 * say which types it takes; one that takes none but has one given by hand can still be cleared.
 */
export const TransactionTaxTypeField: React.FC<FieldProps> = ({ transaction }) => {
  const options = transaction.tax_type_options ?? [];
  const chosen = transaction.tax_type_source === 'manual' && transaction.tax_type ? transaction.tax_type : null;
  if (options.length === 0 && !chosen) return null;
  return <TaxTypePicker transaction={transaction} options={chosen && !options.includes(chosen) ? [...options, chosen] : options} />;
};

const TaxTypePicker: React.FC<FieldProps & { options: readonly TaxType[] }> = ({ transaction, options }) => {
  const setTaxType = useSetTransactionTaxTypeMutation();
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);

  const save = async (body: TransactionTaxTypeSetInput) => {
    try {
      const answer = await setTaxType.mutateAsync({ uuid: transaction.uuid, body });
      setSavedAt(new Date());
      toast.success(`Tax type: ${taxTypeShort(answer) ?? 'none'}`);
    } catch (error) {
      logger.error({ err: error, transactionUuid: transaction.uuid }, 'Failed to set the tax type');
      // Toasted by the mutation (meta.errorMessage).
    }
  };

  return (
    <Box gridColumn="1 / -1">
      <Flex gap="3" wrap="wrap">
        <Box flexGrow="1" flexBasis="200px">
          <FieldCaption id={CAPTION_ID}>
            Tax type
            <FieldStatus isSaving={setTaxType.isPending} lastSaveTime={savedAt} />
          </FieldCaption>
          <Select.Root
            size="3"
            value={(transaction.tax_type_source === 'manual' && transaction.tax_type) || AUTOMATIC}
            onValueChange={(value) => void save({ tax_type: value === AUTOMATIC ? null : taxType.parse(value) })}
            disabled={setTaxType.isPending}
          >
            <Select.Trigger className="w-full" aria-labelledby={CAPTION_ID} aria-describedby={HINT_ID} />
            <Select.Content position="popper">
              <Select.Item value={AUTOMATIC}>{transaction.tax_type_source === 'found' ? `Automatic: ${taxTypeShort(transaction) ?? ''}` : 'Automatic'}</Select.Item>
              {options.map((type) => (
                <Select.Item key={type} value={type}>
                  {TAX_TYPE_LABELS[type]}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Box>
        {/* Text that only says "dividend" can't stand for one fund. */}
        {transaction.tax_type === taxType.enum.dividend && (transaction.dividend_security_uuid || namesPayer(transaction.import_description || transaction.description || '')) && (
          <Box flexGrow="1" flexBasis="200px">
            <FieldCaption id={PAYER_ID}>Paid by</FieldCaption>
            <SecurityPicker value={transaction.dividend_security_uuid ?? null} aria-labelledby={PAYER_ID} disabled={setTaxType.isPending} onChange={(uuid) => void save({ tax_type: taxType.enum.dividend, security_uuid: uuid })} />
          </Box>
        )}
      </Flex>
      <Text as="p" id={HINT_ID} size="1" color="gray" mt="1">
        {taxTypeSourceText(transaction)} {transaction.tax_type && TAX_TYPE_HELP[transaction.tax_type]}{' '}
        <Link asChild underline="always">
          <RouterLink to="/help#tax-types">What the tax types mean</RouterLink>
        </Link>
      </Text>
    </Box>
  );
};
