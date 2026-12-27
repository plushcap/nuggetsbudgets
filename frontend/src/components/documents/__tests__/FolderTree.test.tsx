import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { DocumentFolderListResponse } from '@nuggets/shared';
import FolderTree from '../FolderTree';
import { FOLDER_DRAG_TYPE } from '../../../utils/documentFolders';

const data: DocumentFolderListResponse = {
  folders: [
    { uuid: 'r', name: 'Receipts', parent_uuid: null, default_key: 'receipts', document_count: 0 },
    { uuid: 't', name: 'Taxes', parent_uuid: null, default_key: 'taxes', document_count: 0 },
    { uuid: 'w', name: 'W2s', parent_uuid: 't', default_key: 'w2s', document_count: 0 },
  ],
  unfiled: 0,
  total: 0,
};

const tree = (onMoveFolder: () => void, chosen: string, arranged: boolean, onDropFiles = vi.fn()) => (
  <Theme>
    <FolderTree
      data={data}
      chosen={chosen}
      onChoose={vi.fn()}
      onDropDocuments={vi.fn()}
      onDropFiles={onDropFiles}
      arrange={arranged ? { onMoveFolder, onNewFolder: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() } : undefined}
    />
  </Theme>
);
const show = () => {
  const onMoveFolder = vi.fn();
  render(tree(onMoveFolder, 'all', true));
  return onMoveFolder;
};
const caret = (name: string) => screen.getByRole('button', { name: `Folders in ${name}` });

const rowOf = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}(?!: more)`) }).closest('li')!;
const drag = () => {
  const types: string[] = [];
  return {
    types,
    effectAllowed: '',
    dropEffect: '',
    setData: (type: string) => types.push(type),
    getData: () => '',
    files: [],
  };
};

describe('dragging a folder in the folder tree', () => {
  it('drops a folder into another', () => {
    const onMoveFolder = show();
    const transfer = drag();
    fireEvent.dragStart(rowOf('Receipts'), { dataTransfer: transfer });
    expect(transfer.types).toEqual([FOLDER_DRAG_TYPE]);
    // The middle of a row (jsdom's rows have no height): into it.
    expect(fireEvent.dragOver(rowOf('Taxes'), { dataTransfer: transfer })).toBe(false);
    fireEvent.drop(rowOf('Taxes'), { dataTransfer: transfer });
    expect(onMoveFolder).toHaveBeenCalledWith('r', { parentUuid: 't' });
  });

  it('won’t drop a folder into itself or a folder under it, and takes one out to the top', () => {
    const onMoveFolder = show();
    fireEvent.click(caret('Taxes'));
    const transfer = drag();
    fireEvent.dragStart(rowOf('Taxes'), { dataTransfer: transfer });
    // Not prevented: the browser shows it can't go there.
    expect(fireEvent.dragOver(rowOf('W2s'), { dataTransfer: transfer })).toBe(true);
    fireEvent.drop(rowOf('W2s'), { dataTransfer: transfer });
    expect(onMoveFolder).not.toHaveBeenCalled();

    const out = drag();
    fireEvent.dragStart(rowOf('W2s'), { dataTransfer: out });
    fireEvent.drop(rowOf('Not in a folder'), { dataTransfer: out });
    expect(onMoveFolder).toHaveBeenCalledWith('w', { parentUuid: null });
  });

  it('moves a folder up from its menu, and offers no Move up for the first', async () => {
    const onMoveFolder = show();
    await userEvent.click(screen.getByRole('button', { name: 'Taxes: more' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move up' }));
    expect(onMoveFolder).toHaveBeenCalledWith('t', { parentUuid: null, position: 0 });

    await userEvent.click(screen.getByRole('button', { name: 'Receipts: more' }));
    expect(await screen.findByRole('menuitem', { name: 'Move up' })).toHaveAttribute('data-disabled');
  });
});

describe('opening and closing folders', () => {
  it('starts with every folder closed, and a caret only where there are folders to show', async () => {
    show();
    expect(screen.queryByText('W2s')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Folders in Receipts' })).not.toBeInTheDocument();
    expect(caret('Taxes')).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(caret('Taxes'));
    expect(screen.getByText('W2s')).toBeInTheDocument();
    expect(caret('Taxes')).toHaveAttribute('aria-expanded', 'true');

    await userEvent.click(caret('Taxes'));
    expect(screen.queryByText('W2s')).not.toBeInTheDocument();
  });

  it('opens what the folder shown is in, and lets it be closed again', async () => {
    const { rerender } = render(tree(vi.fn(), 'all', true));
    rerender(tree(vi.fn(), 'w', true));
    expect(screen.getByText('W2s')).toBeInTheDocument();
    await userEvent.click(caret('Taxes'));
    expect(screen.queryByText('W2s')).not.toBeInTheDocument();
  });

  it('opens a closed folder a drag rests on', () => {
    vi.useFakeTimers();
    try {
      show();
      fireEvent.dragOver(rowOf('Taxes'), { dataTransfer: { types: ['Files'], files: [], dropEffect: '' } });
      act(() => void vi.advanceTimersByTime(300));
      expect(screen.queryByText('W2s')).not.toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(500));
      expect(screen.getByText('W2s')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the folder another is moved into', () => {
    show();
    const transfer = drag();
    fireEvent.dragStart(rowOf('Receipts'), { dataTransfer: transfer });
    fireEvent.drop(rowOf('Taxes'), { dataTransfer: transfer });
    expect(screen.getByText('W2s')).toBeInTheDocument();
  });
});

it('only shows and fills the folders where they aren’t arranged', () => {
  const onDropFiles = vi.fn();
  render(tree(vi.fn(), 'all', false, onDropFiles));
  expect(screen.queryByRole('button', { name: /: more$/ })).not.toBeInTheDocument();
  expect(rowOf('Taxes')).not.toHaveAttribute('draggable');
  const files = [new File(['x'], 'a.pdf')];
  fireEvent.drop(rowOf('Taxes'), { dataTransfer: { types: ['Files'], files } });
  fireEvent.drop(rowOf('Not in a folder'), { dataTransfer: { types: ['Files'], files } });
  fireEvent.drop(rowOf('All documents'), { dataTransfer: { types: ['Files'], files } });
  expect(onDropFiles.mock.calls.map((call) => call[1])).toEqual(['t', null, undefined]);
});
