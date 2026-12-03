import React from 'react';
import { useDeletePaycheckAttachmentMutation, useUploadPaycheckAttachmentsMutation } from '../../hooks/queries';
import RecordDocumentsCard, { type RecordDocumentsProps } from '../attachments/RecordDocumentsCard';

interface PaycheckDocumentsCardProps extends RecordDocumentsProps {
  paycheckUuid: string;
}

/** A paycheck's documents (its stub): uploaded to POST /paychecks/:uuid/attachments, opened and deleted through the attachment routes. */
const PaycheckDocumentsCard: React.FC<PaycheckDocumentsCardProps> = ({ paycheckUuid, ...card }) => {
  const upload = useUploadPaycheckAttachmentsMutation();
  const remove = useDeletePaycheckAttachmentMutation();
  return (
    <RecordDocumentsCard
      {...card}
      description="Drop the paystub here: a PDF, or a photo of it."
      noun="paycheck"
      logFields={{ paycheckUuid }}
      upload={(files) => upload.mutateAsync({ uuid: paycheckUuid, files })}
      remove={(attachmentUuid) => remove.mutateAsync(attachmentUuid)}
    />
  );
};

export default PaycheckDocumentsCard;
