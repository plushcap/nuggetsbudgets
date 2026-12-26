import React, { useId } from 'react';
import { Box, Button, Flex, Link, Text } from '@radix-ui/themes';
import { Link as RouterLink } from 'react-router-dom';
import toast from 'react-hot-toast';
import { counted, type DividendQuestion, type DividendYear, type TransactionTaxTypeSetInput } from '@nuggets/shared';
import { useSetTransactionTaxTypeMutation } from '../../hooks/queries';
import { mediumDate } from '../../utils/dateUtils';
import { logger } from '../../utils/logger';
import { ledgerMoney } from '../LedgerMoneyFormat';
import SectionCard from '../SectionCard';
import SecurityPicker from './SecurityPicker';

const Question: React.FC<{ question: DividendQuestion }> = ({ question }) => {
  const nameId = useId();
  const setTaxType = useSetTransactionTaxTypeMutation();
  const asksSecurity = question.kind === 'security';
  const answer = async (body: TransactionTaxTypeSetInput, said: string) => {
    try {
      await setTaxType.mutateAsync({ uuid: question.transaction_uuid, body });
      toast.success(said);
    } catch (error) {
      logger.error({ err: error, transactionUuid: question.transaction_uuid }, 'Failed to answer a dividend question');
      // Toasted by the mutation (meta.errorMessage).
    }
  };
  return (
    <Flex align={{ initial: 'start', sm: 'center' }} justify="between" gap="3" direction={{ initial: 'column', sm: 'row' }} px="20px" py="4" className="border-b border-[var(--hairline-soft)] last:border-b-0" role="group" aria-labelledby={nameId}>
      <Flex direction="column" gap="1" minWidth="0">
        <Text id={nameId} size="2" weight="medium">
          {asksSecurity ? `Which fund is “${question.name}”?` : `Is “${question.name}” a dividend?`}
        </Text>
        <Text size="1" color="gray">
          <Link asChild>
            <RouterLink to={`/transactions/${question.transaction_uuid}`}>{`${ledgerMoney(question.amount)} on ${mediumDate(question.date)}`}</RouterLink>
          </Link>
          {` in ${question.account_name}`}
          {question.count > 1 && `, the largest of ${counted(question.count, 'payment', 'payments')}`}
        </Text>
      </Flex>
      {asksSecurity ? (
        <Box flexShrink="0" width={{ initial: '100%', sm: '280px' }}>
          <SecurityPicker value={null} aria-labelledby={nameId} disabled={setTaxType.isPending} onChange={(uuid) => void answer({ tax_type: 'dividend', security_uuid: uuid }, 'Saved. The same name counts for this fund from now on.')} />
        </Box>
      ) : (
        <Flex gap="2" flexShrink="0">
          <Button size="2" loading={setTaxType.isPending} onClick={() => void answer({ tax_type: 'dividend' }, 'Marked as a dividend')}>
            Dividend
          </Button>
          <Button size="2" variant="soft" color="gray" disabled={setTaxType.isPending} onClick={() => void answer({ tax_type: 'none' }, 'Left out of taxes')}>
            Not a dividend
          </Button>
        </Flex>
      )}
    </Flex>
  );
};

/** What Nuggets isn't sure of among the year's dividends. Nothing once all is answered. */
const DividendQuestionsCard: React.FC<{ year: DividendYear }> = ({ year }) =>
  year.questions.length === 0 ? null : (
    <SectionCard title="Dividends to check" count={year.questions.length} description="A yes also settles the fund’s smaller payments and later ones. Until you answer, a payment asked about isn’t counted." accent="amber">
      {year.questions.map((question) => (
        <Question key={`${question.kind}-${question.transaction_uuid}`} question={question} />
      ))}
    </SectionCard>
  );

export default DividendQuestionsCard;
