import React from 'react';
import { Link } from 'react-router-dom';
import { Badge, Box, Flex, Link as TextLink } from '@radix-ui/themes';
import { ownImageSrc } from '../utils/safeUrls';
import { SMALL_TEXT, cx, scaled } from './templateStyles';

/** The photo's height with the gold rule under it (the rule is its bottom border), and the stripes that stand in for a photo. */
const PHOTO_HEIGHT = scaled(132);
const PHOTO_RULE = 'border-b-[3px] border-[var(--accent-9)]';
const NO_PHOTO_STRIPES = 'bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_8px,var(--gray-4)_8px_16px)]';

interface CardPhotoProps {
  /** The stored picture's path: shown when it is one the app serves. */
  path: string | null | undefined;
  /** What the card is of, for the link that adds a photo. */
  name: string;
  /** Where a photo is added: its edit page. */
  editTo: string;
  /** A word over the photo's corner: a status other than the usual one. */
  badge?: string | undefined;
}

/** The photo across the top of a goal's or a loan's card, or stripes with a link to add one. */
const CardPhoto: React.FC<CardPhotoProps> = ({ path, name, editTo, badge }) => {
  const photo = ownImageSrc(path);
  return (
    <Box position="relative" height={PHOTO_HEIGHT} flexShrink="0" overflow="hidden" className={cx(PHOTO_RULE, photo ? 'bg-[var(--gray-3)]' : NO_PHOTO_STRIPES)}>
      {photo ? (
        <Box asChild width="100%" height="100%">
          <img src={photo} alt="" className="object-cover" />
        </Box>
      ) : (
        <Flex align="center" justify="center" height="100%">
          <TextLink asChild color="gray" underline="hover" className={SMALL_TEXT}>
            <Link to={editTo} aria-label={`Add a photo to ${name}`}>
              Add a photo
            </Link>
          </TextLink>
        </Flex>
      )}
      {badge && (
        <Box position="absolute" top="3" left="3">
          <Badge variant="solid">{badge}</Badge>
        </Box>
      )}
    </Box>
  );
};

export default CardPhoto;
