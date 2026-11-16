import React, { useState } from 'react';
import { Button, DropdownMenu } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { saveCsv } from '../../utils/reportCsv';

/** One file a report exports: what the menu calls it, its name, and how to write it. */
export interface CsvFile {
  label: string;
  fileName: string;
  /** The CSV text: from the page's answer, or (a paged list) every page of it. */
  build: () => string | Promise<string>;
}

interface ExportCsvButtonProps {
  /** One file is a button; several, a menu of them. */
  files: readonly CsvFile[];
}

/**
 * A report's "Export CSV": the header action every report has. It writes the figures the page
 * shows for its current settings (utils/reportCsv.ts) and saves them; a failure is a toast.
 */
const ExportCsvButton: React.FC<ExportCsvButtonProps> = ({ files }) => {
  const [busy, setBusy] = useState(false);
  const save = async (file: CsvFile) => {
    setBusy(true);
    try {
      saveCsv(await file.build(), file.fileName);
    } catch (err) {
      logger.error({ err }, 'CSV export failed');
      toast.error(apiErrorMessage(err, 'Export failed'));
    } finally {
      setBusy(false);
    }
  };

  const [only] = files;
  if (files.length === 1 && only) {
    return (
      <Button size="3" variant="soft" color="gray" loading={busy} onClick={() => void save(only)}>
        Export CSV
      </Button>
    );
  }
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button size="3" variant="soft" color="gray" loading={busy}>
          Export CSV
          <ChevronDown size={15} aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        {files.map((file) => (
          <DropdownMenu.Item key={file.fileName} onSelect={() => void save(file)}>
            {file.label}
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
};

export default ExportCsvButton;
