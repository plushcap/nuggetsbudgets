import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { describePasswordPolicy, passwordProblem, type PasswordPolicy } from '@nuggets/shared';
import PasswordPolicyHint from '../PasswordPolicyHint';

const POLICY: PasswordPolicy = { minLength: 12, maxBytes: 72, requireComplexity: false };

const renderHint = (props: Partial<React.ComponentProps<typeof PasswordPolicyHint>> & { password: string }) =>
  render(
    <Theme>
      <p data-testid="hint">
        <PasswordPolicyHint policy={POLICY} {...props} />
      </p>
    </Theme>,
  );

const verdict = () => screen.getByTestId('hint').querySelector('[data-verdict]');

describe('PasswordPolicyHint', () => {
  it('is the policy in one sentence, and nothing more, until something is typed', () => {
    renderHint({ password: '' });
    expect(screen.getByTestId('hint')).toHaveTextContent(describePasswordPolicy(POLICY));
    expect(verdict()).toBeNull();
  });

  it("names the first rule the password doesn't meet yet, in the words the form and the server use", () => {
    renderHint({ password: 'too short' });
    expect(verdict()).toHaveAttribute('data-verdict', 'amber');
    expect(verdict()).toHaveTextContent(passwordProblem('too short', POLICY) ?? 'no problem');
    // The policy stays above it.
    expect(screen.getByTestId('hint')).toHaveTextContent(describePasswordPolicy(POLICY));
  });

  it('says so once the password meets the rules', () => {
    renderHint({ password: 'correct horse battery staple' });
    expect(verdict()).toHaveAttribute('data-verdict', 'green');
    expect(verdict()).toHaveTextContent('Meets these rules.');
  });

  it("checks against the account's email address", () => {
    renderHint({ password: 'ada.lovelace and more', email: 'ada.lovelace@example.com' });
    expect(verdict()).toHaveAttribute('data-verdict', 'amber');
    expect(verdict()).toHaveTextContent('Password must not contain your email address');
  });

  it("follows the server's policy, not a default", () => {
    render(
      <Theme>
        <p data-testid="hint">
          <PasswordPolicyHint policy={{ ...POLICY, minLength: 20 }} password="sixteen chars ok!" />
        </p>
      </Theme>,
    );
    expect(verdict()).toHaveTextContent('Password must be at least 20 characters long');
  });

  it('leaves the unmet rule to the field’s own error when asked, and still confirms a password that passes', () => {
    const { unmount } = renderHint({ password: 'too short', quietProblem: true });
    expect(verdict()).toBeNull();
    unmount();
    renderHint({ password: 'correct horse battery staple', quietProblem: true });
    expect(verdict()).toHaveAttribute('data-verdict', 'green');
  });
});
