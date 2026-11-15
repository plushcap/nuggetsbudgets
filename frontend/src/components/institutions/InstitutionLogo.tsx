import React, { useState } from 'react';
import { Box } from '@radix-ui/themes';
import MonogramTile, { type MonogramTileProps } from '../MonogramTile';
import { ownImageSrc } from '../../utils/safeUrls';
import { cx } from '../templateStyles';

const SIDE = { '1': '28px', '2': '36px', '3': '44px' } as const;

export interface InstitutionLogoProps {
  /** The institution's (or the account's) name: its monogram is drawn when there is no logo. */
  name: string;
  /** The logo's path (`/api/images/<uuid>`), or null for none. Anything else is not loaded. */
  image: string | null | undefined;
  size?: MonogramTileProps['size'];
  /** The side, when it isn't one of the tile's sizes (a list row's scaled tile). */
  side?: string;
  className?: string;
}

/**
 * An institution's logo in its tile, else its monogram (MonogramTile): before its name on the
 * Institutions page, and before an account's at it on the Accounts page. Only this app's own
 * image paths are loaded (ownImageSrc), never another site's; a logo that fails to load gives
 * way to the monogram. Decoration: the name is written beside it, so it is hidden from a screen
 * reader.
 */
const InstitutionLogo: React.FC<InstitutionLogoProps> = ({ name, image, size = '2', side, className }) => {
  const src = ownImageSrc(image);
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return <MonogramTile name={name} size={size} {...(className ? { className } : {})} />;
  const width = side ?? SIDE[size];
  return (
    <Box asChild width={width} height={width} flexShrink="0">
      <img
        src={src}
        alt=""
        aria-hidden="true"
        onError={() => setFailed(src)}
        className={cx('rounded-[var(--radius-3)] border border-[var(--hairline)] object-cover', className)}
      />
    </Box>
  );
};

export default InstitutionLogo;
