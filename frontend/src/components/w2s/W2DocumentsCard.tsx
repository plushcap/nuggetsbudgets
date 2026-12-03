import React from 'react';
import { useDeleteW2AttachmentMutation, useUploadW2AttachmentsMutation } from '../../hooks/queries';
import RecordDocumentsCard, { type RecordDocumentsProps } from '../attachments/RecordDocumentsCard';

interface W2DocumentsCardProps extends RecordDocumentsProps {
  w2Uuid: string;
}

/**
 * A W-2's documents (the form itself, as a PDF or a photo of it): uploaded to POST
 * /w2s/:uuid/attachments, opened and deleted through the attachment routes, as a paycheck's are.
 */
const W2DocumentsCard: React.FC<W2DocumentsCardProps> = ({ w2Uuid, ...card }) => {
  const upload = useUploadW2AttachmentsMutation();
  const remove = useDeleteW2AttachmentMutation();
  return (
    <RecordDocumentsCard
      {...card}
      description="Drop the W-2 here: its PDF, or a photo of it."
      noun="W-2"
      logFields={{ w2Uuid }}
      upload={(files) => upload.mutateAsync({ uuid: w2Uuid, files })}
      remove={(attachmentUuid) => remove.mutateAsync(attachmentUuid)}
    />
  );
};

export default W2DocumentsCard;
