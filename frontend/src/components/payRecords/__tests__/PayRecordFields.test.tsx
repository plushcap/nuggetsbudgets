import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { MemoryRouter } from 'react-router-dom';
import { EmployerField, NoHouseholdPeopleNotice, PersonField } from '../PayRecordFields';

Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const show = (ui: React.ReactElement) =>
  render(
    <Theme>
      <MemoryRouter>{ui}</MemoryRouter>
    </Theme>,
  );

const refused = { type: 'too_small', message: 'Choose the employer.' };

describe('NoHouseholdPeopleNotice', () => {
  it('names the record and links to the household people', () => {
    show(<NoHouseholdPeopleNotice record="W-2" />);
    expect(screen.getByText('No household people yet')).toBeInTheDocument();
    expect(screen.getByText(/^A W-2 is a household person's\. Add the earners in/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings → Household people' })).toHaveAttribute('href', '/settings/household-people');
  });
});

describe('PersonField', () => {
  it('offers the people by name under its label, and passes on the uuid chosen', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    show(
      <PersonField
        id="pay-person"
        label="Person (the employee)"
        people={[
          { uuid: 'p-1', name: 'Robin' },
          { uuid: 'p-2', name: 'Sam' },
        ]}
        value=""
        onValueChange={onValueChange}
      />,
    );
    const select = screen.getByRole('combobox', { name: /^Person \(the employee\)/ });
    expect(select).toHaveTextContent('Choose a person');
    expect(select).not.toHaveAttribute('aria-invalid');
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Sam' }));
    expect(onValueChange).toHaveBeenCalledWith('p-2');
  });

  it('says what is wrong under it', () => {
    show(<PersonField id="pay-person" label="Person" people={[]} value="" onValueChange={() => {}} error={{ type: 'too_small', message: 'Choose whose it is.' }} />);
    expect(screen.getByRole('combobox', { name: /^Person/ })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Choose whose it is.')).toBeInTheDocument();
  });
});

describe('EmployerField', () => {
  it('marks an archived employer, and adds one from the button under it', async () => {
    const user = userEvent.setup();
    const onAddEmployer = vi.fn();
    const onValueChange = vi.fn();
    show(
      <EmployerField
        id="pay-employer"
        employers={[
          { uuid: 'e-1', name: 'Acme Corp', archived: false },
          { uuid: 'e-2', name: 'Old Co', archived: true },
        ]}
        value=""
        onValueChange={onValueChange}
        onAddEmployer={onAddEmployer}
        error={refused}
      />,
    );
    const select = screen.getByRole('combobox', { name: /^Employer/ });
    expect(select).toHaveTextContent('Choose an employer');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Choose the employer.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add employer' }));
    expect(onAddEmployer).toHaveBeenCalledTimes(1);
    await user.click(select);
    expect(await screen.findByRole('option', { name: 'Acme Corp' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Old Co (archived)' }));
    expect(onValueChange).toHaveBeenCalledWith('e-2');
  });

  it('asks for one when there are none', () => {
    show(<EmployerField id="pay-employer" employers={[]} value="" onValueChange={() => {}} onAddEmployer={() => {}} />);
    expect(screen.getByRole('combobox', { name: /^Employer/ })).toHaveTextContent('No employers yet: add one');
  });
});
