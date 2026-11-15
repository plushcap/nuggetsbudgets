import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import AccountConnectionPill from '../AccountConnectionPill';

describe('AccountConnectionPill', () => {
  it('leads Reconnect to the Bank Import page at its settings address', () => {
    renderWithProviders(
      <Theme>
        <AccountConnectionPill
          account={{ import_provider: 'simplefin', import_enabled: true, import_balance_date: null, import_last_error_code: 'con.auth' }}
        />
      </Theme>
    );
    expect(screen.getByRole('link', { name: 'Reconnect' })).toHaveAttribute('href', '/settings/import-settings');
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
  });

  it('says a healthy connection is connected, with nothing to mend', () => {
    renderWithProviders(
      <Theme>
        <AccountConnectionPill
          account={{ import_provider: 'simplefin', import_enabled: true, import_balance_date: new Date().toISOString(), import_last_error_code: null }}
        />
      </Theme>
    );
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('says a connection whose bank reported a temporary error is delayed', () => {
    renderWithProviders(
      <Theme>
        <AccountConnectionPill
          account={{ import_provider: 'simplefin', import_enabled: true, import_balance_date: new Date().toISOString(), import_last_error_code: 'act.temporary' }}
        />
      </Theme>
    );
    expect(screen.getByText('Delayed')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Reconnect' })).not.toBeInTheDocument();
  });

  it.each([
    { import_provider: null, import_enabled: true },
    { import_provider: 'simplefin', import_enabled: false },
  ])('renders nothing for an account that is not a sync-enabled SimpleFin import (%o)', (fields) => {
    const { container } = renderWithProviders(
      <Theme>
        <AccountConnectionPill account={{ ...fields, import_balance_date: null, import_last_error_code: 'con.auth' }} />
      </Theme>
    );
    expect(container.querySelector('[data-tone]')).toBeNull();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
