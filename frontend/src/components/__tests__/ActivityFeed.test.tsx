import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Badge, Theme } from '@radix-ui/themes';
import ActivityFeed, { FeedEntry } from '../ActivityFeed';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);
const circle = (item: HTMLElement) => item.querySelector('[aria-hidden="true"]') as HTMLElement;

describe('ActivityFeed', () => {
  it('is a named, ordered list of entries, oldest first as given', () => {
    show(
      <ActivityFeed label="Activity">
        <FeedEntry who="Nuggets agent" kind="agent" when="Mar 2, 9:41 PM">
          Filed under Household.
        </FeedEntry>
        <FeedEntry who="Robin Vale" when="Mar 3, 8:02 AM">
          Should be Gifts.
        </FeedEntry>
      </ActivityFeed>,
    );
    const list = screen.getByRole('list', { name: 'Activity' });
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Nuggets agent · Mar 2, 9:41 PMFiled under Household.');
    expect(items[1]).toHaveTextContent('Robin Vale · Mar 3, 8:02 AMShould be Gifts.');
  });
});

describe('FeedEntry', () => {
  const entry = (props: Partial<React.ComponentProps<typeof FeedEntry>> = {}) => {
    show(
      <ActivityFeed label="Activity">
        <FeedEntry who="Robin Vale" {...props}>
          Text
        </FeedEntry>
      </ActivityFeed>,
    );
    return screen.getByRole('listitem');
  };

  it('draws a member as their initials on ink', () => {
    const item = entry();
    expect(circle(item)).toHaveTextContent('RV');
    expect(circle(item)).toHaveClass('bg-[var(--gray-12)]');
  });

  it('draws the agent as "AI" on the gold tint, and the system in gray', () => {
    const agent = entry({ who: 'Nuggets agent', kind: 'agent' });
    expect(circle(agent)).toHaveTextContent('AI');
    expect(circle(agent)).toHaveClass('bg-[var(--amber-3)]');
  });

  it('draws the system in gray', () => {
    expect(circle(entry({ who: 'System', kind: 'system' }))).toHaveClass('bg-[var(--gray-3)]');
  });

  it('uses the first letters of the first two words, or the letters it is given', () => {
    expect(circle(entry({ who: 'ana maria de souza' }))).toHaveTextContent('AM');
  });

  it('takes other letters', () => {
    expect(circle(entry({ letters: 'Q' }))).toHaveTextContent('Q');
  });

  it('shows a picture in place of the circle', () => {
    const item = entry({ avatar: <img alt="" src="data:," data-testid="picture" /> });
    expect(within(item).getByTestId('picture')).toBeInTheDocument();
    expect(item).not.toHaveTextContent('RV');
  });

  it('has no time, meta or actions unless given', () => {
    const item = entry();
    expect(item).toHaveTextContent(/^RVRobin ValeText$/);
  });

  it('shows a badge after the time and actions at the end of the line', () => {
    const item = entry({ when: 'Mar 3', meta: <Badge>question</Badge>, actions: <button type="button">Resolve</button> });
    expect(within(item).getByText('question')).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Resolve' })).toBeInTheDocument();
  });

  it('sets a reply in from the entry it answers', () => {
    const reply = entry({ reply: true });
    expect(reply.style.getPropertyValue('--pl')).toBe('calc(42px * var(--scaling))');
  });
});
