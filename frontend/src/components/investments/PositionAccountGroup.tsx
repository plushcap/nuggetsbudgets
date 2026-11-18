import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Button, Flex, Link, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { Holding, TaxLot } from '@nuggets/shared';
import { ledgerMoney } from '../LedgerMoneyFormat';
import SectionCard from '../SectionCard';
import SharedPagination from '../SharedPagination';
import { useCostBasisMethodsQuery, useRemoveCostBasisOverrideMutation } from '../../hooks/queries/investments';
import { apiErrorMessage } from '../../utils/errors';
import CostBasisOverrideDialog from './CostBasisOverrideDialog';
import LotsTable, { sharesText } from './LotsTable';
import { effectiveMethod, methodLabel } from './costBasisText';

/** Lots per page of a group. */
const GROUP_PAGE_SIZE = 25;

interface PositionAccountGroupProps {
  account: { uuid: string; name: string };
  security: { uuid: string; ticker: string };
  /** The account's open lots of the security, newest first. */
  lots: readonly TaxLot[];
  /** The account's holding of it, as the server values it. */
  holding: Holding | undefined;
  price: number | null;
}

/**
 * One account's lots of a security on its position page: a header (shares, value, lots, gain), the
 * line "Cost-basis method in <account>" with Set an override, or Change and Clear override (the
 * same dialog as Edit account → Investments), then the lots, paged over 25.
 */
const PositionAccountGroup: React.FC<PositionAccountGroupProps> = ({ account, security, lots, holding, price }) => {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(false);
  const methods = useCostBasisMethodsQuery(account.uuid);
  const remove = useRemoveCostBasisOverrideMutation();
  const current = methods.data ? effectiveMethod(methods.data, security.uuid) : null;
  const pages = Math.max(1, Math.ceil(lots.length / GROUP_PAGE_SIZE));
  const shown = lots.slice((page - 1) * GROUP_PAGE_SIZE, page * GROUP_PAGE_SIZE);
  const shares = lots.reduce((sum, lot) => sum + lot.shares_remaining, 0);
  const summary = [
    `${sharesText(Math.round(shares * 1e6) / 1e6)} shares`,
    holding?.market_value != null ? ledgerMoney(holding.market_value) : null,
    `${lots.length} ${lots.length === 1 ? 'lot' : 'lots'}`,
    holding?.unrealized_gain_loss != null ? ledgerMoney(holding.unrealized_gain_loss, { plusSign: true }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const clear = async () => {
    try {
      await remove.mutateAsync({ account: account.uuid, security: security.uuid });
      toast.success(`${security.ticker} sells by ${account.name}’s method`);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Failed to clear the override'));
    }
  };

  return (
    <SectionCard
      title={
        <Link asChild underline="always" weight="bold">
          <RouterLink to={`/accounts/${account.uuid}`}>{account.name}</RouterLink>
        </Link>
      }
      aside={
        <Text size="2" color="gray" className="tabular-nums">
          {summary}
        </Text>
      }
    >
      <Flex justify="between" align="center" gap="3" wrap="wrap" px="4" py="3" className="bg-[var(--gray-2)] border-b border-[var(--gray-4)]">
        {current && methods.data ? (
          <>
            <Flex direction="column" gap="1" minWidth="0">
              <Text size="2">
                <Text color="gray">Cost-basis method in {account.name}:</Text> <Text weight="bold">{methodLabel(current.method)}</Text>{' '}
                {current.own && (
                  <Badge color="amber" variant="soft" size="1">
                    Override
                  </Badge>
                )}
              </Text>
              <Text size="1" color="gray">
                {current.own ? `This security’s override. The account’s default is ${methodLabel(methods.data.method)}.` : 'The account’s default. Applies to future sales.'}
              </Text>
            </Flex>
            <Flex gap="2">
              {current.own ? (
                <>
                  <Button size="2" variant="soft" color="gray" onClick={() => setEditing(true)}>
                    Change
                  </Button>
                  <Button size="2" variant="soft" color="red" onClick={() => void clear()} loading={remove.isPending}>
                    Clear override
                  </Button>
                </>
              ) : (
                <Button size="2" variant="soft" color="gray" onClick={() => setEditing(true)}>
                  Set an override
                </Button>
              )}
            </Flex>
          </>
        ) : (
          <Text size="2" color="gray">
            {methods.isError ? 'The cost-basis method didn’t load.' : 'Loading the cost-basis method…'}
          </Text>
        )}
      </Flex>
      <Box px={{ initial: '4', sm: '0' }}>
        <LotsTable lots={shown} price={price} density="comfortable" label={`Lots of ${security.ticker} in ${account.name}`} />
      </Box>
      {pages > 1 && (
        <SharedPagination variant="footer" currentPage={page} totalPages={pages} totalItems={lots.length} itemsPerPage={GROUP_PAGE_SIZE} onPageChange={setPage} itemLabel="lots" />
      )}
      {editing && current && methods.data && (
        <CostBasisOverrideDialog
          onClose={() => setEditing(false)}
          accountUuid={account.uuid}
          accountName={account.name}
          accountMethod={methods.data.method}
          accountDrip={methods.data.drip_enabled}
          security={{ uuid: security.uuid, ticker: security.ticker, method: current.own ? current.method : null, dripEnabled: current.dripEnabled }}
        />
      )}
    </SectionCard>
  );
};

export default PositionAccountGroup;
