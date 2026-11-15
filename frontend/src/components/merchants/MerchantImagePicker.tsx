import React, { useState } from 'react';
import { Box } from '@radix-ui/themes';
import FilePickerButton from '../forms/FilePickerButton';
import FieldError, { fieldErrorDescribedBy } from '../forms/FieldError';
import { IMAGE_UPLOAD_TYPES, imageUploadProblem } from '../../utils/imageUploads';

interface MerchantImagePickerProps {
  /** The button's id: the logo field's label and hint go by it. */
  id: string;
  label: string;
  /** The id of the field's hint, read after the button's name. */
  hintId?: string;
  /** The picture picked, once it is one the server takes (imageUploadProblem). */
  onChoose: (file: File) => void;
}

/**
 * The merchant form's image picker: a button that opens the file chooser (FilePickerButton),
 * so keyboard and screen-reader users can reach it (a label around a hidden input is mouse-only).
 * A picture the server wouldn't take isn't chosen, and the picker says why under its button
 * (it used to be taken, and its upload failed after the merchant was saved).
 */
const MerchantImagePicker: React.FC<MerchantImagePickerProps> = ({ id, label, hintId, onChoose }) => {
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (file: File) => {
    const found = imageUploadProblem(file);
    setProblem(found);
    if (!found) onChoose(file);
  };
  return (
    <>
      <FilePickerButton
        id={id}
        size="2"
        color="gray"
        accept={IMAGE_UPLOAD_TYPES.join(',')}
        onFiles={([file]) => file && pick(file)}
        aria-describedby={fieldErrorDescribedBy(id, problem, hintId)}
      >
        {label}
      </FilePickerButton>
      {/* Said as it appears: the chooser leaves the focus on the button. */}
      <Box aria-live="polite">
        <FieldError fieldId={id} message={problem} />
      </Box>
    </>
  );
};

export default MerchantImagePicker;
