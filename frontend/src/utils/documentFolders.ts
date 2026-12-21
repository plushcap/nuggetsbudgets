import type { DocumentFolder } from '@nuggets/shared';

/** A folder in the tree's order (each folder followed by those in it, by name), with its depth and path. */
export interface FolderNode {
  folder: DocumentFolder;
  /** 0 at the top. */
  depth: number;
  /** Its name with its parents' ("Taxes › W2s"). */
  path: string;
}

/** The folders as a tree, flattened in the order the pages list them. */
export function folderTree(folders: readonly DocumentFolder[]): FolderNode[] {
  const children = new Map<string | null, DocumentFolder[]>();
  for (const folder of folders) {
    const siblings = children.get(folder.parent_uuid) ?? [];
    siblings.push(folder);
    children.set(folder.parent_uuid, siblings);
  }
  const nodes: FolderNode[] = [];
  const seen = new Set<string>();
  const visit = (parent: string | null, depth: number, path: string) => {
    const siblings = [...(children.get(parent) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    for (const folder of siblings) {
      if (seen.has(folder.uuid)) continue;
      seen.add(folder.uuid);
      const own = path ? `${path} › ${folder.name}` : folder.name;
      nodes.push({ folder, depth, path: own });
      visit(folder.uuid, depth + 1, own);
    }
  };
  visit(null, 0, '');
  return nodes;
}

/** The uuids of `uuid` and every folder under it. */
export function folderAndBelow(folders: readonly DocumentFolder[], uuid: string): Set<string> {
  const below = new Set([uuid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parent_uuid !== null && below.has(folder.parent_uuid) && !below.has(folder.uuid)) {
        below.add(folder.uuid);
        grew = true;
      }
    }
  }
  return below;
}

/** The folder a default key names ("paychecks"), if the ledger still has it. */
export const folderByKey = (folders: readonly DocumentFolder[], key: string | null): DocumentFolder | undefined =>
  key === null ? undefined : folders.find((folder) => folder.default_key === key);

/** The value the pickers use for the library's top. */
export const TOP_FOLDER = 'none';

/** A file's size in KB, or in MB from 1 MB up. */
export const fileSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

/** The drag type the Documents page gives a document dragged onto a folder: its uuids, as JSON. */
export const DOCUMENT_DRAG_TYPE = 'application/x-nuggets-documents';
