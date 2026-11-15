import React, { useState } from 'react';
import { Box } from '@radix-ui/themes';
import type { Merchant } from '../../services/api';
import MonogramTile from '../MonogramTile';
import { ownImageSrc } from '../../utils/safeUrls';

/** The tile's side, as MonogramTile's sizes: 36px on a card, 44px where it stands alone. */
const SIDE = { '2': '36px', '3': '44px' } as const;

interface MerchantThumbnailProps {
  merchant: Pick<Merchant, 'name' | 'merchant_image'>;
  size?: keyof typeof SIDE;
}

/**
 * A merchant's logo, or the navy tile with its initials while it has none (or its image fails
 * to load). Decoration: the merchant's name is written beside it.
 */
const MerchantThumbnail: React.FC<MerchantThumbnailProps> = ({ merchant, size = '2' }) => {
  const src = ownImageSrc(merchant.merchant_image);
  // The image that failed, so a new one (after an upload) is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <MonogramTile name={merchant.name} size={size} />;
  return (
    <Box asChild width={SIDE[size]} height={SIDE[size]} flexShrink="0">
      <img
        src={src}
        alt=""
        className="object-cover rounded-[var(--radius-3)] border border-[var(--hairline)]"
        onError={() => setFailed(src)}
      />
    </Box>
  );
};

export default MerchantThumbnail;
