import { describe, it, expect } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import SectionCard from '../SectionCard';
import AttentionList from '../AttentionList';
import EmptyState from '../EmptyState';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import MonogramTile, { monogram } from '../MonogramTile';

const at = (ui: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={ui} />
        <Route path="/budgets" element={<p>The budget page</p>} />
        <Route path="/tasks" element={<p>The tasks page</p>} />
        <Route path="/bills" element={<p>The bills page</p>} />
      </Routes>
    </MemoryRouter>,
  );

describe('SectionCard', () => {
  it('is a card that is a region named by its label, a heading in small capitals', () => {
    at(
      <SectionCard label="Needs attention">
        <p>Rows</p>
      </SectionCard>,
    );
    const card = screen.getByRole('region', { name: 'Needs attention' });
    expect(card).toHaveClass('rt-Card');
    expect(card).toHaveAttribute('data-surface', 'card');
    const heading = within(card).getByRole('heading', { level: 2, name: 'Needs attention' });
    expect(heading).toHaveClass('caps-label');
    expect(within(card).getByText('Rows')).toBeInTheDocument();
  });

  it('leaves the body unpadded, so rows run to the card\'s edges, unless padded', () => {
    const { unmount } = at(
      <SectionCard label="List">
        <p>Rows</p>
      </SectionCard>,
    );
    // The body is the card's own child: no wrapper, no padding to fight.
    expect(screen.getByText('Rows').parentElement).toBe(screen.getByRole('region'));
    expect(screen.getByRole('region')).toHaveClass('[--card-padding:0px]');
    unmount();
    at(
      <SectionCard label="Chart" padded>
        <p>The chart</p>
      </SectionCard>,
    );
    expect(screen.getByText('The chart').parentElement).not.toBe(screen.getByRole('region'));
    expect(screen.getByText('The chart').parentElement!.className).toMatch(/rt-r-px/);
  });

  it('puts a real link on the header\'s right, "View" unless it is given words', async () => {
    const { unmount } = at(<SectionCard label="Goals" viewTo="/budgets" />);
    // Named by its words: the arrow after them is decoration.
    expect(screen.getByRole('link', { name: 'View' })).toHaveAttribute('href', '/budgets');
    unmount();
    at(<SectionCard label="This month" viewTo="/budgets" viewLabel="Open budget" />);
    const link = screen.getByRole('link', { name: 'Open budget' });
    expect(within(link).getByText('→')).toHaveAttribute('aria-hidden', 'true');
    await userEvent.click(link);
    expect(screen.getByText('The budget page')).toBeInTheDocument();
  });

  it('takes a title in place of a label, with a count after it and an aside on the right', () => {
    at(<SectionCard title="Cash and bank" count="3 accounts" headerTone="subtle" aside={<span>Total</span>} description="What is in the bank." />);
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent('Cash and bank · 3 accounts');
    expect(heading).not.toHaveClass('caps-label');
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.getByText('What is in the bank.')).toHaveClass('note-text');
    const header = document.querySelector('[data-section-header]')!;
    expect(header).toHaveClass('bg-[var(--surface-subtle)]', 'border-b', 'border-[var(--hairline)]');
  });

  it('draws a soft hairline under a plain header, and none when flush', () => {
    const { unmount } = at(<SectionCard label="Plain" />);
    expect(document.querySelector('[data-section-header]')).toHaveClass('border-b', 'border-[var(--hairline-soft)]');
    unmount();
    at(<SectionCard label="Flush" flush />);
    expect(document.querySelector('[data-section-header]')).not.toHaveClass('border-b');
  });

  it('uses the heading level it is given', () => {
    at(<SectionCard label="Deeper" level={3} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Deeper' })).toBeInTheDocument();
  });

  it('draws a rule along its top edge in the accent\'s colour', () => {
    at(<SectionCard label="Overspent" accent="red" />);
    const rule = document.querySelector('[data-accent="red"]')!;
    expect(rule).toHaveClass('bg-[var(--red-11)]');
    expect(rule.parentElement).toBe(screen.getByRole('region'));
  });

  it('is a navy surface with the gold rule under it when asked', () => {
    at(
      <SectionCard surface="navy" label="Actual remaining" padded>
        <p>Figure</p>
      </SectionCard>,
    );
    const card = screen.getByRole('region', { name: 'Actual remaining' });
    expect(card.tagName).toBe('SECTION');
    expect(card).toHaveAttribute('data-surface', 'navy');
    expect(card).toHaveClass('navy-surface', 'dark', 'border-b-[3px]', 'border-[var(--accent-9)]');
    expect(card).not.toHaveClass('rt-Card');
  });

  it('puts the footer under the body, past a hairline', () => {
    at(
      <SectionCard label="Table" footer={<span>Page 1 of 3</span>}>
        <p>Rows</p>
      </SectionCard>,
    );
    const footer = screen.getByText('Page 1 of 3').parentElement!;
    expect(footer).toHaveClass('border-t', 'border-[var(--hairline-soft)]');
    expect(screen.getByText('Rows').compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is a plain card with no header or name when it has neither label nor title', () => {
    at(
      <SectionCard>
        <p>Just a body</p>
      </SectionCard>,
    );
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(document.querySelector('[data-section-header]')).toBeNull();
    expect(screen.getByText('Just a body')).toBeInTheDocument();
  });
});

describe('AttentionList', () => {
  const items = [
    { to: '/tasks', tone: 'amber' as const, label: 'Tasks assigned to you', detail: '5 unreviewed', value: '2' },
    { to: '/bills', tone: 'red' as const, label: 'Water bill', detail: 'Was due on the 9th', value: '$64.20', valueTone: 'red' as const },
    { to: '/budgets', label: 'Plain link' },
  ];

  it('makes each row one real link over the whole row, with its label, detail and figure', async () => {
    at(<AttentionList items={items} label="Needs attention" />);
    const list = screen.getByRole('list', { name: 'Needs attention' });
    const links = within(list).getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links[0]).toHaveAttribute('href', '/tasks');
    expect(links[0]).toHaveClass('link-row');
    expect(links[0]).toHaveTextContent('Tasks assigned to you5 unreviewed2');
    // The row is the link itself: the list item holds nothing else.
    expect(links[1]!.parentElement!.tagName).toBe('LI');
    expect(links[1]!.parentElement!.children).toHaveLength(1);
    await userEvent.click(links[1]!);
    expect(screen.getByText('The bills page')).toBeInTheDocument();
  });

  it('draws the dot in the row\'s tone, the figure in its own, and a chevron on every row', () => {
    at(<AttentionList items={items} />);
    const [tasks, bill, plain] = screen.getAllByRole('link');
    expect(tasks!.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'amber');
    expect(bill!.querySelector('[data-tone]')).toHaveClass('bg-[var(--red-9)]');
    expect(within(bill!).getByText('$64.20')).toHaveClass('text-[var(--red-11)]', 'tabular-nums');
    expect(within(tasks!).getByText('2')).toHaveClass('text-[var(--gray-12)]');
    // A row with no tone has no dot; all three have the chevron.
    expect(plain!.querySelector('[data-tone]')).toBeNull();
    for (const row of [tasks!, bill!, plain!]) expect(row.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('rules off every row but the last, and the last too when a footer follows', () => {
    const { unmount } = at(<AttentionList items={items} />);
    let rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveClass('border-b');
    expect(rows[2]).not.toHaveClass('border-b');
    unmount();
    at(<AttentionList items={items} footer={<span>All connections healthy</span>} />);
    rows = screen.getAllByRole('listitem');
    expect(rows[2]).toHaveClass('border-b');
    expect(screen.getByText('All connections healthy')).toBeInTheDocument();
  });

  it('says so when nothing needs attention, in the words it is given', () => {
    const { unmount } = at(<AttentionList items={[]} />);
    expect(screen.getByText('Nothing needs attention.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    unmount();
    at(<AttentionList items={[]} emptyText="All caught up." />);
    expect(screen.getByText('All caught up.')).toBeInTheDocument();
  });

  it('keeps two rows that lead to the same place apart', () => {
    at(
      <AttentionList
        items={[
          { to: '/bills', label: 'Water bill' },
          { to: '/bills', label: 'Power bill' },
        ]}
      />,
    );
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Water bill', 'Power bill']);
  });
});

describe('EmptyState', () => {
  it('is a card with a heading, a line and one way forward', () => {
    at(<EmptyState title="No goals in this view" description="Paused goals are under their own tab." action={<Button>Add goal</Button>} icon={<svg data-testid="icon" />} />);
    const heading = screen.getByRole('heading', { level: 2, name: 'No goals in this view' });
    expect(heading.closest('.rt-Card')).not.toBeNull();
    expect(screen.getByText('Paused goals are under their own tab.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add goal' })).toBeInTheDocument();
    expect(screen.getByTestId('icon').parentElement).toHaveAttribute('aria-hidden', 'true');
  });

  it('is bare inside a card that is already there, and plain text where a heading would be wrong', () => {
    at(<EmptyState bare compact level="none" title="No rows" className="mine" />);
    expect(document.querySelector('.rt-Card')).toBeNull();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getByText('No rows')).toBeInTheDocument();
    expect(document.querySelector('[data-empty-state]')).toHaveClass('mine');
  });

  it('uses the heading level it is given', () => {
    at(<EmptyState title="Nothing yet" level={3} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Nothing yet' })).toBeInTheDocument();
  });
});

describe('KeyValueList', () => {
  it('is a description list: each value is read with its label', () => {
    at(
      <KeyValueList>
        <KeyValueRow label="Institution" value="Harbor Credit Union" />
        <KeyValueRow label="Balance" value="($12.00)" tone="red" total rule="double" note="After pending" />
      </KeyValueList>,
    );
    const list = document.querySelector('dl')!;
    expect(list).toHaveClass('kv-list');
    expect(list).toHaveAttribute('data-density', 'regular');
    const terms = [...list.querySelectorAll('dt')];
    const values = [...list.querySelectorAll('dd')];
    expect(terms.map((term) => term.textContent)).toEqual(['Institution', 'BalanceAfter pending']);
    expect(values.map((value) => value.textContent)).toEqual(['Harbor Credit Union', '($12.00)']);
    expect(values[1]).toHaveClass('text-[var(--red-11)]', 'tabular-nums');
    // A regular list rules its rows softly unless one asks otherwise.
    const rows = [...list.querySelectorAll('.kv-row')];
    expect(rows[0]).toHaveAttribute('data-rule', 'soft');
    expect(rows[1]).toHaveClass('kv-rule-double');
    // A total's label is ink, an ordinary one muted.
    expect(within(terms[0]!).getByText('Institution')).toHaveClass('text-[var(--gray-11)]');
    expect(within(terms[1]!).getByText('Balance')).toHaveClass('text-[var(--gray-12)]');
  });

  it('when compact rules no row that does not ask', () => {
    at(
      <KeyValueList density="compact">
        <KeyValueRow label="Income" value="$9.00" />
        <KeyValueRow label="Savings" value="($2.00)" rule="soft" />
      </KeyValueList>,
    );
    const rows = [...document.querySelectorAll('.kv-row')];
    expect(document.querySelector('dl')).toHaveAttribute('data-density', 'compact');
    expect(rows[0]).toHaveAttribute('data-rule', 'none');
    expect(rows[1]).toHaveAttribute('data-rule', 'soft');
  });

  it('takes its rows as data, and with a title is a card of its own', () => {
    at(
      <KeyValueList
        title="About this tag"
        items={[
          { label: 'Parent', value: '—' },
          { label: 'After', value: '($7.00)', total: true },
        ]}
      />,
    );
    const card = screen.getByRole('region', { name: 'About this tag' });
    expect(card).toHaveClass('rt-Card');
    expect([...card.querySelectorAll('dt')].map((term) => term.textContent)).toEqual(['Parent', 'After']);
    expect([...card.querySelectorAll('dd')].map((value) => value.textContent)).toEqual(['—', '($7.00)']);
  });

  // Short labels beside sentences: at phone width "Rolls over" broke onto two lines, since the
  // row shared its width with the sentence. The list asks; every other list is as it was.
  it('keeps its labels whole when asked, and shares the row otherwise', () => {
    at(
      <KeyValueList labels="whole">
        <KeyValueRow label="Rolls over" value="Envelope balances from earlier months" />
        <KeyValueRow label="Columns" value={23} note="UUID, Date, Description, Merchant" />
      </KeyValueList>,
    );
    const rows = [...document.querySelectorAll('.kv-row')];
    expect(rows[0]).toHaveClass('kv-row-whole-label');
    // A row with a note still shares: the note is a sentence under the label, and must wrap.
    expect(rows[1]).not.toHaveClass('kv-row-whole-label');
    cleanup();

    at(<KeyValueList items={[{ label: 'Rolls over', value: 'Envelope balances from earlier months' }]} />);
    expect(document.querySelector('.kv-row')).not.toHaveClass('kv-row-whole-label');
  });

  it('without a title draws no card around the rows it is given as data', () => {
    at(<KeyValueList items={[{ label: 'Type', value: 'Checking' }]} className="mine" />);
    expect(document.querySelector('.rt-Card')).toBeNull();
    expect(document.querySelector('dl')).toHaveClass('kv-list', 'mine');
    expect(document.querySelector('dd')).toHaveTextContent('Checking');
  });
});

describe('MonogramTile', () => {
  it('makes a monogram of two capitals from a name', () => {
    expect(monogram('Everyday Checking')).toBe('EC');
    expect(monogram('harbor')).toBe('HA');
    expect(monogram('Harbor · Savings (joint)')).toBe('HS');
    expect(monogram('1st National')).toBe('1N');
    expect(monogram('Q')).toBe('Q');
    expect(monogram('  ')).toBe('?');
    expect(monogram('···')).toBe('?');
  });

  it('draws the monogram on a navy tile, hidden from a screen reader, or the letters it is given', () => {
    const { unmount } = at(<MonogramTile name="Northfield Bank" />);
    const tile = screen.getByText('NB').parentElement!;
    expect(tile).toHaveClass('navy-surface');
    expect(tile).toHaveAttribute('aria-hidden', 'true');
    unmount();
    at(<MonogramTile name="Northfield Bank" letters="N1" size="3" />);
    expect(screen.getByText('N1')).toBeInTheDocument();
  });
});
