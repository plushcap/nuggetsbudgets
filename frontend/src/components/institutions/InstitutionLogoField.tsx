import React, { useId } from 'react';
import { Box, Button, Flex, Text } from '@radix-ui/themes';
import type { InstitutionLogoChoice } from '../../hooks/useInstitutionLogo';
import { FormField, fieldHintId } from '../FormSection';
import MerchantImagePicker from '../merchants/MerchantImagePicker';
import { ownImageSrc } from '../../utils/safeUrls';
import { cx } from '../templateStyles';

/** The logo's tile on the form: 56px square. */
const TILE = '56px';
const TILE_CLASSES = 'rounded-[var(--radius-4)] border border-[var(--hairline)]';
/** The empty tile's diagonal stripes, in the theme's two neutral fills. */
const EMPTY_TILE = 'bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_6px,var(--gray-4)_6px_12px)]';

interface InstitutionLogoFieldProps {
  /** The logo chosen on this form (useInstitutionLogo). */
  logo: Pick<InstitutionLogoChoice, 'preview' | 'choose' | 'forget' | 'removeSaved' | 'setRemoveSaved'>;
  /** The institution's saved logo (the edit form), shown until another is chosen or it is removed. */
  savedImage?: string | null | undefined;
}

/**
 * The institution form's logo: a tile showing the chosen picture, else the saved logo, else
 * stripes; beside it the button that chooses one (uploaded once the institution is saved, never
 * fetched from another site) and the one that removes it.
 */
const InstitutionLogoField: React.FC<InstitutionLogoFieldProps> = ({ logo, savedImage }) => {
  const id = useId();
  const hintId = fieldHintId(id);
  const saved = logo.preview || logo.removeSaved ? undefined : ownImageSrc(savedImage);
  const shown = logo.preview ?? saved;
  return (
    <FormField
      label="Logo"
      htmlFor={id}
      labelId={`${id}-label`}
      hint="JPEG, PNG, GIF or WebP, up to 5 MB. Shown on the Institutions page and beside the accounts at it."
    >
      <Flex align="center" gap="3" wrap="wrap">
        {shown ? (
          <Box asChild width={TILE} height={TILE} flexShrink="0">
            <img src={shown} alt={logo.preview ? 'Chosen logo' : 'Current logo'} className={cx('object-cover', TILE_CLASSES)} />
          </Box>
        ) : (
          <Box width={TILE} height={TILE} flexShrink="0" className={cx(TILE_CLASSES, EMPTY_TILE)} aria-hidden="true" />
        )}
        <Flex direction="column" gap="1" minWidth="0" align="start">
          <Flex gap="2" wrap="wrap">
            <MerchantImagePicker id={id} hintId={hintId} label={shown ? 'Change logo' : 'Choose logo'} onChoose={logo.choose} />
            {logo.preview ? (
              <Button type="button" size="2" variant="soft" color="gray" onClick={logo.forget}>
                {savedImage && !logo.removeSaved ? 'Keep the current logo' : 'Clear'}
              </Button>
            ) : saved ? (
              <Button type="button" size="2" variant="soft" color="red" onClick={() => logo.setRemoveSaved(true)}>
                Remove logo
              </Button>
            ) : null}
          </Flex>
          {logo.removeSaved && !logo.preview && (
            <Flex align="center" gap="2" wrap="wrap">
              <Text size="1" color="gray">
                The logo is removed when you save.
              </Text>
              <Button type="button" size="1" variant="ghost" onClick={() => logo.setRemoveSaved(false)}>
                Keep it
              </Button>
            </Flex>
          )}
        </Flex>
      </Flex>
    </FormField>
  );
};

export default InstitutionLogoField;
