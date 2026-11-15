import React from 'react';
import { Controller } from 'react-hook-form';
import { Box, Flex, Table, Text, TextField } from '@radix-ui/themes';
import type { TaxLot } from '@nuggets/shared';
import FieldError, { fieldErrorProps } from '../forms/FieldError';
import { Money } from '../LedgerMoneyFormat';
import StatusDot from '../StatusDot';
import { LABEL_INK, SMALL_TEXT, cx } from '../templateStyles';
import { formatCalendarDate } from '../../utils/dateUtils';
import { decimalUnits, unitsText } from '../../utils/decimalText';
import type { SellEventFormData } from '../../types/forms';
import type { CustomFieldProps } from './investmentEventForm';

/** Share counts are kept to 6 decimal places. */
export const SHARE_PLACES = 6;
/** The lots box's id: focused, with its message, when the lots don't add up. */
export const SELL_LOTS_ID = 'sell-lots';
export const lotFieldId = (lotUuid: string) => `sell-lot-${lotUuid}`;

/** What a sale reads besides its own values: the open lots of its account's security (a specific-lots sale's). */
export interface SellLookups {
  openLots: readonly TaxLot[];
}

/**
 * Each open lot's shares as typed, and their sum against the shares sold, added exactly in
 * millionths (a float sum of 0.1 + 0.2 isn't 0.3).
 */
export function lotTally(values: SellEventFormData, openLots: readonly TaxLot[]) {
  const picks = openLots.map((lot) => ({ lot, text: (values.lot_shares[lot.uuid] ?? '').trim() }));
  const pickedUnits = picks.reduce((sum, pick) => sum + (decimalUnits(pick.text, SHARE_PLACES) ?? 0n), 0n);
  const sharesUnits = decimalUnits(values.shares, SHARE_PLACES);
  return { picks, pickedUnits, sharesUnits, lotsAddUp: pickedUnits > 0n && pickedUnits === sharesUnits };
}

const acquired = (lot: TaxLot) => String(lot.acquisition_date).slice(0, 10);

/** How the list writes a lot's day: "Jan 2, 2025". */
const DAY_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** A column a phone's list leaves out (its figure goes under the lot's day instead), so the list fits it. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/**
 * A specific-lots sale's lot list, across the form: each open lot's basis, per share and in
 * total, and the shares to sell from it, under a tally of the shares picked against the
 * shares sold.
 */
export const SellLotsField: React.FC<CustomFieldProps<SellEventFormData, SellLookups>> = ({ control, values, context, shown }) => {
  const { openLots } = context;
  const { pickedUnits, sharesUnits, lotsAddUp } = lotTally(values, openLots);
  return (
    <Flex
      id={SELL_LOTS_ID}
      tabIndex={-1}
      role="group"
      aria-labelledby="sell-lots-label"
      direction="column"
      gap="2"
      minWidth="0"
      {...fieldErrorProps(SELL_LOTS_ID, shown(SELL_LOTS_ID))}
    >
      <Flex align="center" justify="between" gap="3" wrap="wrap">
        <Text id="sell-lots-label" weight="medium" className={cx(SMALL_TEXT, LABEL_INK)}>Select lots</Text>
        <StatusDot tone={lotsAddUp ? 'green' : 'amber'}>
          {unitsText(pickedUnits, SHARE_PLACES)} / {sharesUnits != null ? unitsText(sharesUnits, SHARE_PLACES) : 0} shares
        </StatusDot>
      </Flex>
      <FieldError fieldId={SELL_LOTS_ID} message={shown(SELL_LOTS_ID)} />
      {openLots.length === 0 ? <Text color="gray" className={SMALL_TEXT}>Pick an account and security to list open lots.</Text> : (
        <Table.Root variant="surface" size="1">
          <Table.Header><Table.Row>
            <Table.ColumnHeaderCell>Acquired</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell align="right" className={DESKTOP_ONLY}>Available</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell align="right" className={DESKTOP_ONLY}>Cost/share</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell align="right">Total basis</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell align="right">Sell qty</Table.ColumnHeaderCell>
          </Table.Row></Table.Header>
          <Table.Body>
            {openLots.map((lot) => {
              const id = lotFieldId(lot.uuid);
              return (
                <Table.Row key={lot.uuid} align="center">
                  <Table.RowHeaderCell>
                    <Text className="whitespace-nowrap">{formatCalendarDate(acquired(lot), undefined, DAY_FORMAT)}</Text>
                    <Text as="div" color="gray" className={cx(SMALL_TEXT, PHONE_ONLY)}>
                      {lot.shares_remaining} at <Money amount={lot.cost_basis_per_share} />
                    </Text>
                  </Table.RowHeaderCell>
                  <Table.Cell align="right" className={DESKTOP_ONLY}>{lot.shares_remaining}</Table.Cell>
                  <Table.Cell align="right" className={DESKTOP_ONLY}><Money amount={lot.cost_basis_per_share} /></Table.Cell>
                  <Table.Cell align="right"><Money amount={lot.total_cost_basis} /></Table.Cell>
                  <Table.Cell align="right">
                    <Flex direction="column" align="end" gap="1">
                      <Box width={{ initial: '76px', sm: '110px' }}>
                        <Controller
                          control={control}
                          name={`lot_shares.${lot.uuid}`}
                          render={({ field }) => (
                            <TextField.Root
                              id={id}
                              size="2"
                              aria-label={`Sell qty, lot acquired ${acquired(lot)}`}
                              type="number"
                              step="0.000001"
                              min="0"
                              max={String(lot.shares_remaining)}
                              value={field.value ?? ''}
                              onChange={(e) => field.onChange(e.target.value)}
                              onBlur={field.onBlur}
                              {...fieldErrorProps(id, shown(id))}
                            />
                          )}
                        />
                      </Box>
                      <FieldError fieldId={id} message={shown(id)} />
                    </Flex>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Root>
      )}
    </Flex>
  );
};

export default SellLotsField;
