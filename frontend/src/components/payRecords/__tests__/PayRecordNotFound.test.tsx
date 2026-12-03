import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { MemoryRouter } from 'react-router-dom';
import PayRecordNotFound from '../PayRecordNotFound';

describe('PayRecordNotFound', () => {
  it.each([
    ['paycheck', 'Paycheck not found', 'Ledger · Paychecks', 'Back to paychecks', '/paychecks'],
    ['w2', 'W-2 not found', 'Ledger · W-2s', 'Back to W-2s', '/paychecks/w2s'],
  ] as const)('says the %s is missing and goes back to its list', (record, title, eyebrow, back, path) => {
    render(
      <Theme>
        <MemoryRouter>
          <PayRecordNotFound record={record} />
        </MemoryRouter>
      </Theme>,
    );
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText(eyebrow)).toBeInTheDocument();
    expect(screen.getByText('It may have been deleted.')).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: back });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link).toHaveAttribute('href', path);
  });
});
