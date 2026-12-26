import React from 'react';
import { Table, Text } from '@radix-ui/themes';
import type { TaxEstimateAnswer, TaxJurisdiction, TaxReturnAnswer } from '@nuggets/shared';
import { estimateRows, type EstimateFigure } from '../../utils/taxFilings';
import { Money } from '../LedgerMoneyFormat';
import TableCard, { MoneyCell, MoneyHeaderCell } from '../TableCard';

const Figure: React.FC<{ amount: EstimateFigure }> = ({ amount }) => (amount === null ? <Text color="gray">—</Text> : <Money amount={amount} />);

interface EstimateCardProps {
  title: string;
  estimate: TaxEstimateAnswer;
  jurisdiction: TaxJurisdiction;
  /** The return filed, whose figures get a column beside the estimate's. */
  filed: TaxReturnAnswer | undefined;
}

/** One return's estimate line by line: with the vests still to come beside it when there are any, and the filed return beside that. */
const EstimateCard: React.FC<EstimateCardProps> = ({ title, estimate, jurisdiction, filed }) => {
  const real = filed?.status === 'filed' ? filed : undefined;
  const vests = estimate.with_vests !== null;
  return (
    <TableCard title={title} note={real ? 'Estimate beside the return' : 'Estimate'} minWidth="0">
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>
            <span className="sr-only">Line</span>
          </Table.ColumnHeaderCell>
          <MoneyHeaderCell>{vests ? 'Without vests to come' : 'Estimate'}</MoneyHeaderCell>
          {vests && <MoneyHeaderCell>With them</MoneyHeaderCell>}
          {real && <MoneyHeaderCell>Filed</MoneyHeaderCell>}
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {estimateRows(estimate, jurisdiction, real).map((row) => (
          <Table.Row key={row.key} align="center" className={row.total ? 'font-bold' : ''}>
            <Table.RowHeaderCell>
              <Text weight={row.total ? 'bold' : 'regular'}>{row.label}</Text>
            </Table.RowHeaderCell>
            <MoneyCell>
              <Figure amount={row.without} />
            </MoneyCell>
            {vests && (
              <MoneyCell>
                <Figure amount={row.with} />
              </MoneyCell>
            )}
            {real && (
              <MoneyCell>
                <Figure amount={row.filed} />
              </MoneyCell>
            )}
          </Table.Row>
        ))}
      </Table.Body>
    </TableCard>
  );
};

export default EstimateCard;
