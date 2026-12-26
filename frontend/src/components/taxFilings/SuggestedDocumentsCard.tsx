import React from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { TaxFilingDetail } from '@nuggets/shared';
import { useLinkDocumentMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import SectionCard from '../SectionCard';

/** Documents already in the Taxes folders that look like the year's: put on it with one press, the file itself staying where it is. */
const SuggestedDocumentsCard: React.FC<{ filingUuid: string; documents: TaxFilingDetail['suggested_documents'] }> = ({ filingUuid, documents }) => {
  const link = useLinkDocumentMutation();
  if (documents.length === 0) return null;
  const add = async (uuid: string) => {
    try {
      await link.mutateAsync({ uuid, kind: 'tax_filing', recordUuid: filingUuid });
      toast.success('Added to this year');
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Couldn’t add the document'));
    }
  };
  return (
    <SectionCard label="Already in Documents" description="These look like this year’s." padded>
      <Flex direction="column" gap="3">
        {documents.map((document) => (
          <Flex key={document.uuid} align="center" justify="between" gap="3">
            <Flex direction="column" minWidth="0">
              <Text size="2" truncate>
                {document.name}
              </Text>
              {document.folder_name && (
                <Text size="1" color="gray" truncate>
                  {document.folder_name}
                </Text>
              )}
            </Flex>
            <Button size="1" variant="soft" aria-label={`Add ${document.name} to this year`} onClick={() => void add(document.uuid)} disabled={link.isPending}>
              Add
            </Button>
          </Flex>
        ))}
      </Flex>
    </SectionCard>
  );
};

export default SuggestedDocumentsCard;
