import React, { useState } from 'react';
import { Badge, Button, Dialog, Flex, ScrollArea, Text, TextField } from '@radix-ui/themes';
import { Search } from 'lucide-react';
import toast from 'react-hot-toast';
import type { DocumentResponse } from '@nuggets/shared';
import { useDocumentsQuery, useLinkDocumentMutation } from '../../hooks/queries';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { RecordDocumentKind } from '../../services/api';
import { formatInstantDate, MEDIUM_DATE } from '../../utils/dateUtils';
import { apiErrorMessage } from '../../utils/errors';
import { EMPTY_LIST } from '../../utils/emptyList';
import { logger } from '../../utils/logger';
import { eyebrowText } from '../Eyebrow';

interface AddFromLibraryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: RecordDocumentKind;
  recordUuid: string;
  /** The uuids of the documents on the record already. */
  linked: ReadonlySet<string>;
}

/**
 * Puts a document already in the library on a record: the documents not on any record yet first
 * (a bulk upload waiting to be linked), or any by name.
 */
const AddFromLibraryDialog: React.FC<AddFromLibraryDialogProps> = ({ open, onOpenChange, kind, recordUuid, linked }) => {
  const [search, setSearch] = useState('');
  const [unlinkedOnly, setUnlinkedOnly] = useState(true);
  const settled = useDebouncedValue(search.trim(), 250);
  const query = useDocumentsQuery({ search: settled || undefined, linked: unlinkedOnly ? false : undefined, limit: 25 }, { enabled: open });
  const documents: readonly DocumentResponse[] = query.data?.documents ?? EMPTY_LIST;
  const link = useLinkDocumentMutation();

  const add = async (document: DocumentResponse) => {
    try {
      await link.mutateAsync({ uuid: document.uuid, kind, recordUuid });
      toast.success(`Added “${document.name}”`);
    } catch (error) {
      logger.error({ err: error, documentUuid: document.uuid, kind }, 'Failed to link a document');
      toast.error(apiErrorMessage(error, 'Failed to add the document'));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="560px">
        <Dialog.Title>Add from Documents</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="3">
          Put a document already uploaded on this record. It stays where it is filed, and on anything else it is on.
        </Dialog.Description>
        <Flex direction="column" gap="3">
          <Flex gap="2" align="center" wrap="wrap">
            <TextField.Root
              className="flex-1"
              placeholder="Search by name"
              aria-label="Search documents by name"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            >
              <TextField.Slot>
                <Search size={14} aria-hidden />
              </TextField.Slot>
            </TextField.Root>
            <Button variant={unlinkedOnly ? 'solid' : 'soft'} color="gray" size="2" onClick={() => setUnlinkedOnly((on) => !on)} aria-pressed={unlinkedOnly}>
              Not on a record yet
            </Button>
          </Flex>
          <ScrollArea type="auto" scrollbars="vertical" className="max-h-[360px]">
            <Flex direction="column" asChild>
              <ul aria-label="Documents">
                {documents.map((document) => {
                  const here = linked.has(document.uuid);
                  return (
                    <Flex asChild key={document.uuid} align="center" justify="between" gap="2" py="2" pr="2" className="border-b border-[var(--hairline-soft)] last:border-b-0">
                      <li>
                        <Flex direction="column" minWidth="0">
                          <Text size="2" weight="medium" truncate>
                            {document.name}
                          </Text>
                          <Text size="1" color="gray" truncate>
                            {eyebrowText(
                              document.file_extension?.toUpperCase(),
                              formatInstantDate(document.created_at, 'en-US', MEDIUM_DATE),
                              document.links.length === 0 ? 'On no record' : document.links.map((l) => l.label).join('; '),
                            )}
                          </Text>
                        </Flex>
                        {here ? (
                          <Badge color="gray" variant="soft">
                            On this record
                          </Badge>
                        ) : (
                          <Button size="1" variant="soft" onClick={() => void add(document)} loading={link.isPending && link.variables?.uuid === document.uuid}>
                            Add
                          </Button>
                        )}
                      </li>
                    </Flex>
                  );
                })}
              </ul>
            </Flex>
            {!query.isLoading && documents.length === 0 && (
              <Text as="p" size="2" color="gray" my="4">
                {unlinkedOnly ? 'Every document is on a record. Turn off “Not on a record yet” to see them all.' : 'No document matches.'}
              </Text>
            )}
          </ScrollArea>
          <Flex justify="end">
            <Dialog.Close>
              <Button variant="soft" color="gray">
                Done
              </Button>
            </Dialog.Close>
          </Flex>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AddFromLibraryDialog;
