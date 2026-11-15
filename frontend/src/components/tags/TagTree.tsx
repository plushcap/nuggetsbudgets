import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Card, DropdownMenu, Flex, Grid, IconButton, Text } from '@radix-ui/themes';
import { ChevronsDownUp, ChevronsUpDown, CornerDownRight, GripVertical, MoreHorizontal } from 'lucide-react';
import { TAG_DEEPEST_LEVEL } from '@nuggets/shared';
import { Money } from '../LedgerMoneyFormat';
import { rowClick } from '../StretchedLink';
import { TagGlyph } from '../tagOptionContent';
import { CARD_FLUSH, SMALL_TEXT, cx } from '../templateStyles';
import type { TagTreeNode, TagTreeRow } from '../../utils/tagTree';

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

interface TagTreeProps {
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
 */
const TagTree: React.FC<TagTreeProps> = ({ rows, figures, everyBranch, allBranches, onAllBranches, onToggle, onOpen, onEdit, onAddChild, onMove, onToggleActive, onDelete, onDropOn }) => {
  const [dragged, setDragged] = useState<TagTreeNode | null>(null);
  const [overId, setOverId] = useState<number | null>(null);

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
          <ul>
            {rows.map(({ tag, depth, expanded }) => {
              const hasChildren = tag.children.length > 0;
              // A filter may leave out the tags under it: the tag list's own count says whether it has any.
              const hasTagsBelow = (tag.child_count ?? tag.children.length) > 0;
              const figure = figures.kind === 'period' ? figures.byUuid?.get(tag.uuid) : undefined;
              const active = tag.is_active ?? true;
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
                  className={cx(
                    'cursor-pointer border-b border-[var(--hairline-soft)] last:border-b-0',
                    overId === tag.id ? DROP_TARGET : 'row-hover',
                    dragged?.id === tag.id && 'opacity-40',
                  )}
                >
                  <li>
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
                            <RouterLink to={`/tags/${tag.uuid}`} draggable={false}>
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
                        <Text as="div" size="2" align="right" {...(figure && figure.count > 0 ? { weight: 'medium' as const } : { color: 'gray' as const })}>
                          {figure && (figure.count > 0 ? <Money amount={figure.amount} /> : '—')}
                        </Text>
                      </>
                    ) : (
                      <Text as="div" size="2" color="gray" align="right" className="tabular-nums">
                        {tag.transaction_count ?? 0}
                      </Text>
                    )}
                    <Flex align="center" justify="end">
                      <IconButton size="1" variant="ghost" color="gray" aria-label={`Move ${tag.name}`} title="Move to…" onClick={() => onMove(tag)} className={cx(ROW_ACTION, 'hidden md:inline-flex')}>
                        <CornerDownRight size={15} aria-hidden="true" />
                      </IconButton>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton size="1" variant="ghost" color="gray" aria-label={`More for ${tag.name}`} className={ROW_ACTION}>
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
