import { describe, it, expect } from 'vitest';
import type { DocumentFolder } from '@nuggets/shared';
import { folderDropPlace, folderStep, folderTree, uploadedMessage } from '../documentFolders';

const folder = (uuid: string, name: string, parent_uuid: string | null = null): DocumentFolder => ({
  uuid,
  name,
  parent_uuid,
  default_key: null,
  document_count: 0,
});

// As the server lists them, in their order: Receipts, Taxes (W2s, 1099s), Bills.
const nodes = folderTree([
  folder('r', 'Receipts'),
  folder('t', 'Taxes'),
  folder('b', 'Bills'),
  folder('w', 'W2s', 't'),
  folder('n', '1099s', 't'),
]);

describe('the folder tree’s order', () => {
  it('keeps the server’s order under each parent, not the names’', () => {
    expect(nodes.map((node) => node.path)).toEqual(['Receipts', 'Taxes', 'Taxes › W2s', 'Taxes › 1099s', 'Bills']);
  });
});

describe('a folder’s documents', () => {
  it('counts those in the folders under it, however deep', () => {
    const counted = (uuid: string, parent: string | null, document_count: number) => ({ ...folder(uuid, uuid, parent), document_count });
    const tree = folderTree([counted('taxes', null, 1), counted('2025', 'taxes', 0), counted('w2s', '2025', 3), counted('1099s', '2025', 4), counted('bills', null, 2)]);
    expect(tree.map((node) => [node.folder.uuid, node.total])).toEqual([['taxes', 8], ['2025', 7], ['w2s', 3], ['1099s', 4], ['bills', 2]]);
  });
});

describe('what an upload’s toast says', () => {
  it('counts the files added apart from those the library had', () => {
    expect(uploadedMessage(1, 0)).toBe('1 file uploaded');
    expect(uploadedMessage(2, 0, { where: ' to Taxes' })).toBe('2 files uploaded to Taxes');
    expect(uploadedMessage(2, 1, { where: ' to Taxes' })).toBe('2 files uploaded to Taxes; 1 file already in Documents, not added again');
    expect(uploadedMessage(0, 2, { kept: 'linked here' })).toBe('2 files already in Documents, linked here');
  });
});

describe('where a dragged folder goes', () => {
  it('goes above or below a folder, counted without itself', () => {
    expect(folderDropPlace(nodes, 'b', 'r', 'before')).toEqual({ parentUuid: null, position: 0 });
    expect(folderDropPlace(nodes, 'r', 'b', 'after')).toEqual({ parentUuid: null, position: 2 });
    expect(folderDropPlace(nodes, 'r', 't', 'after')).toEqual({ parentUuid: null, position: 1 });
  });

  it('goes beside a folder in another parent, into that parent', () => {
    expect(folderDropPlace(nodes, 'b', 'n', 'before')).toEqual({ parentUuid: 't', position: 1 });
    expect(folderDropPlace(nodes, 'w', 'r', 'after')).toEqual({ parentUuid: null, position: 1 });
  });

  it('goes into a folder, last', () => {
    expect(folderDropPlace(nodes, 'r', 't', 'into')).toEqual({ parentUuid: 't' });
    // Into its own parent: to the end there, by its place.
    expect(folderDropPlace(nodes, 'w', 't', 'into')).toEqual({ parentUuid: 't', position: 1 });
  });

  it('can’t go onto itself or into a folder under it', () => {
    expect(folderDropPlace(nodes, 't', 't', 'into')).toBeNull();
    expect(folderDropPlace(nodes, 't', 'w', 'into')).toBeNull();
    expect(folderDropPlace(nodes, 't', 'n', 'after')).toBeNull();
  });

  it('is nothing where it is already', () => {
    expect(folderDropPlace(nodes, 'r', 't', 'before')).toBeNull();
    expect(folderDropPlace(nodes, 't', 'r', 'after')).toBeNull();
    expect(folderDropPlace(nodes, 'n', 't', 'into')).toBeNull();
  });

  it('moves one place up or down, never past the ends', () => {
    expect(folderStep(nodes, 't', -1)).toEqual({ parentUuid: null, position: 0 });
    expect(folderStep(nodes, 't', 1)).toEqual({ parentUuid: null, position: 2 });
    expect(folderStep(nodes, 'r', -1)).toBeNull();
    expect(folderStep(nodes, 'n', 1)).toBeNull();
  });
});
