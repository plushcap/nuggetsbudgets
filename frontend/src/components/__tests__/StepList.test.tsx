import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import StepList, { type Step } from '../StepList';

const STEPS: Step[] = [
  { title: 'Clear snapshots', status: 'done', note: '40 removed' },
  { title: 'Rebuild history', status: 'current', note: 'Month 3 of 12' },
  { title: 'Check results', status: 'todo' },
];

const show = (steps: readonly Step[] = STEPS) =>
  render(
    <Theme>
      <StepList label="Rebuild steps" steps={steps} />
    </Theme>,
  );

describe('StepList', () => {
  it('is a named, ordered list with one item per step, in order', () => {
    show();
    const list = screen.getByRole('list', { name: 'Rebuild steps' });
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.textContent)).toEqual([
      'Clear snapshots (Done)40 removed',
      '2Rebuild history (In progress)Month 3 of 12',
      '3Check results (To do)',
    ]);
  });

  it('marks the step in hand, and only that one', () => {
    show();
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.getAttribute('aria-current'))).toEqual([null, 'step', null]);
  });

  it('draws a finished step as a tick on gold, the one in hand filled, and one to come outlined', () => {
    show();
    const circles = screen.getAllByRole('listitem').map((item) => item.querySelector('[aria-hidden="true"]') as HTMLElement);
    expect(circles[0]).toHaveClass('bg-[var(--accent-9)]');
    expect(circles[0]!.querySelector('svg')).not.toBeNull();
    expect(circles[1]).toHaveClass('bg-[var(--gray-12)]');
    expect(circles[1]).toHaveTextContent('2');
    expect(circles[2]).toHaveClass('border');
    expect(circles[2]).toHaveTextContent('3');
  });

  it('colours the note of the step in hand amber and the others gray', () => {
    show();
    expect(screen.getByText('Month 3 of 12')).toHaveAttribute('data-accent-color', 'amber');
    expect(screen.getByText('40 removed')).toHaveAttribute('data-accent-color', 'gray');
  });

  it('ends a note with its link, and shows the link alone when it is the whole note', () => {
    const noteLink = { text: '3 transactions to review', to: '/tasks?assignee=all' };
    render(
      <MemoryRouter>
        <Theme>
          <StepList
            label="Close-out steps"
            steps={[
              { title: 'Review statement', status: 'current', note: '1 item overspent,', noteLink },
              { title: 'Look again', status: 'todo', noteLink },
            ]}
          />
        </Theme>
      </MemoryRouter>,
    );
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('1 item overspent, 3 transactions to review');
    expect(within(items[0]!).getByRole('link', { name: '3 transactions to review' })).toHaveAttribute('href', '/tasks?assignee=all');
    expect(items[1]!.textContent).toBe('2Look again (To do)3 transactions to review');
  });

  it('says each step\'s state in words for a screen reader', () => {
    show();
    expect(screen.getByText('(Done)', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('(In progress)', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('(To do)', { exact: false })).toBeInTheDocument();
  });

  it('sits in one card, its steps side by side when there is room and stacked when not', () => {
    const { container } = show();
    const card = container.querySelector('.rt-Card')!;
    expect(card).toHaveClass('[--card-padding:0px]');
    const list = screen.getByRole('list');
    expect(list.style.getPropertyValue('--grid-template-columns')).toBe('repeat(auto-fit, minmax(min(100%, calc(190px * var(--scaling))), 1fr))');
  });
});
