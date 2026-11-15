import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Dialog, Link, Table, Text } from '@radix-ui/themes';
import { BudgetPeriodItem } from '../../services/api';
import { centsOf } from '../../utils/currency';
import { Money } from '../LedgerMoneyFormat';
import FormActions from '../FormActions';
import { cx } from '../templateStyles';

/** The budget and actual columns, from a tablet up; on a phone the same two figures sit under the item's name. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

interface OverspentItemsModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  items: readonly BudgetPeriodItem[];
  /** The Budget page on the period these items are from, so "Open budget" can't open another month. */
  budgetPath: string;
}

/**
 * The period's overspent items of one kind, the furthest over first: each with what it
 * planned, what it spent and how far over it is, its name a link to the item. The Budget page,
 * where money moves between items, is one button away.
 */
const OverspentItemsModal: React.FC<OverspentItemsModalProps> = ({ open, onClose, title, items, budgetPath }) => {
  // Most-overspent first (most negative remaining at the top), by whole cents.
  const sorted = [...items].sort((a, b) => centsOf(a.calculated_remaining) - centsOf(b.calculated_remaining));

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Content maxWidth="560px" maxHeight="85vh">
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description size="2" mb="4" color="gray">
          {sorted.length} item{sorted.length !== 1 ? 's' : ''} over budget this period.
        </Dialog.Description>

        {sorted.length === 0 ? (
          <Text as="p" size="2" color="gray" mb="4">
            No overspent items.
          </Text>
        ) : (
          // Four columns don't fit a phone (they pushed the dialog past the screen's edge): there
          // the budget and the actual go under the item's name. The frame asks for no width of its
          // own, so a table still too wide (a long figure) scrolls sideways inside the dialog.
          <Box mb="4" width="0px" minWidth="100%">
            <Table.Root variant="surface" size="1">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Item</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end" className={DESKTOP_ONLY}>
                    Budget
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end" className={DESKTOP_ONLY}>
                    Actual
                  </Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end">Remaining</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {sorted.map((item) => (
                  <Table.Row key={item.uuid} align="center">
                    <Table.RowHeaderCell>
                      <Link asChild weight="medium" underline="hover">
                        <RouterLink to={`/budget-items/${item.budget_item_uuid}/view`}>{item.budget_item_name}</RouterLink>
                      </Link>
                      <Text as="div" color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                        <Box as="span" display="inline-block" pr="3" className="whitespace-nowrap">
                          Budget <Money amount={item.calculated_budget} />
                        </Box>
                        <Box as="span" display="inline-block" className="whitespace-nowrap">
                          Actual <Money amount={item.calculated_actual} />
                        </Box>
                      </Text>
                    </Table.RowHeaderCell>
                    <Table.Cell justify="end" className={DESKTOP_ONLY}>
                      <Money amount={item.calculated_budget} />
                    </Table.Cell>
                    <Table.Cell justify="end" className={DESKTOP_ONLY}>
                      <Money amount={item.calculated_actual} />
                    </Table.Cell>
                    <Table.Cell justify="end" className="whitespace-nowrap">
                      <Text weight="bold">
                        <Money amount={item.calculated_remaining} tone="negative" />
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </Box>
        )}

        <FormActions divider={false}>
          <Button size="3" variant="soft" color="gray" asChild>
            <RouterLink to={budgetPath}>Open budget</RouterLink>
          </Button>
          <Dialog.Close>
            <Button size="3">Done</Button>
          </Dialog.Close>
        </FormActions>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default OverspentItemsModal;
