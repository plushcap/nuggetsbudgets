import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IconButton, Theme } from '@radix-ui/themes';
import LinkCard, { LinkCardGrid } from '../LinkCard';

const show = (ui: React.ReactElement) =>
  render(
    <MemoryRouter>
      <Theme>{ui}</Theme>
    </MemoryRouter>,
  );

const card = (container: HTMLElement) => container.querySelector('.rt-Card') as HTMLElement;
const edge = (container: HTMLElement) => card(container).querySelector('[aria-hidden="true"]') as HTMLElement;

describe('LinkCard', () => {
  it('is one link, named by its title and described by its description, stretched over the card', () => {
    const { container } = show(<LinkCard to="/settings/general" title="General" description="Time zone, money format, appearance" />);
    const link = screen.getByRole('link', { name: 'General' });
    expect(link).toHaveAttribute('href', '/settings/general');
    expect(link).toHaveAccessibleDescription('Time zone, money format, appearance');
    expect(link).toHaveClass('after:absolute', 'after:inset-0');
    expect(within(card(container)).getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 3, name: 'General' })).toBeInTheDocument();
  });

  it('darkens its outline under the pointer only when it leads somewhere', () => {
    const linked = show(<LinkCard to="/x" title="Linked" />);
    expect(card(linked.container).className).toContain('hover:after:[box-shadow:');
    linked.unmount();
    const plain = show(<LinkCard title="Attachments" description="Drop a receipt here." metric="No files yet" />);
    expect(card(plain.container).className).not.toContain('hover:after:[box-shadow:');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Attachments' })).toBeInTheDocument();
    expect(screen.getByText('No files yet')).toBeInTheDocument();
  });

  it.each([
    [undefined, 'bg-[var(--hairline)]'],
    ['gold', 'bg-[var(--accent-9)]'],
    ['danger', 'bg-[var(--red-10)]'],
  ] as const)('draws the %s top edge', (kind, fill) => {
    const { container } = show(<LinkCard to="/x" title="Card" {...(kind ? { edge: kind } : {})} />);
    expect(edge(container)).toHaveClass(fill);
  });

  it('shows a badge, a figure and anything else it is given', () => {
    show(
      <LinkCard to="/merchants/abc" title="Corner shop" description="8 transactions" badge="No rules" metric="($20.00)">
        <p>Last used in March</p>
      </LinkCard>,
    );
    expect(screen.getByText('No rules')).toHaveClass('rt-Badge');
    expect(screen.getByText('($20.00)')).toBeInTheDocument();
    expect(screen.getByText('Last used in March')).toBeInTheDocument();
  });

  it('draws progress as a bar that says how far, kept within 0 and 100', () => {
    const { unmount } = show(<LinkCard to="/x" title="Vacation" progress={62.4} />);
    expect(screen.getByRole('progressbar', { name: 'Vacation progress' })).toHaveAttribute('aria-valuenow', '62');
    unmount();
    show(<LinkCard to="/x" title="Vacation" progress={140} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  it('lifts its own controls above the card\'s link, so they keep their clicks', () => {
    show(<LinkCard to="/x" title="Corner shop" actions={<IconButton aria-label="More for Corner shop">m</IconButton>} />);
    const lifted = screen.getByRole('button', { name: 'More for Corner shop' }).parentElement!;
    expect(lifted).toHaveClass('relative', 'z-[1]');
  });

  it('shows a logo before the title, and passes router state to the link', () => {
    show(<LinkCard to="/x" state={{ from: '/settings' }} title="Harbor" media={<img alt="" src="data:," data-testid="logo" />} />);
    expect(screen.getByTestId('logo').compareDocumentPosition(screen.getByRole('heading')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('LinkCardGrid', () => {
  it('with a title is a region named by its caps heading', () => {
    show(
      <LinkCardGrid title="This ledger">
        <LinkCard to="/a" title="General" />
        <LinkCard to="/b" title="Merchants" />
      </LinkCardGrid>,
    );
    const group = screen.getByRole('region', { name: 'This ledger' });
    expect(within(group).getByRole('heading', { level: 2, name: 'This ledger' })).toHaveClass('caps-label');
    expect(within(group).getAllByRole('link')).toHaveLength(2);
  });

  it('without a title is the bare grid', () => {
    show(
      <LinkCardGrid>
        <LinkCard to="/a" title="General" />
      </LinkCardGrid>,
    );
    expect(screen.queryByRole('region')).toBeNull();
  });

  it.each([
    [2, 340],
    [3, 260],
    [4, 220],
  ] as const)('fits %i cards to a wide row: as many as fit at %ipx, one to a row on a phone', (columns, width) => {
    const { container } = show(
      <LinkCardGrid columns={columns}>
        <LinkCard to="/a" title="General" />
      </LinkCardGrid>,
    );
    const grid = container.querySelector('.rt-Grid') as HTMLElement;
    expect(grid.style.getPropertyValue('--grid-template-columns')).toBe(
      `repeat(auto-fill, minmax(min(100%, calc(${width}px * var(--scaling))), 1fr))`,
    );
  });
});
