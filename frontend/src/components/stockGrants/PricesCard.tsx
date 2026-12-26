import React from 'react';
import { Button } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { STOCK_PRICE_ENOUGH_CLOSES, plural, type StockPrice } from '@nuggets/shared';
import { useFillStockPricesMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { mediumDate } from '../../utils/dateUtils';
import KeyValueList, { type KeyValueItem } from '../KeyValueList';
import SectionCard from '../SectionCard';
import { Money } from '../LedgerMoneyFormat';
import Notice from '../Notice';

/**
 * A granted stock's price: its latest close, and the middle and the average of the past year's.
 * The estimates on these pages use the latest; the retirement plan uses the middle one unless its
 * settings say otherwise. With few closes of the year it says so, and offers to fetch them.
 */
const PricesCard: React.FC<{ ticker: string; price: StockPrice | null }> = ({ ticker, price }) => {
  const fill = useFillStockPricesMutation();
  const fetchYear = async () => {
    try {
      const { closes, failed } = await fill.mutateAsync(undefined);
      if (closes > 0) toast.success(`${plural(closes, 'day', 'days')} of prices added`);
      else if (failed > 0) toast.error('The prices didn’t load. Try again later; the daily price sync tries too.');
      else toast('No more prices to add.');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'The prices didn’t load'));
    }
  };
  const items: KeyValueItem[] = price
    ? [
        { label: 'Latest close', value: <Money amount={price.latest} />, valueNote: mediumDate(price.latest_date) },
        { label: 'Middle of the past year (median)', value: <Money amount={price.median} /> },
        { label: 'Average of the past year', value: <Money amount={price.average} /> },
        { label: 'Days with a price', value: String(price.closes), valueNote: `Since ${mediumDate(price.since)}` },
      ]
    : [];
  const few = price === null || price.closes < STOCK_PRICE_ENOUGH_CLOSES;
  return (
    <SectionCard label={`${ticker} price`} padded>
      {price && <KeyValueList items={items} />}
      {few && (
        <Notice
          tone={price ? 'neutral' : 'warn'}
          actions={
            <Button size="2" variant="soft" onClick={() => void fetchYear()} loading={fill.isPending}>
              Get a year of prices
            </Button>
          }
        >
          {price ? `Only ${plural(price.closes, 'day', 'days')} of the past year have a price here, so the middle price may not be typical.` : `${ticker} has no price yet, so nothing here can be valued.`}
        </Notice>
      )}
    </SectionCard>
  );
};

export default PricesCard;
