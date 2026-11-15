import React, { useEffect, useId, useState } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import type { Transaction } from '../../services/api';
import { formatTimestampInApplicationTimezone } from '../../utils/timezone';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import { Money } from '../LedgerMoneyFormat';
import SectionCard from '../SectionCard';
import StatusDot from '../StatusDot';
import { cx } from '../templateStyles';

/** The import's instants, in the household's time zone. */
interface ImportTimes {
  transactedAt?: string;
  importedAt?: string;
  postedDate?: string;
}

/**
 * A long value from the bank (its text, an id), under its caption rather than beside it: the
 * side column is narrow, and the text wraps anywhere rather than widen the card.
 */
const LongDetail: React.FC<{ caption: string; mono?: boolean; children: React.ReactNode }> = ({ caption, mono = false, children }) => (
  <Flex direction="column" gap="1">
    <Text as="div" color="gray" className="note-text">
      {caption}
    </Text>
    <Text as="div" size="2" className={cx('break-all', mono && 'font-mono')}>
      {children}
    </Text>
  </Flex>
);

/** What the bank's import said about a transaction, and how it differs from it now. */
export const ImportInformationCard: React.FC<{ transaction: Transaction }> = ({ transaction }) => {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [times, setTimes] = useState<ImportTimes>({});
  const advancedId = useId();

  useEffect(() => {
    const formatTimes = async () => {
      const next: ImportTimes = {};
      if (transaction.import_transacted_at) {
        next.transactedAt = await formatTimestampInApplicationTimezone(transaction.import_transacted_at);
      }
      if (transaction.import_imported_at) {
        next.importedAt = await formatTimestampInApplicationTimezone(transaction.import_imported_at);
      }
      if (transaction.import_posted_date) {
        next.postedDate = await formatTimestampInApplicationTimezone(transaction.import_posted_date);
      }
      setTimes(next);
    };
    void formatTimes();
  }, [transaction.import_transacted_at, transaction.import_imported_at, transaction.import_posted_date]);

  const extra = transaction.import_extra;
  const hasExtra = !!extra && typeof extra === 'object' && Object.keys(extra as Record<string, unknown>).length > 0;
  const hasAdvanced = !!(transaction.import_provider || transaction.import_transaction_id || transaction.import_imported_at);
  const amountDiffers = transaction.import_amount != null && transaction.import_amount !== transaction.amount;

  return (
    <SectionCard label="Import information" padded>
      <Flex direction="column" gap="3">
        <KeyValueList>
          <KeyValueRow label="Source" value={transaction.is_import ? 'Imported transaction' : 'Manually created'} />
          {amountDiffers && (
            <KeyValueRow label="Original amount" note="Different from current amount" value={<Money amount={transaction.import_amount} tone="negative" />} />
          )}
          {transaction.import_posted_date && (
            <KeyValueRow label="Posted" value={times.postedDate || new Date(transaction.import_posted_date).toLocaleString()} />
          )}
          {transaction.import_transacted_at && (
            <KeyValueRow label="Transaction time" value={times.transactedAt || new Date(transaction.import_transacted_at).toLocaleString()} />
          )}
          {transaction.import_pending && <KeyValueRow label="Bank status" value={<StatusDot tone="amber">Pending at bank</StatusDot>} />}
        </KeyValueList>

        {transaction.import_description && <LongDetail caption="Original text">{transaction.import_description}</LongDetail>}

        {hasExtra ? (
          <LongDetail caption="Additional data" mono>
            <pre className="note-text whitespace-pre-wrap font-mono">{JSON.stringify(extra, null, 2)}</pre>
          </LongDetail>
        ) : null}

        {hasAdvanced && (
          <Flex direction="column" gap="3" pt="3" className="border-t border-[var(--hairline-soft)]">
            <Flex>
              <Button type="button" variant="ghost" color="gray" size="2" aria-expanded={showAdvanced} aria-controls={advancedId} onClick={() => setShowAdvanced(!showAdvanced)}>
                Advanced
                <ChevronDown size={14} aria-hidden="true" className={cx('transition-transform', showAdvanced && 'rotate-180')} />
              </Button>
            </Flex>
            {showAdvanced && (
              <Flex id={advancedId} direction="column" gap="3">
                <KeyValueList>
                  {transaction.import_provider && (
                    <KeyValueRow label="Provider" value={<span className="capitalize">{transaction.import_provider}</span>} />
                  )}
                  {transaction.import_imported_at && (
                    <KeyValueRow label="Imported" value={times.importedAt || new Date(transaction.import_imported_at).toLocaleString()} />
                  )}
                </KeyValueList>
                {transaction.import_payee && <LongDetail caption="Payee">{transaction.import_payee}</LongDetail>}
                {transaction.import_transaction_id && (
                  <LongDetail caption="Transaction ID" mono>
                    {transaction.import_transaction_id}
                  </LongDetail>
                )}
              </Flex>
            )}
          </Flex>
        )}
      </Flex>
    </SectionCard>
  );
};
