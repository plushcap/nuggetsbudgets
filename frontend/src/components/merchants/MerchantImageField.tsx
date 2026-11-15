import React, { useId } from 'react';
import { Box, Flex, IconButton } from '@radix-ui/themes';
import { X } from 'lucide-react';
import type { MerchantImageUpload } from '../../hooks/useMerchantImageUpload';
import { FormField, fieldHintId } from '../FormSection';
import { cx } from '../templateStyles';
import { ownImageSrc } from '../../utils/safeUrls';
import MerchantImagePicker from './MerchantImagePicker';

/** The logo's tile: the design's 56px square. */
const TILE = '56px';
const TILE_CLASSES = 'rounded-[var(--radius-4)] border border-[var(--hairline)]';
/** The empty tile's diagonal stripes, in the theme's two neutral fills. */
const EMPTY_TILE = 'bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_6px,var(--gray-4)_6px_12px)]';

interface MerchantImageFieldProps {
  /** The image chosen on this form (useMerchantImageUpload). */
  upload: Pick<MerchantImageUpload, 'preview' | 'choose' | 'remove'>;
  /** The merchant's saved image (the edit form), shown until another is chosen. */
  currentImageUrl?: string | null | undefined;
  /** Called when the saved image fails to load, so the field offers an upload instead. */
  onCurrentImageError?: (() => void) | undefined;
}

/**
 * The merchant form's logo, the whole first row of its fields: a tile showing the chosen image
 * (with a button on its corner that forgets it), else the saved one, else stripes; and beside it
 * the button that chooses a picture, which is uploaded once the merchant is saved.
 */
const MerchantImageField: React.FC<MerchantImageFieldProps> = ({ upload, currentImageUrl, onCurrentImageError }) => {
  const id = useId();
  const hintId = fieldHintId(id);
  const saved = upload.preview ? undefined : ownImageSrc(currentImageUrl);
  return (
    <FormField label="Logo" htmlFor={id} labelId={`${id}-label`} span="full" hint="JPEG, PNG, GIF or WebP, up to 5 MB.">
      <Flex align="center" gap="3">
        {upload.preview ? (
          <Box position="relative" flexShrink="0">
            <Box asChild width={TILE} height={TILE} display="block">
              <img src={upload.preview} alt="Merchant preview" className={cx('object-cover', TILE_CLASSES)} />
            </Box>
            <Box position="absolute" top="-8px" right="-8px">
              <IconButton type="button" onClick={upload.remove} size="1" color="red" radius="full" aria-label="Remove image">
                <X size={14} />
              </IconButton>
            </Box>
          </Box>
        ) : saved ? (
          <Box asChild width={TILE} height={TILE} flexShrink="0">
            <img src={saved} alt="Current merchant logo" className={cx('object-cover', TILE_CLASSES)} onError={() => onCurrentImageError?.()} />
          </Box>
        ) : (
          <Box width={TILE} height={TILE} flexShrink="0" className={cx(TILE_CLASSES, EMPTY_TILE)} aria-hidden="true" />
        )}
        <Flex direction="column" gap="1" minWidth="0" align="start">
          <MerchantImagePicker id={id} hintId={hintId} label={upload.preview || saved ? 'Change image' : 'Choose image'} onChoose={upload.choose} />
        </Flex>
      </Flex>
    </FormField>
  );
};

export default MerchantImageField;
