import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import { describePasswordPolicy, passwordProblem, type PasswordPolicy } from '@nuggets/shared';
import { Dot } from './StatusDot';
import { TONE_TEXT } from './displayTones';

interface PasswordPolicyHintProps {
  /** The server's policy (`usePasswordPolicy()`). */
  policy: PasswordPolicy;
  /** What is in the new-password field now. */
  password: string;
  /** The account's email address, which a password may not contain. */
  email?: string | null;
  /**
   * Leave the unmet rule out (the field's own error already says it, after a refused submit);
   * the line still turns green once the password passes.
   */
  quietProblem?: boolean;
}

/**
 * The hint under a new-password field (a `FormField`'s `hint`): the policy in one sentence,
 * and, from the first character typed, where the password stands against it: the first rule
 * it doesn't meet yet, or that it meets them. The check is `passwordProblem`, the one the
 * form runs on submit and the server runs again, so the line never disagrees with either.
 */
const PasswordPolicyHint: React.FC<PasswordPolicyHintProps> = ({ policy, password, email = null, quietProblem = false }) => {
  const problem = password ? passwordProblem(password, policy, { email }) : null;
  const verdict = !password
    ? null
    : problem
      ? quietProblem
        ? null
        : ({ tone: 'amber', text: problem } as const)
      : ({ tone: 'green', text: 'Meets these rules.' } as const);
  return (
    <>
      {describePasswordPolicy(policy)}
      {verdict && (
        <Flex as="span" align="start" gap="6px" mt="1" data-verdict={verdict.tone}>
          {/* The dot sits mid-line beside the first line, however far the sentence wraps. */}
          <Flex as="span" align="center" flexShrink="0" height="var(--line-height-1)">
            <Dot tone={verdict.tone} />
          </Flex>
          <Text as="span" weight="medium" className={TONE_TEXT[verdict.tone]}>
            {verdict.text}
          </Text>
        </Flex>
      )}
    </>
  );
};

export default PasswordPolicyHint;
