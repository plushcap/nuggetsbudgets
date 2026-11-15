import React, { useId, useState } from 'react';
import { Box, Flex, IconButton } from '@radix-ui/themes';
import { X } from 'lucide-react';
import { FormField, fieldHintId } from '../FormSection';
import { cx } from '../templateStyles';
import { IMAGE_UPLOAD_TYPES, imageUploadProblem } from '../../utils/imageUploads';
import FilePickerButton from './FilePickerButton';
import FieldError, { fieldErrorDescribedBy } from './FieldError';

/** The photo's tile: the design's 56px square. */
const TILE = '56px';
const TILE_CLASSES = 'rounded-[var(--radius-4)] border border-[var(--hairline)]';
/** The empty tile's diagonal stripes, in the theme's two neutral fills. */
const EMPTY_TILE = 'bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_6px,var(--gray-4)_6px_12px)]';

export interface AccountImage {
  /** The picture picked on this form, sent with it (multipart `account_image`). */
  file: File | null;
  /** The picked picture's data URL, for the tile. */
  preview: string | null;
  /** Why the last picture picked wasn't taken (imageUploadProblem), shown beside the button. */
  problem: string | null;
  choose: (file: File) => void;
  /** Forget the picked picture. */
  remove: () => void;
}

/**
 * The account form's photo: a File kept outside react-hook-form (files don't round-trip
 * cleanly). A picture the server wouldn't take isn't chosen, and the field says why.
 */
export function useAccountImage(): AccountImage {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = (picked: File) => {
    const found = imageUploadProblem(picked);
    setProblem(found);
    if (found) return;
    setFile(picked);
    const reader = new FileReader();
    reader.onload = () => setPreview(reader.result as string);
    reader.readAsDataURL(picked);
  };

  const remove = () => {
    setFile(null);
    setPreview(null);
    setProblem(null);
  };

  return { file, preview, problem, choose, remove };
}

interface AccountImageFieldProps {
  image: AccountImage;
  /** The account's saved photo (the edit form), shown until another is chosen. */
  savedUrl?: string | null | undefined;
}

/**
 * The account form's photo field: a tile showing the picture chosen (with a button on its
 * corner that forgets it), else the saved one, else stripes; and beside it the button that
 * opens the file chooser. The picture is sent when the form is saved.
 */
const AccountImageField: React.FC<AccountImageFieldProps> = ({ image, savedUrl }) => {
  const id = useId();
  const hintId = fieldHintId(id);
  const saved = image.preview ? null : (savedUrl ?? null);
  return (
    <FormField label="Photo" htmlFor={id} labelId={`${id}-label`} hint="JPEG, PNG, GIF or WebP, up to 5 MB.">
      <Flex align="center" gap="3">
        {image.preview ? (
          <Box position="relative" flexShrink="0">
            <Box asChild width={TILE} height={TILE} display="block">
              <img src={image.preview} alt="Account preview" className={cx('object-cover', TILE_CLASSES)} />
            </Box>
            <Box position="absolute" top="-8px" right="-8px">
              <IconButton type="button" onClick={image.remove} size="1" color="red" radius="full" aria-label="Remove image">
                <X size={14} />
              </IconButton>
            </Box>
          </Box>
        ) : saved ? (
          <Box asChild width={TILE} height={TILE} flexShrink="0">
            <img src={saved} alt="The account as it is shown now" className={cx('object-cover', TILE_CLASSES)} />
          </Box>
        ) : (
          <Box width={TILE} height={TILE} flexShrink="0" className={cx(TILE_CLASSES, EMPTY_TILE)} aria-hidden="true" />
        )}
        <Flex direction="column" gap="1" minWidth="0" align="start">
          <FilePickerButton
            id={id}
            size="2"
            color="gray"
            accept={IMAGE_UPLOAD_TYPES.join(',')}
            onFiles={([file]) => file && image.choose(file)}
            aria-describedby={fieldErrorDescribedBy(id, image.problem, hintId)}
          >
            {image.preview || saved ? 'Change image' : 'Choose image'}
          </FilePickerButton>
          {/* Said as it appears: the chooser leaves the focus on the button. */}
          <Box aria-live="polite">
            <FieldError fieldId={id} message={image.problem} />
          </Box>
        </Flex>
      </Flex>
    </FormField>
  );
};

export default AccountImageField;
