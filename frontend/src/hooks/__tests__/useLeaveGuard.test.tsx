import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { confirmLeave, useLeaveGuard } from '../useLeaveGuard';

// Code that navigates without a link (the header's search) asks through the page's guard.
describe('confirmLeave', () => {
  it('asks the page while it holds unsaved changes, and goes at once otherwise', () => {
    const onLeave = vi.fn();
    const go = vi.fn();
    const { rerender, unmount } = renderHook(({ dirty }) => useLeaveGuard(dirty, onLeave), { initialProps: { dirty: true } });
    confirmLeave('/transactions?search=rent', go);
    expect(onLeave).toHaveBeenCalledWith('/transactions?search=rent');
    expect(go).not.toHaveBeenCalled();

    rerender({ dirty: false });
    confirmLeave('/transactions?search=rent', go);
    expect(go).toHaveBeenCalledWith('/transactions?search=rent');
    unmount();
  });
});
