import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import Notice, { type NoticeTone } from '../Notice';
import AdvisoryDisclaimer from '../AdvisoryDisclaimer';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);

describe('Notice', () => {
  it('is a note with its text, in the info tone unless told', () => {
    show(<Notice>Use this tag as a namespace in Reports.</Notice>);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Use this tag as a namespace in Reports.');
    expect(note).toHaveAttribute('data-accent-color', 'blue');
  });

  it('puts its title on a line of its own, in bold, before the text', () => {
    show(
      <Notice tone="warn" title="When to use this">
        After fixing balances.
      </Notice>,
    );
    const title = screen.getByText('When to use this');
    expect(title).toHaveClass('rt-r-weight-bold', 'block');
    expect(screen.getByRole('note')).toHaveTextContent('When to use thisAfter fixing balances.');
  });

  it.each([
    ['info', 'blue'],
    ['warn', 'amber'],
    ['success', 'green'],
    ['neutral', 'gray'],
  ] as [NoticeTone, string][])('draws the %s tone in %s, as a note', (tone, color) => {
    show(<Notice tone={tone}>Text</Notice>);
    expect(screen.getByRole('note')).toHaveAttribute('data-accent-color', color);
  });

  it('announces a danger when it appears', () => {
    show(<Notice tone="danger">No backup key.</Notice>);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('data-accent-color', 'red');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('hides its dot from a screen reader', () => {
    const { container } = show(<Notice>Text</Notice>);
    expect(container.querySelector('.rt-CalloutIcon [aria-hidden="true"]')).not.toBeNull();
  });
});

describe('AdvisoryDisclaimer', () => {
  it('says the figures are estimates and not advice, as a plain note', () => {
    show(<AdvisoryDisclaimer />);
    const note = screen.getByRole('note');
    expect(note).toHaveAttribute('data-accent-color', 'gray');
    expect(note).toHaveTextContent('Estimates only');
    expect(note).toHaveTextContent(/not financial or tax advice/);
    expect(note).toHaveTextContent(/not a recommendation to buy or sell/);
  });
});
