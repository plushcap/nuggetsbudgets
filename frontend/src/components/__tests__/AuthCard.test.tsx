import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '@radix-ui/themes';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { NuggetsTheme } from '../../theme';
import AuthCard, { AuthDivider, AuthSurface } from '../AuthCard';

const show = (ui: React.ReactElement) =>
  render(
    <ThemeProvider>
      <NuggetsTheme>{ui}</NuggetsTheme>
    </ThemeProvider>,
  );

describe('AuthCard', () => {
  it('is the page\'s h1 on a card, under the mark, with its subtitle and content', () => {
    show(
      <AuthSurface>
        <AuthCard title="Sign in" subtitle="A household · Nuggets">
          <Button>Sign in with a passkey</Button>
        </AuthCard>
      </AuthSurface>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Sign in' });
    const card = heading.closest('.rt-Card')!;
    expect(card).not.toBeNull();
    expect(screen.getByText('A household · Nuggets')).toBeInTheDocument();
    expect(card).toContainElement(screen.getByRole('button', { name: 'Sign in with a passkey' }));
    // The wordmark stands above the card, not on it.
    const wordmark = screen.getByText(/nuggets/i, { selector: '*:not(p)' });
    expect(card).not.toContainElement(wordmark);
    expect(wordmark.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is a paper card on the navy surface, whatever the appearance', () => {
    show(
      <AuthSurface>
        <AuthCard title="Sign in" />
      </AuthSurface>,
    );
    const card = screen.getByRole('heading', { name: 'Sign in' }).closest('.rt-Card')!;
    const paper = card.closest('.radix-themes')!;
    expect(paper).toHaveClass('light');
    const navy = paper.parentElement!.closest('.radix-themes')!;
    expect(navy).toHaveClass('dark', 'navy-surface');
  });

  it('puts the footer under the card, on the navy', () => {
    show(
      <AuthSurface>
        <AuthCard title="Sign in" footer="Trouble signing in? Ask your administrator." />
      </AuthSurface>,
    );
    const footer = screen.getByText('Trouble signing in? Ask your administrator.');
    const card = screen.getByRole('heading', { name: 'Sign in' }).closest('.rt-Card')!;
    expect(card).not.toContainElement(footer);
    expect(footer.closest('.radix-themes')).toHaveClass('navy-surface');
  });

  it('has no subtitle or footer unless given', () => {
    const { container } = show(<AuthCard title="Page not found" />);
    expect(container.querySelectorAll('p')).toHaveLength(0);
  });
});

describe('AuthSurface', () => {
  it('fills the screen and centres its content by default', () => {
    show(<AuthSurface>content</AuthSurface>);
    const surface = screen.getByText('content');
    expect(surface.style.getPropertyValue('--min-height')).toBe('100vh');
    expect(surface).toHaveClass('rt-r-ai-center', 'rt-r-jc-center');
    expect(surface.closest('.navy-surface')).not.toHaveClass('rounded-[var(--radius-4)]');
  });

  it('as a panel is a rounded navy block inside a page, as tall as its content', () => {
    show(<AuthSurface panel>content</AuthSurface>);
    const surface = screen.getByText('content');
    expect(surface.style.getPropertyValue('--min-height')).toBe('');
    expect(surface.closest('.navy-surface')).toHaveClass('rounded-[var(--radius-4)]');
  });
});

describe('AuthDivider', () => {
  it('is a separator with a few words in the middle', () => {
    show(<AuthDivider>or use your password</AuthDivider>);
    expect(screen.getByRole('separator')).toHaveTextContent('or use your password');
  });
});
