import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import BackupTabs, { BACKUP_TABS, BackupTabPanel, useBackupTab } from '../BackupTabs';

// Radix draws a tab's label twice (the second copy, hidden by its stylesheet, holds the bold width).
const labelOf = (trigger: HTMLElement) => (trigger.querySelector('.rt-BaseTabListTriggerInner') ?? trigger).textContent;
const tab = (name: string) => screen.getAllByRole('tab').find((trigger) => labelOf(trigger) === name)!;

const Probe: React.FC = () => {
  const { search } = useLocation();
  const [current] = useBackupTab();
  return <output data-testid="probe">{`${current} ${search}`}</output>;
};

const page = (route: string) =>
  render(
    <MemoryRouter initialEntries={[route]}>
      <Theme>
        <BackupTabs>
          <BackupTabPanel tab="backups">The list of backups</BackupTabPanel>
          <BackupTabPanel tab="schedule">The schedule</BackupTabPanel>
          <BackupTabPanel tab="keys">The keys</BackupTabPanel>
          <BackupTabPanel tab="cloud">The cloud copy</BackupTabPanel>
          <BackupTabPanel tab="restore">The restore</BackupTabPanel>
        </BackupTabs>
        <Probe />
      </Theme>
    </MemoryRouter>,
  );

describe('BackupTabs', () => {
  it('has the page\'s five jobs, Restore last', () => {
    page('/settings/backup');
    expect(screen.getByRole('tablist', { name: 'Backups' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(labelOf)).toEqual(['Backups', 'Schedule', 'Keys', 'Cloud', 'Restore']);
    expect(BACKUP_TABS[BACKUP_TABS.length - 1]?.value).toBe('restore');
  });

  it('shows the list of backups at the page\'s plain address, and only that panel', () => {
    page('/settings/backup');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The list of backups');
    expect(screen.queryByText('The restore')).toBeNull();
    expect(screen.getByTestId('probe')).toHaveTextContent('backups');
  });

  it('opens on the tab a link names', () => {
    page('/settings/backup?tab=restore');
    expect(tab('Restore')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The restore');
    expect(screen.getByTestId('probe')).toHaveTextContent('restore ?tab=restore');
  });

  it('keeps the chosen tab in the address, so a reload stays on it', async () => {
    page('/settings/backup');
    await userEvent.click(tab('Keys'));
    expect(screen.getByRole('tabpanel')).toHaveTextContent('The keys');
    expect(screen.getByTestId('probe')).toHaveTextContent('keys ?tab=keys');
    await userEvent.click(tab('Backups'));
    expect(screen.getByTestId('probe')).toHaveTextContent(/^backups\s*$/);
  });

  it('moves between tabs with the arrow keys', async () => {
    page('/settings/backup');
    tab('Backups').focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(tab('Schedule')).toHaveFocus();
  });
});
