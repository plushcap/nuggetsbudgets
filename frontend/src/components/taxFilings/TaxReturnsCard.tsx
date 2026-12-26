import React, { useState } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import { TAX_JURISDICTIONS, type TaxFilingDetail, type TaxJurisdiction, type TaxReturnAnswer } from '@nuggets/shared';
import { mediumDate } from '../../utils/dateUtils';
import { JURISDICTION_NAMES, refundWord, returnOf } from '../../utils/taxFilings';
import { ledgerMoney } from '../LedgerMoneyFormat';
import SectionCard from '../SectionCard';
import TaxReturnDialog from './TaxReturnDialog';

const statusOf = (filed: TaxReturnAnswer | undefined): string => {
  if (!filed) return 'Not filed yet';
  if (filed.status === 'extension' || filed.filed_on === null) return 'Extension filed';
  return `Filed ${mediumDate(filed.filed_on)}`;
};

/** The federal return and the state's: whether each is filed, what it came to, and the button to record it. */
const TaxReturnsCard: React.FC<{ detail: TaxFilingDetail }> = ({ detail: { filing, returns } }) => {
  const [dialog, setDialog] = useState<{ open: boolean; jurisdiction: TaxJurisdiction }>({ open: false, jurisdiction: 'federal' });
  const shown = TAX_JURISDICTIONS.filter((jurisdiction) => jurisdiction === 'federal' || filing.state !== null || returnOf(returns, 'state'));
  return (
    <SectionCard label="Returns" padded>
      <Flex direction="column" gap="4">
        {shown.map((jurisdiction) => {
          const filed = returnOf(returns, jurisdiction);
          const name = jurisdiction === 'state' && filing.state ? `State (${filing.state})` : JURISDICTION_NAMES[jurisdiction];
          return (
            <Flex key={jurisdiction} align="center" justify="between" gap="3">
              <Flex direction="column" minWidth="0">
                <Text size="2" weight="medium">
                  {name}
                </Text>
                <Text size="1" color="gray">
                  {statusOf(filed)}
                  {filed && filed.refund !== null && ` · ${refundWord(filed.refund)} ${ledgerMoney(Math.abs(filed.refund))}`}
                </Text>
              </Flex>
              <Button size="1" variant="soft" aria-label={`${filed ? 'Edit' : 'Record'} the ${jurisdiction} return`} onClick={() => setDialog({ open: true, jurisdiction })}>
                {filed ? 'Edit' : 'Record'}
              </Button>
            </Flex>
          );
        })}
      </Flex>
      <TaxReturnDialog
        filingUuid={filing.uuid}
        year={filing.tax_year}
        jurisdiction={dialog.jurisdiction}
        recorded={returnOf(returns, dialog.jurisdiction)}
        open={dialog.open}
        onOpenChange={(open) => setDialog((was) => ({ ...was, open }))}
      />
    </SectionCard>
  );
};

export default TaxReturnsCard;
