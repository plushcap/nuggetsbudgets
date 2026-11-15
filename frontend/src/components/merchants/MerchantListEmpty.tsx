import React from 'react';
import { Button } from '@radix-ui/themes';
import EmptyState from '../EmptyState';

interface MerchantListEmptyProps {
  /** Whether a search or a cleanup view found nothing (rather than the ledger having no merchants). */
  filtered: boolean;
  onAdd: () => void;
  /** Back to every merchant. */
  onClear: () => void;
}

/** The merchant list with nothing in it: no merchants yet, or none in this search or view. */
const MerchantListEmpty: React.FC<MerchantListEmptyProps> = ({ filtered, onAdd, onClear }) =>
  filtered ? (
    <EmptyState
      title="No merchants here"
      description="Nothing matches this search and view."
      action={
        <Button variant="soft" color="gray" onClick={onClear}>
          Show all merchants
        </Button>
      }
    />
  ) : (
    <EmptyState
      title="No merchants yet"
      description="Merchants are added as transactions are imported. You can also add one yourself."
      action={<Button onClick={onAdd}>Add merchant</Button>}
    />
  );

export default MerchantListEmpty;
