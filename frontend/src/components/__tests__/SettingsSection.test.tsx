import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Button, Theme } from '@radix-ui/themes';
import SettingsSection from '../SettingsSection';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);

describe('SettingsSection', () => {
  it('is a region named by a real h2, with its description and controls', () => {
    show(
      <SettingsSection title="Date and time" description="When the ledger's day starts.">
        <input aria-label="Time zone" />
      </SettingsSection>,
    );
    const section = screen.getByRole('region', { name: 'Date and time' });
    expect(within(section).getByRole('heading', { level: 2, name: 'Date and time' })).toBeInTheDocument();
    expect(within(section).getByText("When the ledger's day starts.")).toBeInTheDocument();
    expect(within(section).getByRole('textbox', { name: 'Time zone' })).toBeInTheDocument();
  });

  it('is a card with an ordinary outline and an ink heading unless it is a danger', () => {
    show(<SettingsSection title="Money" />);
    const section = screen.getByRole('region', { name: 'Money' });
    expect(section).toHaveClass('rt-Card');
    expect(section.className).not.toContain('--red-7');
    expect(screen.getByRole('heading', { name: 'Money' })).not.toHaveAttribute('data-accent-color');
  });

  it('draws a danger with a red outline and a red heading', () => {
    show(<SettingsSection danger title="Restore" description="Replaces all data." />);
    const section = screen.getByRole('region', { name: 'Restore' });
    expect(section.className).toContain('after:[box-shadow:0_0_0_1px_var(--red-7)]');
    expect(screen.getByRole('heading', { name: 'Restore' })).toHaveAttribute('data-accent-color', 'red');
  });

  it('puts its buttons at its foot, after the controls, with the start slot before them', () => {
    show(
      <SettingsSection title="Appearance" actions={<Button>Save</Button>} actionsStart={<Button>Reset to defaults</Button>}>
        <input aria-label="Radius" />
      </SettingsSection>,
    );
    const section = screen.getByRole('region', { name: 'Appearance' });
    const order = [...section.querySelectorAll('input, button')].map((el) => el.getAttribute('aria-label') ?? el.textContent);
    expect(order).toEqual(['Radius', 'Reset to defaults', 'Save']);
  });

  it('has no button row without actions', () => {
    show(<SettingsSection title="Money" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the header action beside the heading, and takes an id to link to', () => {
    show(<SettingsSection title="Cloud copy" id="cloud" headerAction={<span>Connected</span>} />);
    const section = screen.getByRole('region', { name: 'Cloud copy' });
    expect(section).toHaveAttribute('id', 'cloud');
    expect(within(section).getByText('Connected')).toBeInTheDocument();
  });
});
