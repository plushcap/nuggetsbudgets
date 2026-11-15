import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import PageContainer, { PAGE_GUTTER, PageStack } from '../PageContainer';

const root = (ui: React.ReactElement) => {
  const { container } = render(<Theme>{ui}</Theme>);
  return container.querySelector('[data-page-width]') as HTMLElement;
};

describe('PageContainer', () => {
  it('is wide by default: 1600px at most, centred, with the page gutters', () => {
    const el = root(<PageContainer>x</PageContainer>);
    expect(el.dataset.pageWidth).toBe('wide');
    expect(el.style.getPropertyValue('--max-width')).toBe('1600px');
    // Centred by Radix's mx="auto": its margin class, with both margins auto.
    expect(el.className).toMatch(/(?:^|\s)rt-r-mx(?:\s|$)/);
    expect(el.style.getPropertyValue('--ml')).toBe('auto');
    expect(el.style.getPropertyValue('--mr')).toBe('auto');
    expect(el.className).toMatch(/rt-r-px-4/);
    expect(el.className).toMatch(/sm:rt-r-px-6/);
  });

  it.each([
    ['form', '3'],
    ['editor', '4'],
    ['auth', '1'],
  ] as const)('gives a %s page Radix Container size %s, with the same gutters', (width, size) => {
    const el = root(<PageContainer width={width}>x</PageContainer>);
    expect(el.dataset.pageWidth).toBe(width);
    expect(el.className).toMatch(new RegExp(`rt-r-size-${size}`));
    expect(el.className).toMatch(/rt-r-px-4/);
    expect(el.className).toMatch(/sm:rt-r-px-6/);
  });
});

describe('PageContainer spacing', () => {
  it('adds no space above or below unless a page without a header asks for it', () => {
    expect(root(<PageContainer>x</PageContainer>).className).not.toMatch(/rt-r-py-/);
    expect(root(<PageContainer py="8">x</PageContainer>).className).toMatch(/rt-r-py-8/);
    expect(root(<PageContainer width="auth" py="9">x</PageContainer>).className).toMatch(/rt-r-py-9/);
  });

  it('shares its gutters: 16px on a phone, 32px from sm', () => {
    expect(PAGE_GUTTER).toEqual({ initial: '4', sm: '6' });
  });
});

describe('PageStack', () => {
  it('stacks a page\'s blocks in one column, 20px apart at the theme\'s scale, and lets them shrink', () => {
    const { container } = render(
      <Theme>
        <PageStack>
          <p>Tabs</p>
          <p>Table</p>
        </PageStack>
      </Theme>,
    );
    const stack = container.querySelector('.rt-Flex') as HTMLElement;
    expect(stack).toHaveClass('rt-r-fd-column');
    expect(stack.style.getPropertyValue('--gap')).toBe('calc(20px * var(--scaling))');
    expect(stack.style.getPropertyValue('--min-width')).toBe('0');
    expect([...stack.children].map((child) => child.textContent)).toEqual(['Tabs', 'Table']);
  });

  it('sets its blocks 24px apart when roomy, as the bespoke screens are', () => {
    const { container } = render(
      <Theme>
        <PageStack roomy>
          <p>Band</p>
          <p>Cards</p>
        </PageStack>
      </Theme>,
    );
    expect((container.querySelector('.rt-Flex') as HTMLElement).style.getPropertyValue('--gap')).toBe('calc(24px * var(--scaling))');
  });
});
