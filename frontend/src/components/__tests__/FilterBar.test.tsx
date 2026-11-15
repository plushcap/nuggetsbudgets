import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Theme } from '@radix-ui/themes';
import FilterBar, { FilterChip, FilterChoice, FilterField, FilterSearch } from '../FilterBar';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);

describe('FilterBar', () => {
  it('is one named group in a card, with its actions after the filters', () => {
    show(
      <FilterBar label="Filter merchants" actions={<Button>Clear filters</Button>}>
        <FilterSearch label="Search merchants" value="" onChange={() => {}} />
      </FilterBar>,
    );
    const bar = screen.getByRole('group', { name: 'Filter merchants' });
    expect(bar.closest('.rt-Card')).not.toBeNull();
    const controls = [...bar.querySelectorAll('input, button')];
    expect(controls.map((el) => el.getAttribute('aria-label') ?? el.textContent)).toEqual(['Search merchants', 'Clear filters']);
  });

  it('as a row has no card: a hairline under it, on the card\'s own fill or the subtle one', () => {
    const row = show(<FilterBar variant="row">x</FilterBar>);
    expect(row.container.querySelector('.rt-Card')).toBeNull();
    const plain = row.container.querySelector('[data-filter-row="row"]')!;
    expect(plain).toHaveClass('border-b');
    expect(plain).not.toHaveClass('bg-[var(--surface-subtle)]');
    expect(screen.getByRole('group', { name: 'Filters' })).toBeInTheDocument();
    row.unmount();
    const tinted = show(<FilterBar variant="tinted">x</FilterBar>);
    expect(tinted.container.querySelector('[data-filter-row="tinted"]')).toHaveClass('border-b', 'bg-[var(--surface-subtle)]');
  });

  it('is named "Filters" unless told', () => {
    show(<FilterBar>x</FilterBar>);
    expect(screen.getByRole('group', { name: 'Filters' })).toBeInTheDocument();
  });
});

describe('FilterSearch', () => {
  it('is a search box named by its label, which is also its placeholder', () => {
    show(<FilterSearch label="Search institutions" value="har" onChange={() => {}} id="q" />);
    const box = screen.getByRole('searchbox', { name: 'Search institutions' });
    expect(box).toHaveValue('har');
    expect(box).toHaveAttribute('placeholder', 'Search institutions');
    expect(box).toHaveAttribute('id', 'q');
  });

  it('reports each change as the new text', async () => {
    const onChange = vi.fn();
    show(<FilterSearch label="Search" value="" onChange={onChange} />);
    await userEvent.type(screen.getByRole('searchbox'), 'a');
    expect(onChange).toHaveBeenCalledWith('a');
  });
});

describe('FilterField', () => {
  it('labels the control inside it', () => {
    show(
      <FilterField label="Account" htmlFor="account">
        <input id="account" />
      </FilterField>,
    );
    expect(screen.getByLabelText('Account')).toHaveAttribute('id', 'account');
  });
});

describe('FilterChip', () => {
  it('is a pressed or unpressed pill that reports the other state when clicked', async () => {
    const onPressedChange = vi.fn();
    const { rerender } = show(
      <FilterChip pressed={false} onPressedChange={onPressedChange}>
        Unreviewed
      </FilterChip>,
    );
    const chip = screen.getByRole('button', { name: 'Unreviewed' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(chip).toHaveClass('rt-variant-soft');
    await userEvent.click(chip);
    expect(onPressedChange).toHaveBeenCalledWith(true);

    rerender(
      <Theme>
        <FilterChip pressed onPressedChange={onPressedChange}>
          Unreviewed
        </FilterChip>
      </Theme>,
    );
    const on = screen.getByRole('button', { name: 'Unreviewed' });
    expect(on).toHaveAttribute('aria-pressed', 'true');
    expect(on).toHaveClass('rt-variant-solid');
    await userEvent.click(on);
    expect(onPressedChange).toHaveBeenLastCalledWith(false);
  });
});

describe('FilterChoice', () => {
  const options = [
    { value: 'all', label: 'All' },
    { value: 'nologo', label: 'No logo' },
    { value: 'unused', label: 'Unused' },
  ] as const;

  it('is a named group of pills with exactly the chosen one pressed', () => {
    show(<FilterChoice label="Show" value="nologo" onValueChange={() => {}} options={options} />);
    const group = screen.getByRole('group', { name: 'Show' });
    const pressed = within(group)
      .getAllByRole('button')
      .map((button) => [button.textContent, button.getAttribute('aria-pressed')]);
    expect(pressed).toEqual([
      ['All', 'false'],
      ['No logo', 'true'],
      ['Unused', 'false'],
    ]);
  });

  it('reports the value of the pill that is clicked', async () => {
    const onValueChange = vi.fn();
    show(<FilterChoice label="Show" value="all" onValueChange={onValueChange} options={options} />);
    await userEvent.click(screen.getByRole('button', { name: 'Unused' }));
    expect(onValueChange).toHaveBeenCalledWith('unused');
  });

  it('draws pills unless asked for squares (a table\'s views)', () => {
    const pills = show(<FilterChoice label="Show" value="all" onValueChange={() => {}} options={options} />);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('data-radius', 'full');
    pills.unmount();
    show(<FilterChoice label="View" value="all" onValueChange={() => {}} options={options} shape="square" />);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('data-radius', 'small');
    expect(screen.getByRole('button', { name: 'All' })).toHaveClass('rt-variant-solid');
  });
});
