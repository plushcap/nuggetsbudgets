import type { DocumentFolder } from '@nuggets/shared';

/** A folder in the tree's order (each folder followed by those in it, in their order), with its depth and path. */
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
    // The server lists them in their order.
    for (const folder of children.get(parent) ?? []) {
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
