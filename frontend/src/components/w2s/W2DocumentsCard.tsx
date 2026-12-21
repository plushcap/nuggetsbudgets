import React from 'react';
import RecordDocumentsCard, { type RecordDocumentsProps } from '../attachments/RecordDocumentsCard';

interface W2DocumentsCardProps extends RecordDocumentsProps {
  w2Uuid: string;
}

/** A W-2's documents (the form itself, as a PDF or a photo of it), filed in Taxes › W2s unless another folder is chosen. */
const W2DocumentsCard: React.FC<W2DocumentsCardProps> = ({ w2Uuid, ...card }) => (
  <RecordDocumentsCard {...card} kind="w2" recordUuid={w2Uuid} description="Drop the W-2 here: its PDF, or a photo of it." />
);

export default W2DocumentsCard;
