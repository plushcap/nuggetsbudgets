import type React from 'react';
import type { DocumentFolder, UploadFolderResponse } from '@nuggets/shared';

/** A folder in the tree's order (each folder followed by those in it, in their order), with its depth and path. */
export interface FolderNode {
  folder: DocumentFolder;
  /** 0 at the top. */
  depth: number;
  /** Its name with its parents' ("Taxes › W2s"). */
  path: string;
  /** Its documents and those in every folder under it. */
  total: number;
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
  /** Lists the folders in `parent`, and answers how many documents they hold. */
  const visit = (parent: string | null, depth: number, path: string): number => {
    let held = 0;
    // The server lists them in their order.
    for (const folder of children.get(parent) ?? []) {
      if (seen.has(folder.uuid)) continue;
      seen.add(folder.uuid);
      const own = path ? `${path} › ${folder.name}` : folder.name;
      const node: FolderNode = { folder, depth, path: own, total: folder.document_count };
      nodes.push(node);
      node.total += visit(folder.uuid, depth + 1, own);
      held += node.total;
    }
    return held;
  };
  visit(null, 0, '');
  return nodes;
}

/** The folders `uuid`'s folder is in, nearest first; none for a value that is no folder's. */
export function foldersAbove(nodes: readonly FolderNode[], uuid: string): string[] {
  const parentOf = new Map(nodes.map(({ folder }) => [folder.uuid, folder.parent_uuid]));
  const above: string[] = [];
  // The tree's nodes hold no cycle.
  for (let parent = parentOf.get(uuid); parent; parent = parentOf.get(parent)) above.push(parent);
  return above;
}

/** The nodes in sight with only the folders in `open` opened. */
export function openNodes(nodes: readonly FolderNode[], open: ReadonlySet<string>): FolderNode[] {
  // The depth of the closed folder passed over last: what is deeper, until the next at its depth, is in it.
  let closedAt = Infinity;
  return nodes.filter(({ folder, depth }) => {
    if (depth > closedAt) return false;
    closedAt = open.has(folder.uuid) ? Infinity : depth;
    return true;
  });
}

/** The folders that hold a document, in them or under them, and `chosen` with those it is in, though they hold none. */
export function foldersInUse(nodes: readonly FolderNode[], chosen: string): FolderNode[] {
  const kept = new Set([chosen, ...foldersAbove(nodes, chosen)]);
  return nodes.filter(({ folder, total }) => total > 0 || kept.has(folder.uuid));
}

/** Where a record's upload goes by default, as a path ("Accounts › ••1009 Everyday"). */
export const uploadFolderPath = ({ folder_uuid, new_folder_name }: UploadFolderResponse, nodes: readonly FolderNode[]): string =>
  [nodes.find((node) => node.folder.uuid === folder_uuid)?.path, new_folder_name].filter(Boolean).join(' › ') || 'Documents';

/** The same in words, for one each file's name chooses: "Taxes › 2025, by the form in the file’s name". */
export const uploadFolderWords = (upload: UploadFolderResponse, nodes: readonly FolderNode[]): string =>
  `${uploadFolderPath(upload, nodes)}${upload.by_file_name ? ', by the form in the file’s name' : ''}`;

/** The value the pickers use for the library's top. */
export const TOP_FOLDER = 'none';

/** A file's size in KB, or in MB from 1 MB up. */
export const fileSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;

/** "1 document", "3 documents". */
export const documentsWords = (count: number): string => (count === 1 ? '1 document' : `${count} documents`);

/** What the toast says of an upload of `sent` files, `already` of them in the library before. */
export function uploadedMessage(sent: number, already: number, { where = '', kept = 'not added again' } = {}): string {
  const files = (count: number) => (count === 1 ? '1 file' : `${count} files`);
  const added = sent - already;
  const uploaded = `${files(added)} uploaded${where}`;
  if (already === 0) return uploaded;
  const found = `${files(already)} already in Documents, ${kept}`;
  return added === 0 ? found : `${uploaded}; ${found}`;
}

/** The drag type the Documents page gives a document dragged onto a folder: its uuids, as JSON. */
export const DOCUMENT_DRAG_TYPE = 'application/x-nuggets-documents';

/** The documents a drag from the list carries, dropped; none for another drag. */
export function droppedDocuments(event: React.DragEvent): string[] {
  try {
    const uuids = JSON.parse(event.dataTransfer.getData(DOCUMENT_DRAG_TYPE)) as unknown;
    return Array.isArray(uuids) && uuids.every((uuid) => typeof uuid === 'string') ? uuids : [];
  } catch {
    // Not a drag of ours.
    return [];
  }
}

/** The drag type the folder tree gives a folder dragged to another place: its uuid. */
export const FOLDER_DRAG_TYPE = 'application/x-nuggets-folder';

/** Where on a folder a dragged folder is dropped: just above it, into it, or just below it. */
export type FolderDropZone = 'before' | 'into' | 'after';

/** Where a folder goes: into `parentUuid` (null: the top), at `position` among the folders there (left out: last). */
export interface FolderPlace {
  parentUuid: string | null;
  position?: number;
}

/** `uuid` and every folder under it, from the tree's order (a folder's own follow it, deeper). */
function branchOf(nodes: readonly FolderNode[], uuid: string): Set<string> {
  const start = nodes.findIndex((node) => node.folder.uuid === uuid);
  const branch = new Set<string>();
  if (start < 0) return branch;
  branch.add(uuid);
  for (const node of nodes.slice(start + 1)) {
    if (node.depth <= (nodes[start]?.depth ?? 0)) break;
    branch.add(node.folder.uuid);
  }
  return branch;
}

/** The folders in `parentUuid`, in their order. */
const foldersIn = (
  nodes: readonly FolderNode[],
  parentUuid: string | null
): string[] =>
  nodes
    .filter((node) => node.folder.parent_uuid === parentUuid)
    .map((node) => node.folder.uuid);

/** `place`, or null when it is where the folder is already. */
function ifMoved(
  nodes: readonly FolderNode[],
  uuid: string,
  place: FolderPlace
): FolderPlace | null {
  const current = nodes.find((node) => node.folder.uuid === uuid)?.folder
    .parent_uuid;
  if (current !== place.parentUuid) return place;
  const at = foldersIn(nodes, current).indexOf(uuid);
  const last = foldersIn(nodes, current).length - 1;
  return (place.position ?? last) === at ? null : place;
}

/**
 * Where the folder `dragged` goes when dropped on `target` at `zone`: beside it (its place among
 * the folders there, counted without the dragged one) or into it, last. Null when it can't go
 * there (onto itself or a folder under it) or wouldn't move.
 */
export function folderDropPlace(
  nodes: readonly FolderNode[],
  dragged: string,
  target: string,
  zone: FolderDropZone
): FolderPlace | null {
  if (branchOf(nodes, dragged).has(target)) return null;
  // Into its own parent: to the end there (a place, since the server leaves one that stays put).
  if (zone === 'into') {
    const parent = nodes.find((node) => node.folder.uuid === dragged)?.folder.parent_uuid;
    return ifMoved(nodes, dragged, parent === target ? { parentUuid: target, position: foldersIn(nodes, target).length - 1 } : { parentUuid: target });
  }
  const parentUuid =
    nodes.find((node) => node.folder.uuid === target)?.folder.parent_uuid ??
    null;
  const others = foldersIn(nodes, parentUuid).filter(
    (uuid) => uuid !== dragged
  );
  const index = others.indexOf(target);
  return ifMoved(nodes, dragged, {
    parentUuid,
    position: zone === 'before' ? index : index + 1,
  });
}

/** The folder `uuid` one place up (-1) or down (1) among the folders beside it; null at the end. */
export function folderStep(
  nodes: readonly FolderNode[],
  uuid: string,
  step: -1 | 1
): FolderPlace | null {
  const parentUuid =
    nodes.find((node) => node.folder.uuid === uuid)?.folder.parent_uuid ?? null;
  const siblings = foldersIn(nodes, parentUuid);
  const position = siblings.indexOf(uuid) + step;
  return position < 0 || position >= siblings.length
    ? null
    : { parentUuid, position };
}

/** What a drag carries that a folder takes: documents from the list, a folder of the tree, or files from the computer. */
export const carries = (event: React.DragEvent): 'documents' | 'folder' | 'files' | null => {
  const types = Array.from(event.dataTransfer.types);
  if (types.includes(DOCUMENT_DRAG_TYPE)) return 'documents';
  if (types.includes(FOLDER_DRAG_TYPE)) return 'folder';
  if (types.includes('Files')) return 'files';
  return null;
};
