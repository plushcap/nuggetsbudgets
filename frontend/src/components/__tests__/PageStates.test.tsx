import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PageLoader from '../PageLoader';
import LoadError from '../LoadError';

describe('PageLoader', () => {
  it('centres the spinner, with no label unless it is given one', () => {
    const { container } = render(<PageLoader />);
    expect(container.querySelector('.nugget-spinner-ring')).not.toBeNull();
    expect(container.querySelector('.caps-label')).toBeNull();
  });

  it('shows its label in small capitals, and the spinner at the size asked', () => {
    const { container } = render(<PageLoader label="Loading accounts…" size={24} minHeight="8rem" />);
    expect(screen.getByText('Loading accounts…')).toHaveClass('caps-label');
    expect(container.querySelector('img')).toHaveAttribute('width', '24');
  });
});

describe('LoadError', () => {
  it('says what failed under the page\'s h1, as an alert, and offers to try again', async () => {
    const onRetry = vi.fn();
    render(<LoadError title="This ledger didn't load" message="Its settings didn't load." onRetry={onRetry} />);
    const alert = screen.getByRole('alert');
    expect(screen.getByRole('heading', { level: 1, name: "This ledger didn't load" })).toBeInTheDocument();
    expect(alert).toHaveTextContent("Its settings didn't load.");
    expect(screen.queryByText(/Reference/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows a server error's request id, so a report can quote it", () => {
    render(<LoadError title="Didn't load" message="Try again." error={Object.assign(new Error('boom'), { requestId: 'req-7f3a' })} onRetry={() => {}} />);
    expect(screen.getByText('Reference req-7f3a')).toHaveClass('tabular-nums');
    // The error's own text is never shown.
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });

  it('waits, with its button disabled, while a retry runs', () => {
    render(<LoadError title="Didn't load" message="Try again." onRetry={() => {}} retrying />);
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('fills the screen on the page colour when there is no shell around it', () => {
    const { container } = render(<LoadError title="Didn't load" message="Try again." onRetry={() => {}} fullScreen />);
    expect(container.firstElementChild).toHaveClass('bg-[var(--color-background)]');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
