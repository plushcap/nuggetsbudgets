import React from 'react';
import RecordDocumentsCard, { type RecordDocumentsProps } from '../attachments/RecordDocumentsCard';

interface PaycheckDocumentsCardProps extends RecordDocumentsProps {
  paycheckUuid: string;
}

/** A paycheck's documents (its stub), filed in Paychecks unless another folder is chosen. */
const PaycheckDocumentsCard: React.FC<PaycheckDocumentsCardProps> = ({ paycheckUuid, ...card }) => (
  <RecordDocumentsCard {...card} kind="paycheck" recordUuid={paycheckUuid} description="Drop the paystub here: a PDF, or a photo of it." />
);

export default PaycheckDocumentsCard;
