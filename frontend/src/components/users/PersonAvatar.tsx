import React from 'react';
import { Box, Flex } from '@radix-ui/themes';
import { User as UserIcon } from 'lucide-react';
import { getIconByName } from '../../utils/iconCatalog';
import { chosenColourProps } from '../../utils/textColor';
import { cx } from '../templateStyles';

interface PersonAvatarProps {
  /** The picture to show: a stored profile image's address, or a preview of one just picked. */
  image?: string | null | undefined;
  /** The person's icon (a Lucide name) and colour, shown when they have no picture. */
  icon?: string | null | undefined;
  color?: string | null | undefined;
  /** The side, in px: 28 in a table row, 56 beside the photo picker. */
  size?: number;
  /** `round` in a list of people; `square` (the design's photo tile) on the edit page. */
  shape?: 'round' | 'square';
}

/**
 * A person's picture, or without one their icon on their colour. Decorative: the name is
 * written beside it.
 */
const PersonAvatar: React.FC<PersonAvatarProps> = ({ image, icon, color, size = 28, shape = 'round' }) => {
  const side = `${size}px`;
  const corners = shape === 'round' ? 'rounded-full' : 'rounded-[var(--radius-3)]';
  if (image) {
    return (
      <Box asChild width={side} height={side} flexShrink="0">
        <img src={image} alt="" className={cx(corners, 'object-cover border border-[var(--hairline)]')} />
      </Box>
    );
  }
  const Icon = getIconByName(icon || 'User')?.component ?? UserIcon;
  return (
    <Flex
      align="center"
      justify="center"
      width={side}
      height={side}
      flexShrink="0"
      aria-hidden="true"
      {...chosenColourProps(color, 'accent', corners)}
    >
      <Icon size={Math.round(size * 0.5)} />
    </Flex>
  );
};

export default PersonAvatar;
