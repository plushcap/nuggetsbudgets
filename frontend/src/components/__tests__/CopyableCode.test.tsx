import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import CopyableCode from '../CopyableCode';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const SNIPPET = 'claude mcp add nuggets https://nuggets.example/api/mcp \\\n  --header "Authorization: Bearer <token>"';

const show = (props: Partial<React.ComponentProps<typeof CopyableCode>> = {}) =>
  render(
    <Theme>
      <CopyableCode title="Claude Code" code={SNIPPET} {...props} />
    </Theme>,
  );

const writeText = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

const clickCopy = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Copy Claude Code' }));
  // Let the clipboard promise settle.
  await act(async () => {
    await Promise.resolve();
  });
};

describe('CopyableCode', () => {
  it('shows the text exactly, under its heading and description, in a card', () => {
    const { container } = show({ description: 'Run once on the machine that should connect.' });
    expect(screen.getByRole('heading', { level: 3, name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.getByText('Run once on the machine that should connect.')).toBeInTheDocument();
    expect(container.querySelector('pre')!.textContent).toBe(SNIPPET);
    expect(container.querySelector('.rt-Card')).not.toBeNull();
  });

  it('draws the text on the navy surface, scrolling sideways unless told to wrap', () => {
    const scrolling = show();
    const pre = scrolling.container.querySelector('pre')!;
    expect(pre.closest('.navy-surface')).not.toBeNull();
    expect(pre).toHaveClass('whitespace-pre');
    expect(pre).toHaveAttribute('tabindex', '0');
    scrolling.unmount();
    const wrapping = show({ wrap: true });
    expect(wrapping.container.querySelector('pre')).toHaveClass('whitespace-pre-wrap', '[overflow-wrap:anywhere]');
  });

  it('has no card of its own when plain', () => {
    const { container } = show({ plain: true });
    expect(container.querySelector('.rt-Card')).toBeNull();
    expect(container.querySelector('pre')).not.toBeNull();
  });

  it('copies the exact text, says so for two seconds, and tells the page', async () => {
    const onCopy = vi.fn();
    show({ onCopy });
    const button = screen.getByRole('button', { name: 'Copy Claude Code' });
    expect(button).toHaveTextContent('Copy');
    await clickCopy();
    expect(writeText).toHaveBeenCalledWith(SNIPPET);
    expect(button).toHaveTextContent('Copied');
    expect(onCopy).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(button).toHaveTextContent('Copy');
    expect(button).not.toHaveTextContent('Copied');
  });

  it('when the browser refuses the clipboard, says to copy by hand and claims nothing', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const onCopy = vi.fn();
    show({ onCopy });
    await clickCopy();
    expect(toast.error).toHaveBeenCalledWith('Failed to copy. Select the text and copy it yourself.');
    expect(screen.getByRole('button', { name: 'Copy Claude Code' })).not.toHaveTextContent('Copied');
    expect(onCopy).not.toHaveBeenCalled();
  });

  it('does not submit a form it sits in', () => {
    show();
    expect(screen.getByRole('button', { name: 'Copy Claude Code' })).toHaveAttribute('type', 'button');
  });
});
