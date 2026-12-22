import { describe, it, expect } from 'vitest';
import type { DocumentFolder } from '@nuggets/shared';
import { folderDropPlace, folderStep, folderTree } from '../documentFolders';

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
