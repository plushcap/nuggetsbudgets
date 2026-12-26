import React from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Table, Text } from '@radix-ui/themes';
import { TAX_LINE_INFO, type TaxEstimateAnswer, type TaxEstimateJobAnswer } from '@nuggets/shared';
import { LINE_SOURCE_NAMES } from '../../utils/taxFilings';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import TableCard, { MoneyCell, MoneyHeaderCell } from '../TableCard';

const jobSource = (job: TaxEstimateJobAnswer): string => {
  if (job.source === 'w2') return 'From the W-2';
  if (job.source === 'expected') return 'At the latest pay';
  return job.paychecks_to_come === 0 ? 'From the paychecks' : `From the paychecks, and ${job.paychecks_to_come} still to come`;
};

/** What the estimate is worked out from: each job's pay, then the other lines, each with where its figure comes from. */
const EstimateInputsCard: React.FC<{ estimate: TaxEstimateAnswer; editPath: string }> = ({ estimate, editPath }) => (
  <TableCard
    title="What it’s based on"
    minWidth="0"
    actions={
      <Button asChild size="1" variant="soft">
        <Link to={editPath}>Edit figures</Link>
      </Button>
    }
  >
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeaderCell>Figure</Table.ColumnHeaderCell>
        <MoneyHeaderCell>Amount</MoneyHeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {estimate.jobs.map((job) => (
        <Table.Row key={`${job.person.uuid}:${job.employer.uuid}`} align="center">
          <Table.RowHeaderCell>
            <Flex direction="column">
              <Text>{`${job.person.name} at ${job.employer.name}`}</Text>
              <Text as="span" color="gray" weight="regular" className="note-text">
                {`${jobSource(job)} · ${ledgerMoney(job.federal_withheld)} federal and ${ledgerMoney(job.state_withheld)} state withheld`}
              </Text>
            </Flex>
          </Table.RowHeaderCell>
          <MoneyCell>
            <Money amount={job.wages} />
          </MoneyCell>
        </Table.Row>
      ))}
      {estimate.lines
        .filter((line) => line.source !== 'none')
        .map((line) => (
          <Table.Row key={line.line} align="center">
            <Table.RowHeaderCell>
              <Flex direction="column">
                <Text>{TAX_LINE_INFO[line.line].label}</Text>
                <Text as="span" color="gray" weight="regular" className="note-text">
                  {LINE_SOURCE_NAMES[line.source]}
                  {line.instead_of !== null && `. Your records come to ${ledgerMoney(line.instead_of)}`}
                </Text>
              </Flex>
            </Table.RowHeaderCell>
            <MoneyCell>
              <Money amount={line.amount} />
            </MoneyCell>
          </Table.Row>
        ))}
    </Table.Body>
  </TableCard>
);

export default EstimateInputsCard;
