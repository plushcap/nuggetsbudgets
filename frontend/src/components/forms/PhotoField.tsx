import React, { useState } from 'react';
import { Box, Button, Flex, Text } from '@radix-ui/themes';
import FieldError, { fieldErrorDescribedBy } from './FieldError';
import FilePickerButton from './FilePickerButton';
import { IMAGE_UPLOAD_TYPES, imageUploadProblem } from '../../utils/imageUploads';

interface PhotoFieldProps {
  /** The field's id, which its hint's and error's are made from. */
  id: string;
  /** The picture shown now (a stored one's URL, or a picked one's data URL); null for none. */
  preview: string | null;
  /** What the picture is of ("Goal preview"). */
  alt: string;
  /** The picture picked, once it is one the server takes (imageUploadProblem). */
  onPick: (file: File) => void;
  onRemove: () => void;
}

/** The photo a goal's or a loan's card shows: a small preview, and buttons to pick, replace or remove it. */
const PhotoField: React.FC<PhotoFieldProps> = ({ id, preview, alt, onPick, onRemove }) => {
  // Why a picked picture wasn't taken, beside its button: the pages toasted it, and
  // took any image type the server then refused.
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (file: File) => {
    const refused = imageUploadProblem(file);
    setProblem(refused);
    if (!refused) onPick(file);
  };
  return (
    <Flex direction="column" gap="6px" gridColumn="1 / -1">
      <Text as="div" weight="medium" className="note-text">Photo</Text>
      <Flex align="center" gap="3" wrap="wrap">
        <Box
          width="56px"
          height="56px"
          flexShrink="0"
          overflow="hidden"
          className="rounded-[var(--radius-2)] border border-[var(--hairline)] bg-[repeating-linear-gradient(135deg,var(--gray-3)_0_6px,var(--gray-2)_6px_12px)]"
        >
          {preview && <img src={preview} alt={alt} className="size-full object-cover" />}
        </Box>
        <FilePickerButton
          accept={IMAGE_UPLOAD_TYPES.join(',')}
          onFiles={([file]) => file && pick(file)}
          aria-describedby={fieldErrorDescribedBy(id, problem, `${id}-hint`)}
          size="2"
          color="gray"
        >
          {preview ? 'Replace image' : 'Choose image'}
        </FilePickerButton>
        {preview && (
          <Button type="button" size="2" variant="ghost" color="gray" onClick={onRemove} aria-label="Remove image">
            Remove
          </Button>
        )}
      </Flex>
      <Text as="p" id={`${id}-hint`} size="1" color="gray">
        PNG, JPG, GIF or WebP up to 5MB
      </Text>
      {/* Said as it appears: the chooser leaves the focus on the button. */}
      <Box aria-live="polite">
        <FieldError fieldId={id} message={problem} />
      </Box>
    </Flex>
  );
};

export default PhotoField;
