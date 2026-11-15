import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import DetailLayout from '../DetailLayout';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import SectionCard from '../SectionCard';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);

describe('DetailLayout', () => {
  it('puts the main column first and the side panel in an aside after it', () => {
    show(
      <DetailLayout side={<p>About this tag</p>}>
        <p>The chart</p>
        <p>The table</p>
      </DetailLayout>,
    );
    const aside = screen.getByRole('complementary');
    expect(within(aside).getByText('About this tag')).toBeInTheDocument();
    const main = screen.getByText('The chart').parentElement!;
    expect(within(main).getByText('The table')).toBeInTheDocument();
    expect(main.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is one column on a phone and two from the md breakpoint, the columns starting at the top', () => {
    const { container } = show(<DetailLayout side={<p>Side</p>}>Main</DetailLayout>);
    const grid = container.querySelector('.rt-Grid') as HTMLElement;
    expect(grid.style.getPropertyValue('--grid-template-columns')).toBe('minmax(0, 1fr)');
    expect(grid.style.getPropertyValue('--grid-template-columns-md')).toBe('minmax(0, 1fr) minmax(260px, 340px)');
    expect(grid).toHaveClass('rt-r-ai-start');
  });

  it('sets the columns 20px apart, or 24px when roomy', () => {
    const plain = show(<DetailLayout side={<p>Side</p>}>Main</DetailLayout>);
    expect((plain.container.querySelector('.rt-Grid') as HTMLElement).style.getPropertyValue('--gap')).toBe('calc(20px * var(--scaling))');
    plain.unmount();
    const roomy = show(
      <DetailLayout side={<p>Side</p>} roomy>
        Main
      </DetailLayout>,
    );
    expect((roomy.container.querySelector('.rt-Grid') as HTMLElement).style.getPropertyValue('--gap')).toBe('calc(24px * var(--scaling))');
  });

  it('keeps the side panel after the main column on a phone unless asked to lead with it', () => {
    const after = show(<DetailLayout side={<p>Side</p>}>Main</DetailLayout>);
    expect(screen.getByRole('complementary')).not.toHaveClass('order-first');
    after.unmount();
    show(
      <DetailLayout side={<p>Side</p>} sideFirstOnPhone>
        Main
      </DetailLayout>,
    );
    expect(screen.getByRole('complementary')).toHaveClass('order-first', 'md:order-none');
  });

  it('holds a side panel\'s facts: a labelled card of terms and their values', () => {
    show(
      <DetailLayout
        side={
          <SectionCard label="About this tag" padded>
            <KeyValueList>
              <KeyValueRow label="Parent" value="None" />
              <KeyValueRow label="Created" value="Jan 4, 2026" />
            </KeyValueList>
          </SectionCard>
        }
      >
        Main
      </DetailLayout>,
    );
    const card = within(screen.getByRole('complementary')).getByRole('region', { name: 'About this tag' });
    expect(within(card).getAllByRole('term').map((term) => term.textContent)).toEqual(['Parent', 'Created']);
    expect(within(card).getAllByRole('definition').map((value) => value.textContent)).toEqual(['None', 'Jan 4, 2026']);
  });
});
