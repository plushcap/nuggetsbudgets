import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import TagSelector from '../../TagSelector';
import { TransactionTagsField } from '../../transactions/TransactionTagsField';
import { tagRuleOrigin } from '../tagOrigin';
import type { Tag } from '../../../services/api';

/** Who put a tag on: a person, or a tag rule (two-way: it follows the rule; one-way: it stays). */

const tag = (id: number, name: string, origin: Partial<Pick<Tag, never>> & Record<string, unknown> = {}) =>
  ({ id, uuid: `0190a000-0022-7000-8000-00000000000${id}`, name, color: null, icon: null, parent_id: null, level: 0, ...origin }) as Tag;
const byHand = tag(1, 'Shared', { tagging_type: 'manual', tag_rule_uuid: null, tag_rule_name: null });
const twoWay = tag(2, 'Groceries', { tagging_type: 'auto', tag_rule_uuid: 'r-1', tag_rule_name: 'Costco runs' });
const oneWay = tag(3, 'Car', { tagging_type: 'manual', tag_rule_uuid: 'r-2', tag_rule_name: 'Fuel' });

describe('tagRuleOrigin', () => {
  it('names the rule that put a tag on, and what its tag does', () => {
    expect(tagRuleOrigin(byHand)).toBeNull();
    expect(tagRuleOrigin({ name: 'Plain' })).toBeNull();
    expect(tagRuleOrigin(twoWay)).toBe('Added by the rule “Costco runs”: it comes off when the rule stops matching.');
    expect(tagRuleOrigin(oneWay)).toBe('Added by the rule “Fuel”: it stays until someone takes it off.');
    expect(tagRuleOrigin({ name: 'X', tagging_type: 'auto', tag_rule_name: null })).toBe('Added by a tag rule: it comes off when the rule stops matching.');
  });
});

describe('a tag a rule put on', () => {
  it('is marked on its chip, and its remove button says so', async () => {
    const onChange = vi.fn();
    render(
      <Theme>
        <TagSelector selectedTags={[byHand, twoWay]} tags={[byHand, twoWay]} onChange={onChange} chipOrigin={tagRuleOrigin} />
      </Theme>,
    );
    expect(screen.getByRole('button', { name: 'Remove Shared' })).toBeInTheDocument();
    const remove = screen.getByRole('button', { name: 'Remove Groceries (Added by the rule “Costco runs”: it comes off when the rule stops matching.)' });
    expect(screen.getByLabelText('Added by the rule “Costco runs”: it comes off when the rule stops matching.', { selector: '[data-tag-origin]' })).toBeInTheDocument();
    await userEvent.click(remove);
    expect(onChange).toHaveBeenCalledWith([byHand]);
  });

  it('is marked on the transaction, which says a tag taken off stays off', () => {
    const { rerender } = render(
      <Theme>
        <TransactionTagsField editing selectedTags={[twoWay]} tags={[twoWay]} onChange={vi.fn()} />
      </Theme>,
    );
    expect(screen.getByText('A tag you take off stays off: no tag rule puts it back until you add it again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Remove Groceries \(Added by the rule “Costco runs”/ })).toBeInTheDocument();
    rerender(
      <Theme>
        <TransactionTagsField editing={false} selectedTags={[oneWay, byHand]} tags={[]} onChange={vi.fn()} />
      </Theme>,
    );
    const car = screen.getByText('Car');
    expect(within(car).getByLabelText('Added by the rule “Fuel”: it stays until someone takes it off.')).toBeInTheDocument();
    expect(within(screen.getByText('Shared')).queryByRole('img')).toBeNull();
  });
});
