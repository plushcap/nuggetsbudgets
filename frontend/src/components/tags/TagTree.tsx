import React, { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Card, DropdownMenu, Flex, Grid, IconButton, Text } from '@radix-ui/themes';
import { ChevronsDownUp, ChevronsUpDown, CornerDownRight, GripVertical, MoreHorizontal } from 'lucide-react';
import { TAG_DEEPEST_LEVEL } from '@nuggets/shared';
import { Money } from '../LedgerMoneyFormat';
import { rowClick } from '../StretchedLink';
import { TagGlyph } from '../tagOptionContent';
import { CARD_FLUSH, SMALL_TEXT, cx } from '../templateStyles';
import type { TagTreeNode, TagTreeRow } from '../../utils/tagTree';
import { hasCommandModifier } from '../../hooks/usePageShortcuts';

/** A tag's figures for the period shown: how many transactions carry it or a tag under it, and their pre-signed sum. */
export interface TagPeriodFigure {
  count: number;
  amount: number | string;
}

/**
 * The figures beside each tag. `period`: the count and the sum for the period the header's
 * stepper shows, parents rolling up the tags under them (`byUuid` is undefined while they
 * load). `count`: the page couldn't get those, so each tag shows how many transactions carry
 * it in all, as the tag list answers it.
 */
export type TagFigures =
  | { kind: 'period'; label: string; byUuid: ReadonlyMap<string, TagPeriodFigure> | undefined }
  | { kind: 'count' };

/** What a page may ask of the tree. */
export interface TagTreeHandle {
  /**
   * Puts the keyboard on a tag's row: the first of `ids` that is shown (the tag, then the tags
   * above it, for one folded away), else the tree's own tab stop. The row keeps the focus
   * through the tree's redraws (a move reorders the rows, and a reordered row drops it) until
   * the person next presses a key or the pointer.
   */
  focusTag: (ids: readonly number[]) => void;
}

interface TagTreeProps {
  /** For the page to send the keyboard back to a tag's row (after its Move dialog closes). */
  handle?: React.Ref<TagTreeHandle> | undefined;
  rows: readonly TagTreeRow[];
  figures: TagFigures;
  /** Every branch is held open (a search is on), so the carets do nothing. */
  everyBranch: boolean;
  /**
   * The heading row's button that opens or closes every branch at once: which of the two it
   * does now, or undefined when no tag has tags under it.
   */
  allBranches?: 'collapse' | 'expand' | undefined;
  onAllBranches: () => void;
  onToggle: (tag: TagTreeNode) => void;
  onOpen: (tag: TagTreeNode) => void;
  onEdit: (tag: TagTreeNode) => void;
  onAddChild: (tag: TagTreeNode) => void;
  onMove: (tag: TagTreeNode) => void;
  onToggleActive: (tag: TagTreeNode) => void;
  onDelete: (tag: TagTreeNode) => void;
  /** A tag was dragged onto another, or onto the column headings (`null`: the top level). */
  onDropOn: (dragged: TagTreeNode, target: TagTreeNode | null) => void;
}

// The tree's columns: the tag, its figures, its actions. A phone drops the count (it goes
// under the name) and the Move button (it is in the row's menu). The wide layout starts at
// 768px: Radix's `sm` in the props here, Tailwind's `md:` in the classes that hide a cell
// (Tailwind's `sm:` is 640px, where the grid still has the phone's three columns).
const COLUMNS = {
  period: { initial: 'minmax(0,1fr) 92px 28px', sm: 'minmax(0,1fr) 110px 120px 72px' },
  count: { initial: 'minmax(0,1fr) 92px 28px', sm: 'minmax(0,1fr) 120px 72px' },
} as const;
const ROW_GRID = { gapX: { initial: '2', sm: '3' }, px: { initial: '3', sm: '4' }, align: 'center' } as const;
// A row action: the design's 28px square (a ghost button's box is its content: 20px and its 4px padding),
// with none of a ghost button's pull into the gap.
const ROW_ACTION = 'm-0! size-[20px]';
const DROP_TARGET = 'bg-[var(--accent-3)] shadow-[inset_0_0_0_2px_var(--accent-8)]';
/** The keyboard's row: the theme's focus ring, drawn inside the row (the card clips an outline). */
const ROW_FOCUS = 'outline-hidden focus-visible:shadow-[inset_0_0_0_2px_var(--focus-8)]';
/** How long typed letters keep adding to the name looked for. */
export const TYPE_AHEAD_MS = 600;
/** The header row stands for the top level while a tag is dragged. */
const TOP_LEVEL = -1;

/** The expand and collapse mark: the design's small solid triangle, pointing down when open. */
const Caret: React.FC<{ open: boolean }> = ({ open }) => (
  <svg width="9" height="9" viewBox="0 0 9 9" fill="currentColor" aria-hidden="true" className={cx('transition-transform', !open && '-rotate-90')}>
    <path d="M1 2.5h7L4.5 7.5z" />
  </svg>
);

const HeaderLabel: React.FC<{ align?: 'right'; className?: string; children: React.ReactNode }> = ({ align, className, children }) => (
  <Text as="div" color="gray" {...(align ? { align } : {})} className={cx('caps-label tracking-[0.1em]!', className)}>
    {children}
  </Text>
);

/**
 * The tag tree: one card, a heading row, then a row per tag shown, indented under its parent.
 * A row has the drag handle, the caret, the tag's icon in its colour, its name (a link to the
 * tag's page; a click anywhere on the row follows it), the period's figures and its actions.
 * Dragging a row onto another nests it there; onto the heading row moves it to the top level.
 *
 * With a keyboard it is a tree (the WAI-ARIA tree pattern): one tab stop, on the row last
 * used. Up and Down move through the rows shown, Right opens a branch or steps to its first
 * tag, Left closes it or steps to the tag above, Home and End go to the first and last row,
 * typed letters go to the next tag whose name starts with them, Enter opens the tag's page and
 * Shift+M its Move dialog. Tab goes on from the row to its own Move and More buttons, then
 * out of the tree. The rows are one flat list, so each says its level, its place among its
 * siblings and how many they are.
 */
const TagTree: React.FC<TagTreeProps> = ({ handle, rows, figures, everyBranch, allBranches, onAllBranches, onToggle, onOpen, onEdit, onAddChild, onMove, onToggleActive, onDelete, onDropOn }) => {
  const [dragged, setDragged] = useState<TagTreeNode | null>(null);
  const [overId, setOverId] = useState<number | null>(null);

  // The keyboard's row: the tree's one tab stop. The first row until another is used, or when that one is gone.
  const treeRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const [activeId, setActiveId] = useState<number | null>(null);
  const tabStopId = rows.some((row) => row.tag.id === activeId) ? activeId : (rows[0]?.tag.id ?? null);
  const rowElement = (id: number | null) => (id === null ? null : (treeRef.current?.querySelector<HTMLElement>(`[data-tag-id="${id}"]`) ?? null));
  const focusRowAt = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setActiveId(row.tag.id);
    rowElement(row.tag.id)?.focus();
  };

  // A row the page asked the keyboard onto (TagTreeHandle.focusTag), held until the person acts again.
  const wanted = useRef<readonly number[] | null>(null);
  const focusWanted = () => {
    if (!wanted.current) return;
    const active = document.activeElement;
    // Only while the focus is nowhere (a redrawn row dropped it) or still in the tree.
    if (active && active !== document.body && !treeRef.current?.contains(active)) return;
    const id = wanted.current.find((candidate) => rowElement(candidate)) ?? tabStopId;
    const row = rowElement(id);
    if (row && row !== active) row.focus();
  };
  useImperativeHandle(handle, () => ({
    focusTag: (ids) => {
      wanted.current = ids;
      focusWanted();
    },
  }));
  useLayoutEffect(focusWanted);
  useEffect(() => {
    const release = () => {
      wanted.current = null;
    };
    document.addEventListener('keydown', release, true);
    document.addEventListener('pointerdown', release, true);
    return () => {
      document.removeEventListener('keydown', release, true);
      document.removeEventListener('pointerdown', release, true);
    };
  }, []);

  // Each row's place among the rows shown under the same tag, for a screen reader ("2 of 5").
  const siblings = new Map<number | null, number[]>();
  for (const { tag } of rows) siblings.set(tag.parent_id, [...(siblings.get(tag.parent_id) ?? []), tag.id]);

  // Letters typed on a row: the next tag whose name starts with them.
  const typed = useRef({ text: '', at: 0 });
  const typeAhead = (index: number, key: string, now: number) => {
    const text = now - typed.current.at > TYPE_AHEAD_MS ? key : typed.current.text + key;
    typed.current = { text, at: now };
    // One letter looks from the next row on; more keep to this row while it still matches.
    const start = text.length === 1 ? index + 1 : index;
    for (let step = 0; step < rows.length; step += 1) {
      const candidate = (start + step) % rows.length;
      if (rows[candidate]?.tag.name.toLowerCase().startsWith(text.toLowerCase())) {
        focusRowAt(candidate);
        return;
      }
    }
  };

  const onRowKeyDown = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    // A key pressed on a control inside the row (its buttons, its menu) is that control's.
    if (event.target !== event.currentTarget || hasCommandModifier(event)) return;
    const row = rows[index];
    if (!row) return;
    const { tag, depth, expanded } = row;
    const handled = () => event.preventDefault();
    if (event.shiftKey && event.key.toLowerCase() === 'm') {
      handled();
      onMove(tag);
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        handled();
        focusRowAt(index + 1);
        return;
      case 'ArrowUp':
        handled();
        focusRowAt(index - 1);
        return;
      case 'Home':
        handled();
        focusRowAt(0);
        return;
      case 'End':
        handled();
        focusRowAt(rows.length - 1);
        return;
      case 'ArrowRight':
        handled();
        // A closed branch opens; an open one steps to its first tag; a tag with none stays.
        if (tag.children.length === 0) return;
        if (!expanded) onToggle(tag);
        else focusRowAt(index + 1);
        return;
      case 'ArrowLeft': {
        handled();
        // An open branch closes (unless a search holds every branch open); otherwise up to the tag above.
        if (expanded && !everyBranch) {
          onToggle(tag);
          return;
        }
        for (let above = index - 1; above >= 0; above -= 1) {
          if ((rows[above]?.depth ?? depth) < depth) {
            focusRowAt(above);
            return;
          }
        }
        return;
      }
      case 'Enter':
        handled();
        onOpen(tag);
        return;
      default:
        // A letter, a digit or a mark; a space only inside a name being typed.
        if (event.key.length === 1 && (event.key !== ' ' || (typed.current.text !== '' && event.timeStamp - typed.current.at <= TYPE_AHEAD_MS))) {
          handled();
          typeAhead(index, event.key, event.timeStamp);
        }
    }
  };

  const endDrag = () => {
    setDragged(null);
    setOverId(null);
  };
  const dropTarget = (id: number, target: TagTreeNode | null) => ({
    onDragOver: (event: React.DragEvent) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setOverId(id);
    },
    onDragLeave: () => setOverId(null),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (dragged) onDropOn(dragged, target);
      endDrag();
    },
  });

  return (
    <Card asChild className={CARD_FLUSH}>
      <section aria-label="Tags">
        <Grid
          columns={COLUMNS[figures.kind]}
          {...ROW_GRID}
          py="10px"
          {...dropTarget(TOP_LEVEL, null)}
          className={cx('border-b border-[var(--hairline)]', overId === TOP_LEVEL ? DROP_TARGET : 'bg-[var(--surface-subtle)]')}
        >
          {dragged ? (
            <Text as="div" weight="medium" className={cx(SMALL_TEXT, 'text-[var(--gold-label)]')}>
              Drop here to move “{dragged.name}” to the top level
            </Text>
          ) : (
            <HeaderLabel>Tag</HeaderLabel>
          )}
          {figures.kind === 'period' ? (
            <>
              <HeaderLabel align="right" className="hidden md:block">
                {figures.label}
              </HeaderLabel>
              <HeaderLabel align="right">Amount</HeaderLabel>
            </>
          ) : (
            <HeaderLabel align="right">
              {/* The phone's column is too narrow for the word. */}
              <Box as="span" display={{ initial: 'none', sm: 'inline' }}>
                Transactions
              </Box>
              <Box as="span" display={{ sm: 'none' }}>
                Count
              </Box>
            </HeaderLabel>
          )}
          <Flex align="center" justify="end">
            {allBranches && (
              <IconButton
                size="1"
                variant="ghost"
                color="gray"
                aria-label={allBranches === 'collapse' ? 'Collapse all' : 'Expand all'}
                title={allBranches === 'collapse' ? 'Collapse all' : 'Expand all'}
                disabled={everyBranch}
                onClick={onAllBranches}
                className="-my-[6px]! mx-0! size-[20px]"
              >
                {allBranches === 'collapse' ? <ChevronsDownUp size={15} aria-hidden="true" /> : <ChevronsUpDown size={15} aria-hidden="true" />}
              </IconButton>
            )}
          </Flex>
        </Grid>
        <Box asChild m="0" p="0" className="list-none">
          <ul ref={treeRef} role="tree" aria-label="Tags">
            {rows.map(({ tag, depth, expanded }, index) => {
              const hasChildren = tag.children.length > 0;
              // A filter may leave out the tags under it: the tag list's own count says whether it has any.
              const hasTagsBelow = (tag.child_count ?? tag.children.length) > 0;
              const figure = figures.kind === 'period' ? figures.byUuid?.get(tag.uuid) : undefined;
              const active = tag.is_active ?? true;
              const among = siblings.get(tag.parent_id) ?? [];
              const tabStop = tag.id === tabStopId;
              const nameId = `${baseId}-name-${tag.id}`;
              const figuresId = `${baseId}-figures-${tag.id}`;
              return (
                <Grid
                  asChild
                  key={tag.id}
                  columns={COLUMNS[figures.kind]}
                  {...ROW_GRID}
                  py="10px"
                  minHeight="49px"
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', tag.name);
                    setDragged(tag);
                  }}
                  onDragEnd={endDrag}
                  {...dropTarget(tag.id, tag)}
                  onClick={rowClick(() => onOpen(tag))}
                  onKeyDown={(event) => onRowKeyDown(event, index)}
                  onFocus={() => setActiveId(tag.id)}
                  className={cx(
                    'cursor-pointer border-b border-[var(--hairline-soft)] last:border-b-0',
                    ROW_FOCUS,
                    overId === tag.id ? DROP_TARGET : 'row-hover',
                    dragged?.id === tag.id && 'opacity-40',
                  )}
                >
                  <li
                    role="treeitem"
                    tabIndex={tabStop ? 0 : -1}
                    data-tag-id={tag.id}
                    // The keyboard's row is the selected one: the selection follows the focus.
                    aria-selected={tabStop}
                    aria-level={depth + 1}
                    aria-posinset={among.indexOf(tag.id) + 1}
                    aria-setsize={among.length}
                    aria-labelledby={nameId}
                    aria-describedby={figuresId}
                    aria-keyshortcuts="Shift+M"
                    {...(hasChildren ? { 'aria-expanded': expanded } : {})}
                  >
                    {/* The handle, the caret and the icon sit on the name's first line (20px), also when the cell wraps to more. */}
                    <Flex align="start" gap="2" minWidth="0" pl={{ initial: `${depth * 14}px`, sm: `${depth * 22}px` }}>
                      {/* As wide as the design's handle, so the caret, the icon and the name sit where it has them. */}
                      <Flex display={{ initial: 'none', sm: 'flex' }} align="center" justify="center" width="20px" height="20px" flexShrink="0" className="cursor-grab text-[var(--gray-8)]">
                        <GripVertical size={14} aria-hidden="true" />
                      </Flex>
                      <Flex align="center" justify="center" width="14px" height="20px" flexShrink="0">
                        {hasChildren && (
                          <IconButton
                            size="1"
                            variant="ghost"
                            color="gray"
                            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${tag.name}`}
                            aria-expanded={expanded}
                            disabled={everyBranch}
                            // Right and Left do this for the keyboard.
                            tabIndex={-1}
                            onClick={() => onToggle(tag)}
                          >
                            <Caret open={expanded} />
                          </IconButton>
                        )}
                      </Flex>
                      <Flex align="center" height="20px" flexShrink="0">
                        <TagGlyph tag={tag} size={15} />
                      </Flex>
                      <Flex direction="column" minWidth="0">
                        <Flex align="center" gapX="2" gapY="1" wrap="wrap" minWidth="0">
                          {/* The design's name is ink in both appearances (a themed link would be gold on navy). */}
                          <Text asChild size="2" weight={depth === 0 ? 'medium' : 'regular'} {...(active ? {} : { color: 'gray' as const })} className="min-w-0 break-words underline-offset-[3px] hover:underline">
                            {/* Enter on the row follows it for the keyboard. */}
                            <RouterLink id={nameId} to={`/tags/${tag.uuid}`} draggable={false} tabIndex={-1}>
                              {tag.name}
                            </RouterLink>
                          </Text>
                          {tag.is_report_root && (
                            <Badge color="gold" size="1" className="font-bold whitespace-nowrap">
                              Report namespace
                            </Badge>
                          )}
                          {!active && (
                            <Badge color="gray" size="1">
                              Inactive
                            </Badge>
                          )}
                        </Flex>
                        {figure && (
                          <Text as="div" color="gray" className={cx(SMALL_TEXT, 'md:hidden')}>
                            {figure.count} {figure.count === 1 ? 'transaction' : 'transactions'}
                          </Text>
                        )}
                      </Flex>
                    </Flex>
                    {figures.kind === 'period' ? (
                      <>
                        <Text as="div" size="2" color="gray" align="right" className="hidden md:block tabular-nums">
                          {figure?.count}
                        </Text>
                        <Text as="div" id={figuresId} size="2" align="right" {...(figure && figure.count > 0 ? { weight: 'medium' as const } : { color: 'gray' as const })}>
                          {figure && (figure.count > 0 ? <Money amount={figure.amount} /> : '—')}
                        </Text>
                      </>
                    ) : (
                      <Text as="div" id={figuresId} size="2" color="gray" align="right" className="tabular-nums">
                        {tag.transaction_count ?? 0}
                      </Text>
                    )}
                    <Flex align="center" justify="end">
                      <IconButton size="1" variant="ghost" color="gray" aria-label={`Move ${tag.name}`} title="Move to… (Shift+M)" tabIndex={tabStop ? 0 : -1} onClick={() => onMove(tag)} className={cx(ROW_ACTION, 'hidden md:inline-flex')}>
                        <CornerDownRight size={15} aria-hidden="true" />
                      </IconButton>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton size="1" variant="ghost" color="gray" aria-label={`More for ${tag.name}`} tabIndex={tabStop ? 0 : -1} className={ROW_ACTION}>
                            <MoreHorizontal size={16} aria-hidden="true" />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          <DropdownMenu.Item onSelect={() => onOpen(tag)}>Open tag</DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => onEdit(tag)}>Edit tag</DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => onAddChild(tag)} disabled={tag.level >= TAG_DEEPEST_LEVEL}>
                            Add sub-tag
                          </DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => onMove(tag)}>Move to…</DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => onToggleActive(tag)}>{active ? 'Deactivate' : 'Activate'}</DropdownMenu.Item>
                          <DropdownMenu.Separator />
                          <DropdownMenu.Item color="red" disabled={hasTagsBelow} onSelect={() => onDelete(tag)}>
                            Delete…
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    </Flex>
                  </li>
                </Grid>
              );
            })}
          </ul>
        </Box>
      </section>
    </Card>
  );
};

export default TagTree;
