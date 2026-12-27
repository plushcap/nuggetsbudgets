import React, { useId } from 'react';
import { Flex, Select, Text } from '@radix-ui/themes';
import type { UploadFolderResponse } from '@nuggets/shared';
import type { UploadFolder } from '../../services/api';
import { TOP_FOLDER, uploadFolderPath, type FolderNode } from '../../utils/documentFolders';

/** The picker's value for a default that is no one folder there: one the upload makes, or one each file's name chooses. */
const SERVER_CHOICE = 'default';

interface UploadFolderPickerProps {
  /** Where an upload goes: undefined for the record's default folder, null for the library's top. */
  value: UploadFolder;
  onChange: (folder: UploadFolder) => void;
  /** The record's default folder, as the server says it. */
  byDefault: UploadFolderResponse;
  /** Every folder. */
  tree: readonly FolderNode[];
}

/** "Uploads go to …": a record's default folder until another is picked. */
const UploadFolderPicker: React.FC<UploadFolderPickerProps> = ({ value, onChange, byDefault, tree }) => {
  const id = useId();
  const serverChooses = byDefault.new_folder_name !== null || byDefault.by_file_name === true;
  const shown = value === undefined && serverChooses ? SERVER_CHOICE : ((value === undefined ? byDefault.folder_uuid : value) ?? TOP_FOLDER);
  return (
    <Flex align="center" gap="2" minWidth="0">
      <Text as="label" htmlFor={id} size="1" color="gray" className="whitespace-nowrap">
        Uploads go to
      </Text>
      <Select.Root size="1" value={shown} onValueChange={(next) => onChange(next === SERVER_CHOICE ? undefined : next === TOP_FOLDER ? null : next)}>
        {/* A long folder path is cut to the width there is. */}
        <Flex minWidth="0">
          <Select.Trigger id={id} variant="ghost" className="box-border! max-w-full" />
        </Flex>
        <Select.Content>
          {serverChooses && (
            <Select.Item value={SERVER_CHOICE}>
              {uploadFolderPath(byDefault, tree)}
              {byDefault.by_file_name ? ', by the form in the file’s name' : ' (new folder)'}
            </Select.Item>
          )}
          <Select.Item value={TOP_FOLDER}>Documents (no folder)</Select.Item>
          {tree.map((node) => (
            <Select.Item key={node.folder.uuid} value={node.folder.uuid}>
              {node.path}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </Flex>
  );
};

export default UploadFolderPicker;
