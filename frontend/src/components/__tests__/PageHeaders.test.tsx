import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Button } from '@radix-ui/themes';
import { Settings } from 'lucide-react';
import PageHeader from '../PageHeader';
import SettingsPageHeader from '../SettingsPageHeader';
import ReportHeader from '../ReportHeader';
import Eyebrow, { CapsLabel, eyebrowText } from '../Eyebrow';

/** A header on a route of its own, with the places its back button leads to. */
const at = (ui: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={['/here']}>
      <Routes>
        <Route path="/here" element={ui} />
        <Route path="/accounts" element={<p>The accounts page</p>} />
        <Route path="/settings" element={<p>The settings menu</p>} />
        <Route path="/settings/bank" element={<p>The bank settings</p>} />
        <Route path="/reports" element={<p>The reports page</p>} />
      </Routes>
    </MemoryRouter>,
  );

describe('eyebrowText', () => {
  it('joins its parts with a middle dot and leaves out the empty ones', () => {
    expect(eyebrowText('Planning', 'This month')).toBe('Planning · This month');
    expect(eyebrowText('Ledger', null, undefined, false, '', 3, 'active')).toBe('Ledger · 3 · active');
    expect(eyebrowText()).toBe('');
  });
});

describe('Eyebrow and CapsLabel', () => {
  it('draws an eyebrow as a gold label in small capitals, and a gray one when asked', () => {
    render(
      <>
        <Eyebrow>Planning</Eyebrow>
        <Eyebrow tone="gray" as="div" id="quiet">
          Quiet
        </Eyebrow>
      </>,
    );
    expect(screen.getByText('Planning')).toHaveClass('caps-label', 'text-[var(--gold-label)]');
    expect(screen.getByText('Planning').tagName).toBe('SPAN');
    const quiet = screen.getByText('Quiet');
    expect(quiet).toHaveClass('caps-label', 'text-[var(--gray-11)]');
    expect(quiet.tagName).toBe('DIV');
    expect(quiet).toHaveAttribute('id', 'quiet');
  });

  it('is a heading only when given a level', () => {
    render(
      <>
        <CapsLabel>Assets</CapsLabel>
        <CapsLabel level={3}>Needs attention</CapsLabel>
      </>,
    );
    expect(screen.queryByRole('heading', { name: 'Assets' })).not.toBeInTheDocument();
    expect(screen.getByText('Assets')).toHaveClass('caps-label');
    const heading = screen.getByRole('heading', { level: 3, name: 'Needs attention' });
    expect(heading).toHaveClass('caps-label', 'text-[var(--gray-11)]');
  });
});

describe('PageHeader', () => {
  it('shows the title as the one h1, with the eyebrow above it and the subtitle and badge beside it', () => {
    at(<PageHeader title="Budget plan" eyebrow="Planning · This month" subtitle="Planned against actual." badge={<span>Beta</span>} />);
    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Budget plan');
    expect(headings[0]!.tagName).toBe('H1');
    expect(headings[0]).toHaveClass('page-title');
    const eyebrow = screen.getByText('Planning · This month');
    expect(eyebrow).toHaveClass('caps-label', 'text-[var(--gold-label)]');
    // The eyebrow comes before the title in the page.
    expect(eyebrow.compareDocumentPosition(headings[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Planned against actual.')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('draws no eyebrow, back button or actions it was not given', () => {
    at(<PageHeader title="Accounts" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Accounts' })).toBeInTheDocument();
    expect(document.querySelector('.caps-label')).toBeNull();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('still takes an icon from the pages that pass one, and draws none', () => {
    const { container } = at(<PageHeader title="Tags" icon={<Settings data-testid="icon" />} />);
    expect(screen.queryByTestId('icon')).not.toBeInTheDocument();
    expect(container.querySelector('svg')).toBeNull();
  });

  it('puts the actions and the children on the page', () => {
    at(
      <PageHeader title="Bills" actions={<Button>Add bill</Button>}>
        <p>Tabs go here</p>
      </PageHeader>,
    );
    expect(screen.getByRole('button', { name: 'Add bill' })).toBeInTheDocument();
    expect(screen.getByText('Tabs go here')).toBeInTheDocument();
  });

  it('goes back to backPath, under the name it was given', async () => {
    at(<PageHeader title="Checking" backPath="/accounts" backLabel="Back to accounts" />);
    await userEvent.click(screen.getByRole('button', { name: 'Back to accounts' }));
    expect(screen.getByText('The accounts page')).toBeInTheDocument();
  });

  it('calls onBack instead of navigating when there is one, and names the button "Go back" by default', async () => {
    const onBack = vi.fn();
    at(<PageHeader title="Checking" backPath="/accounts" onBack={onBack} />);
    await userEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(screen.queryByText('The accounts page')).not.toBeInTheDocument();
  });
});

describe('SettingsPageHeader', () => {
  it('is a PageHeader under the "Settings" eyebrow, with no back button of its own: the shell has the settings menu', () => {
    at(<SettingsPageHeader title="General" subtitle="Time and money." icon={<Settings data-testid="icon" />} iconBackground="blue" />);
    expect(screen.getByRole('heading', { level: 1, name: 'General' })).toHaveClass('page-title');
    expect(screen.getByText('Settings')).toHaveClass('caps-label');
    expect(screen.getByText('Time and money.')).toBeInTheDocument();
    expect(screen.queryByTestId('icon')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('draws no back button to the settings menu itself, even when a page asks for one', () => {
    at(<SettingsPageHeader title="Budget periods" backPath="/settings" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('takes an eyebrow, goes back to the page it is under, and can hide that button', async () => {
    const { unmount } = at(<SettingsPageHeader title="Bank sync" eyebrow="Settings · This ledger" backPath="/settings/bank" />);
    expect(screen.getByText('Settings · This ledger')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.getByText('The bank settings')).toBeInTheDocument();
    unmount();
    at(<SettingsPageHeader title="Bank sync" backPath="/settings/bank" hideBackButton />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('draws its two actions, the secondary before the primary, and runs them', async () => {
    const save = vi.fn();
    const reset = vi.fn();
    at(
      <SettingsPageHeader
        title="General"
        primaryAction={{ label: 'Save', onClick: save }}
        secondaryAction={{ label: 'Reset', onClick: reset }}
      />,
    );
    const names = screen
      .getAllByRole('button')
      .map((button) => button.textContent)
      .filter((name) => name === 'Save' || name === 'Reset');
    expect(names).toEqual(['Reset', 'Save']);
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(reset).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  });

  it('disables the primary action when told to', () => {
    at(<SettingsPageHeader title="General" primaryAction={{ label: 'Save', onClick: () => {}, disabled: true }} />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('ReportHeader', () => {
  it('is a PageHeader under the "Insights" eyebrow, with its description and the way back to Reports', async () => {
    at(<ReportHeader icon={Settings} title="Net worth" description="Assets minus liabilities." />);
    expect(screen.getByRole('heading', { level: 1, name: 'Net worth' })).toBeInTheDocument();
    expect(screen.getByText('Insights')).toHaveClass('caps-label');
    expect(screen.getByText('Assets minus liabilities.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to reports' }));
    expect(screen.getByText('The reports page')).toBeInTheDocument();
  });

  it('takes actions, children and an eyebrow, and can go without the back button', () => {
    at(
      <ReportHeader title="Money flow" description="Where it went." eyebrow="Insights · Flow" showBackButton={false} actions={<Button>Export CSV</Button>}>
        <nav aria-label="Reports">tabs</nav>
      </ReportHeader>,
    );
    expect(screen.getByText('Insights · Flow')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back to reports' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Reports' })).getByText('tabs')).toBeInTheDocument();
  });
});
