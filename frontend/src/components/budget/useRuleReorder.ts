import type React from 'react';
import { useState } from 'react';
import { toast } from 'react-hot-toast';
import type { BudgetItem, BudgetItemMatchingRule } from '../../services/api';
import { useReorderBudgetItemMatchingRulesMutation } from '../../hooks/queries/budgetRuleOrder';
import { errorCode, errorMessage } from '../../utils/errors';
import { cx } from '../templateStyles';

/** A row a rule is dragged over: the tag tree's drop mark. */
const DROP_TARGET = 'bg-[var(--accent-3)] shadow-[inset_0_0_0_2px_var(--accent-8)]';

export interface RuleReorder {
  /** The rules can be put in another order here: a budget item's page with two rules or more. */
  available: boolean;
  /** Not while a filter hides some of them, or a move is being saved. */
  enabled: boolean;
  /** Whether the rule can go one place up (-1) or down (1). */
  canMove: (rule: BudgetItemMatchingRule, delta: -1 | 1) => boolean;
  move: (rule: BudgetItemMatchingRule, delta: -1 | 1) => void;
  /** A row's drag and drop: dragging a rule onto another puts it in that one's place. */
  rowProps: (rule: BudgetItemMatchingRule) => Partial<React.ComponentPropsWithoutRef<'tr'>>;
}

/**
 * Reordering a budget item's rules on its Rules page, by dragging a row (HTML drag and drop,
 * as the tag tree does) or with Move up / Move down in a row's menu (the keyboard's and the
 * phone's way). `ordered` is every rule of the item in the order an import tries them; a move
 * sends that whole order, which becomes their priorities, and the list shows it before the
 * server answers (put back if it refuses).
 */
export function useRuleReorder(scopeItem: BudgetItem | undefined, ordered: readonly BudgetItemMatchingRule[], filtering: boolean): RuleReorder {
  const reorder = useReorderBudgetItemMatchingRulesMutation();
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const available = !!scopeItem && ordered.length > 1;
  const enabled = available && !filtering && !reorder.isPending;
  const indexOf = (uuid: string) => ordered.findIndex((rule) => rule.uuid === uuid);

  const moveTo = (uuid: string, to: number) => {
    const from = indexOf(uuid);
    if (!scopeItem || from < 0 || to < 0 || to >= ordered.length || from === to) return;
    const uuids = ordered.map((rule) => rule.uuid);
    uuids.splice(from, 1);
    uuids.splice(to, 0, uuid);
    reorder.mutate(
      { budgetItemUuid: scopeItem.uuid, budgetItemId: scopeItem.id, ruleUuids: uuids },
      {
        onSuccess: () => toast.success(to === 0 ? 'Rule moved to the top: it is tried first' : `Rule moved to place ${to + 1}`),
        onError: (error) =>
          toast.error(
            errorCode(error) === 'RULE_ORDER_STALE'
              ? 'The rules changed since this page loaded. They have been reloaded: try the move again.'
              : errorMessage(error, 'Failed to reorder the rules'),
          ),
      },
    );
  };

  const endDrag = () => {
    setDragged(null);
    setOver(null);
  };

  return {
    available,
    enabled,
    canMove: (rule, delta) => {
      const to = indexOf(rule.uuid) + delta;
      return enabled && to >= 0 && to < ordered.length;
    },
    move: (rule, delta) => moveTo(rule.uuid, indexOf(rule.uuid) + delta),
    rowProps: (rule) =>
      enabled
        ? {
            draggable: true,
            onDragStart: (event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', rule.matching_text ?? rule.uuid);
              setDragged(rule.uuid);
            },
            onDragEnd: endDrag,
            onDragOver: (event) => {
              if (!dragged) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setOver(rule.uuid);
            },
            onDragLeave: () => setOver((current) => (current === rule.uuid ? null : current)),
            onDrop: (event) => {
              event.preventDefault();
              if (dragged && dragged !== rule.uuid) moveTo(dragged, indexOf(rule.uuid));
              endDrag();
            },
            className: cx('cursor-grab', over === rule.uuid && dragged !== rule.uuid && DROP_TARGET, dragged === rule.uuid && 'opacity-40'),
          }
        : {},
  };
}
