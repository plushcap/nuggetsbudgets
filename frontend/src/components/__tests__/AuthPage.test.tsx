import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { NuggetsTheme } from '../../theme';
import AuthCard from '../AuthCard';
import AuthPage from '../AuthPage';

describe('AuthPage', () => {
  it('puts its card in the auth-width page container, on the navy surface', () => {
    render(
      <ThemeProvider>
        <NuggetsTheme>
          <AuthPage>
            <AuthCard title="Sign in" />
          </AuthPage>
        </NuggetsTheme>
      </ThemeProvider>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Sign in' });
    const container = heading.closest('[data-page-width]')!;
    expect(container).toHaveAttribute('data-page-width', 'auth');
    expect(container.closest('.navy-surface')).not.toBeNull();
  });
});
