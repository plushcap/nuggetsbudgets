import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { NuggetsTheme } from '../../theme';
import ThemeSettings, { ThemeResetButton } from '../ThemeSettings';

const renderSettings = (props: { bare?: boolean } = {}) =>
  render(
    <ThemeProvider>
      <NuggetsTheme>
        <ThemeSettings {...props} />
      </NuggetsTheme>
    </ThemeProvider>,
  );
const stored = () => JSON.parse(localStorage.getItem('nuggets-theme-prefs') ?? '{}') as Record<string, string>;
const rootTheme = () => document.querySelector('[data-is-root-theme="true"]')!;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
});

describe('ThemeSettings', () => {
  it('offers Nuggets or Radix, Nuggets chosen, with mode, radius and scaling', () => {
    renderSettings();
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
    const theme = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(theme).getByRole('radio', { name: 'Nuggets' })).toBeChecked();
    expect(within(theme).getByRole('radio', { name: 'Radix' })).not.toBeChecked();
    const mode = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(within(mode).getAllByRole('radio')).toHaveLength(3);
    for (const name of ['Light', 'Dark', 'System']) expect(within(mode).getByRole('radio', { name })).toBeInTheDocument();
    expect(within(mode).getByRole('radio', { name: 'System' })).toBeChecked();
    expect(screen.getByLabelText('Corner radius')).toBeInTheDocument();
    expect(screen.getByLabelText('Scaling')).toBeInTheDocument();
    // The brand has its own gold, gray and solid panels: nothing to pick.
    expect(screen.queryByLabelText('Accent colour')).toBeNull();
    expect(screen.queryByLabelText('Gray tone')).toBeNull();
    expect(screen.queryByLabelText('Panel background')).toBeNull();
  });

  it('choosing Radix applies it at once, and shows the pickers that are its own', async () => {
    const user = userEvent.setup();
    renderSettings();
    expect(rootTheme()).toHaveClass('nuggets-brand');
    await user.click(screen.getByRole('radio', { name: 'Radix' }));
    expect(stored()).toEqual({ brand: 'radix' });
    expect(rootTheme()).not.toHaveClass('nuggets-brand');
    expect(rootTheme()).toHaveAttribute('data-accent-color', 'blue');
    expect(document.documentElement).not.toHaveClass('nuggets-brand');
    expect(screen.getByLabelText('Accent colour')).toBeInTheDocument();
    expect(screen.getByLabelText('Gray tone')).toBeInTheDocument();
    expect(screen.getByLabelText('Panel background')).toBeInTheDocument();
    // And back.
    await user.click(screen.getByRole('radio', { name: 'Nuggets' }));
    expect(rootTheme()).toHaveClass('nuggets-brand');
    expect(rootTheme()).toHaveAttribute('data-accent-color', 'gold');
    expect(screen.queryByLabelText('Accent colour')).toBeNull();
  });

  it('chooses dark, then the system\'s again', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(stored()).toEqual({ appearance: 'dark' });
    expect(rootTheme()).toHaveClass('dark');
    await user.click(screen.getByRole('radio', { name: 'System' }));
    expect(stored()).toEqual({});
    expect(screen.getByRole('radio', { name: 'System' })).toBeChecked();
  });

  it('resets to the brand', async () => {
    const user = userEvent.setup();
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ brand: 'radix', accentColor: 'iris', appearance: 'dark' }));
    renderSettings();
    expect(rootTheme()).toHaveAttribute('data-accent-color', 'iris');
    await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(stored()).toEqual({});
    expect(rootTheme()).toHaveClass('nuggets-brand');
    expect(screen.getByRole('radio', { name: 'Nuggets' })).toBeChecked();
  });

  it('bare: the controls alone, for a page that draws its own section around them', () => {
    renderSettings({ bare: true });
    expect(screen.queryByRole('heading', { name: 'Appearance' })).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
    // The page puts the reset in its own section's row of buttons.
    expect(screen.queryByRole('button', { name: 'Reset to defaults' })).toBeNull();
  });

  it('ThemeResetButton resets from the section a page draws around the bare controls', async () => {
    const user = userEvent.setup();
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ brand: 'radix', accentColor: 'iris' }));
    render(
      <ThemeProvider>
        <NuggetsTheme>
          <ThemeSettings bare />
          <ThemeResetButton />
        </NuggetsTheme>
      </ThemeProvider>,
    );
    expect(screen.getByRole('radio', { name: 'Radix' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(stored()).toEqual({});
    expect(screen.getByRole('radio', { name: 'Nuggets' })).toBeChecked();
  });
});
