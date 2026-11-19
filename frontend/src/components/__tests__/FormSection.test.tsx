import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import FormSection, { FormField, ToggleField, fieldHintId } from '../FormSection';
import { fieldErrorProps } from '../forms/FieldError';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);

describe('FormSection', () => {
  it('titles its fields with a small caps h3 and a line of description', () => {
    show(
      <FormSection title="Starting point" description="The balance on the day you start.">
        <input aria-label="Opening balance" />
      </FormSection>,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Starting point' })).toHaveClass('caps-label');
    expect(screen.getByText('The balance on the day you start.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Opening balance' })).toBeVisible();
  });

  it('has no heading without a title', () => {
    show(
      <FormSection>
        <input aria-label="Name" />
      </FormSection>,
    );
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('lays the fields two to a row from sm and one to a row on a phone, or one throughout', () => {
    const two = show(<FormSection title="Two">x</FormSection>);
    expect(two.container.querySelector('.rt-Grid')).toHaveClass('rt-r-gtc-1', 'sm:rt-r-gtc-2');
    two.unmount();
    const one = show(
      <FormSection title="One" columns={1}>
        x
      </FormSection>,
    );
    expect(one.container.querySelector('.rt-Grid')).toHaveClass('rt-r-gtc-1', 'sm:rt-r-gtc-1');
  });

  describe('collapsible', () => {
    const more = (props: Partial<React.ComponentProps<typeof FormSection>> = {}) =>
      show(
        <FormSection title="More (optional)" description="Rarely needed." collapsible {...props}>
          <input aria-label="Account number" defaultValue="1234" />
        </FormSection>,
      );

    it('starts folded: the heading is a button that says so, and the fields are hidden', () => {
      more();
      const toggle = screen.getByRole('button', { name: 'More (optional)' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('textbox', { name: 'Account number' })).toBeNull();
      expect(screen.queryByText('Rarely needed.')).toBeNull();
    });

    it('keeps the folded fields mounted, so a form keeps their values', () => {
      const { container } = more();
      const field = container.querySelector('input') as HTMLInputElement;
      expect(field.value).toBe('1234');
      expect(field.closest('[hidden]')).not.toBeNull();
    });

    it('unfolds and folds on a click, and points at the fields it controls', async () => {
      const { container } = more();
      const toggle = screen.getByRole('button', { name: 'More (optional)' });
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('textbox', { name: 'Account number' })).toBeVisible();
      expect(screen.getByText('Rarely needed.')).toBeInTheDocument();
      expect(container.querySelector(`[id="${toggle.getAttribute('aria-controls')}"]`)).toContainElement(screen.getByRole('textbox'));
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
    });

    it('starts open when told to', () => {
      more({ defaultOpen: true });
      expect(screen.getByRole('button', { name: 'More (optional)' })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('textbox', { name: 'Account number' })).toBeVisible();
    });

    it('is held open while one of its fields has an error, whatever was clicked', async () => {
      more({ forceOpen: true });
      const toggle = screen.getByRole('button', { name: 'More (optional)' });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await userEvent.click(toggle);
      await userEvent.click(toggle);
      expect(screen.getByRole('textbox', { name: 'Account number' })).toBeVisible();
    });

    it('does not submit the form it is in', async () => {
      const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
      show(
        <form onSubmit={onSubmit}>
          <FormSection title="More" collapsible>
            x
          </FormSection>
        </form>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(onSubmit).not.toHaveBeenCalled();
    });
  });
});

describe('FormField', () => {
  it('in a FormSection sits on a subgrid of its grid: three parts, label, control, then error and hint', () => {
    show(
      <FormSection title="Plan">
        <FormField label="Marketplace premium before 65" htmlFor="premium" hint="Today’s dollars">
          <input id="premium" />
        </FormField>
        <FormField label="Medicare from 65" htmlFor="medicare">
          <input id="medicare" />
        </FormField>
      </FormSection>,
    );
    const grid = screen.getByRole('textbox', { name: 'Medicare from 65' }).closest('.form-grid') as HTMLElement;
    expect(grid).not.toBeNull();
    const fields = [...grid.children];
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      expect(field).toHaveClass('form-field');
      // Always three: the third is there even with no hint or error, so a row's boxes stay level.
      expect([...field.children].map((child) => child.className.split(' ').find((c) => c.startsWith('form-field') || c === 'rt-Text') ?? child.tagName)).toEqual(['rt-Text', 'form-field-control', 'form-field-foot']);
    }
    expect(fields[1]?.querySelector('.form-field-foot')).toBeEmptyDOMElement();
  });


  it('labels its control, and marks a required one with an asterisk a screen reader skips', () => {
    show(
      <FormField label="Name" htmlFor="name" required>
        <input id="name" />
      </FormField>,
    );
    expect(screen.getByLabelText(/^Name/)).toHaveAttribute('id', 'name');
    expect(screen.getByText('*', { exact: false, selector: '[aria-hidden="true"]' })).toBeInTheDocument();
  });

  it('shows the error tied to the control, then the hint under its own id', () => {
    const error = 'Enter a name.';
    show(
      <FormField label="Name" htmlFor="name" error={error} hint="Shown on statements.">
        <input id="name" {...fieldErrorProps('name', error, fieldHintId('name'))} />
      </FormField>,
    );
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a name. Shown on statements.');
    expect(screen.getByText('Shown on statements.')).toHaveAttribute('id', 'name-hint');
  });

  it('shows no error text without an error', () => {
    show(
      <FormField label="Name" htmlFor="name">
        <input id="name" />
      </FormField>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('for a custom picker gives the label an id to be named by, instead of a <label>', () => {
    const { container } = show(
      <FormField label="Budget item" htmlFor="item" labelId="item-label">
        <button type="button" id="item" aria-labelledby="item-label">
          Choose
        </button>
      </FormField>,
    );
    expect(container.querySelector('label')).toBeNull();
    expect(screen.getByRole('button', { name: 'Budget item' })).toBeInTheDocument();
  });

  it('takes the whole row of a two-column group when asked', () => {
    show(
      <FormField label="Notes" htmlFor="notes" span="full">
        <textarea id="notes" />
      </FormField>,
    );
    const field = screen.getByRole('textbox', { name: 'Notes' }).closest('.form-field') as HTMLElement;
    expect(field.style.getPropertyValue('--grid-column')).toBe('1 / -1');
  });
});

describe('ToggleField', () => {
  it('is a switch named by its label and described by its hint, the whole row its label', async () => {
    const onCheckedChange = vi.fn();
    show(<ToggleField label="Automatic import" hint="Sync every morning." checked={false} onCheckedChange={onCheckedChange} />);
    const toggle = screen.getByRole('switch', { name: /Automatic import/ });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleDescription('Sync every morning.');
    await userEvent.click(screen.getByText('Automatic import'));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('shows its state, takes an id, and can be disabled', () => {
    show(<ToggleField label="Push" checked onCheckedChange={() => {}} id="push" disabled />);
    const toggle = screen.getByRole('switch', { name: 'Push' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveAttribute('id', 'push');
    expect(toggle).toBeDisabled();
  });
});
