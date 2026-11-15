import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button, Theme } from '@radix-ui/themes';
import FormActions from '../FormActions';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);
const row = (container: HTMLElement) => container.querySelector('.rt-Flex') as HTMLElement;

describe('FormActions', () => {
  it('keeps the buttons at the right, in the order given, under a hairline', () => {
    const { container } = show(
      <FormActions>
        <Button>Cancel</Button>
        <Button>Save</Button>
      </FormActions>,
    );
    expect(row(container)).toHaveClass('rt-r-jc-end', 'border-t', 'rt-r-pt-4');
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Cancel', 'Save']);
  });

  it('puts a start action at the left end, before the others, which stay right', () => {
    const { container } = show(
      <FormActions start={<Button>Delete</Button>}>
        <Button>Cancel</Button>
        <Button>Save</Button>
      </FormActions>,
    );
    expect(row(container)).toHaveClass('rt-r-jc-space-between');
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Delete', 'Cancel', 'Save']);
    const trailing = screen.getByRole('button', { name: 'Save' }).parentElement as HTMLElement;
    expect(trailing.style.getPropertyValue('--ml')).toBe('auto');
  });

  it('can sit at the left, and can drop the hairline', () => {
    const { container } = show(
      <FormActions align="start" divider={false}>
        <Button>Run now</Button>
      </FormActions>,
    );
    expect(row(container)).toHaveClass('rt-r-jc-start');
    expect(row(container)).not.toHaveClass('border-t');
    expect(row(container)).not.toHaveClass('rt-r-pt-4');
  });
});
