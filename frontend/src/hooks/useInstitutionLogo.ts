import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { useDeleteInstitutionLogoMutation, useUploadInstitutionLogoMutation } from './queries/referenceData';
import { logger } from '../utils/logger';

export interface InstitutionLogoChoice {
  /** The chosen logo as a data URL, once read, for its preview. */
  preview: string | null;
  /** Keeps the chosen file (one imageUploadProblem passed) and reads its preview. */
  choose: (picked: File) => void;
  /** Forgets the chosen logo. */
  forget: () => void;
  /** The saved logo is to be removed when the institution is saved. */
  removeSaved: boolean;
  setRemoveSaved: (remove: boolean) => void;
  /**
   * Once the institution `uuid` has been saved: uploads the chosen logo (replacing any), or
   * removes the saved one when asked to (`hadLogo`). A failure is logged and shown as a toast,
   * not thrown: the institution itself was saved.
   */
  saveFor: (uuid: string, hadLogo: boolean) => Promise<void>;
}

/** The logo the add and edit institution forms upload, or remove, after saving the institution. */
export function useInstitutionLogo(): InstitutionLogoChoice {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [removeSaved, setRemoveSaved] = useState(false);
  const upload = useUploadInstitutionLogoMutation();
  const remove = useDeleteInstitutionLogoMutation();

  const choose = (picked: File) => {
    setFile(picked);
    setRemoveSaved(false);
    const reader = new FileReader();
    reader.onload = (loaded) => {
      setPreview(loaded.target?.result as string);
    };
    reader.readAsDataURL(picked);
  };

  const forget = () => {
    setFile(null);
    setPreview(null);
  };

  const saveFor = async (uuid: string, hadLogo: boolean) => {
    try {
      if (file) await upload.mutateAsync({ uuid, logo: file });
      else if (removeSaved && hadLogo) await remove.mutateAsync(uuid);
    } catch (logoError) {
      logger.warn({ err: logoError, institutionUuid: uuid }, 'Failed to save institution logo');
      toast.error(file ? 'The institution was saved, but its logo could not be uploaded.' : 'The institution was saved, but its logo could not be removed.');
    }
  };

  return { preview, choose, forget, removeSaved, setRemoveSaved, saveFor };
}
