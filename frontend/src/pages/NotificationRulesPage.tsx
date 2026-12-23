import React, { useRef, useState } from 'react';
import { Controller, get, useFieldArray, useForm, useWatch, type Control } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link as RouterLink } from 'react-router-dom';
import { Button, Card, DropdownMenu, Flex, Heading, Link, Select, Switch, Text, TextField } from '@radix-ui/themes';
import FormSelectRoot from '../components/forms/FormSelectRoot';
import type { z } from 'zod';
import {
  NOTIFICATION_AUDIENCES,
  NOTIFICATION_SEND_BY,
  notificationRulesSchema,
  starterNotificationRules,
  type NotificationAudience,
  type NotificationSendBy,
  type Condition,
  type NotificationRuleKind,
  type NotificationRules,
} from '@nuggets/shared';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import { ConditionEditor } from '../components/notifications/ConditionEditor';
import { useAuth } from '../contexts/AuthContext';
import {
  useAddStarterNotificationRulesMutation,
  useNotificationRulesQuery,
  useSaveNotificationRulesMutation,
} from '../hooks/queries/settingsExtras';
import { logger } from '../utils/logger';
import { apiErrorMessage } from '../utils/errors';
import { fieldErrorProps } from '../components/forms/FieldError';
import PageContainer, { PageStack } from '../components/PageContainer';
import DetailLayout from '../components/DetailLayout';
import EmptyState from '../components/EmptyState';
import FormActions from '../components/FormActions';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import LoadError from '../components/LoadError';
import Notice from '../components/Notice';
import { CARD_PAD, SMALL_TEXT } from '../components/templateStyles';

/**
 * The ledger's notification rules: what
 * Nuggets tells the ledger's members about, and when. Any member can look;
 * ledger admins edit. Each person then picks, in My Profile, which rules reach
 * them by email and by phone.
 */

type RulesValues = z.input<typeof notificationRulesSchema>;
type RulesResult = z.output<typeof notificationRulesSchema>;
type RulesControl = Control<RulesValues, unknown, RulesResult>;

const kindIntro: Record<NotificationRuleKind, string> = {
  budget_item: 'When a budget item in the current period matches this — once per item each period:',
  transaction: 'When a transaction added in the last week matches this — once per transaction:',
  review_reminder: 'A reminder to each person with transactions assigned to them that need review, while this holds:',
  digest: 'A summary of the week: money in and out, budget items over budget, and what’s waiting for review.',
  bill: 'When a bill payment due matches this — once for each due date:',
  loan: 'When a loan matches this — once for each milestone, or at most once a month for each loan:',
};

const weekdays = [
  ['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'],
  ['5', 'Friday'], ['6', 'Saturday'], ['7', 'Sunday'],
] as const;

const hourFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
const hours = Array.from({ length: 24 }, (_, hour) => [String(hour), hourFormat.format(new Date(2026, 0, 1, hour))] as const);
const everyDaysChoices = [1, 2, 3, 5, 7, 14, 30].map((days) => [String(days), days === 1 ? 'Every day' : `Every ${days} days`] as const);
// Each list's values come from @nuggets/shared, so a choice can't drift from what the server checks.
const AUDIENCE_LABELS: Readonly<Record<NotificationAudience, string>> = {
  everyone: 'Everyone in this ledger',
  assignee: 'Only the person it’s assigned to',
};
const SEND_BY_LABELS: Readonly<Record<NotificationSendBy, string>> = {
  both: 'Email and phone',
  email: 'Email only',
  push: 'Phone & browser only',
};
const audiences = NOTIFICATION_AUDIENCES.map((value) => [value, AUDIENCE_LABELS[value]] as const);
const sendByChoices = NOTIFICATION_SEND_BY.map((value) => [value, SEND_BY_LABELS[value]] as const);

/**
 * A key for a rule added here, never one an earlier rule had: people's choices
 * and what was sent are kept by key, and a new rule mustn't inherit an old one's.
 */
function newKey(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** The first message in a branch of react-hook-form's errors, such as a condition's. */
function firstMessage(tree: unknown): string | undefined {
  if (typeof tree !== 'object' || tree === null) return undefined;
  if ('message' in tree && typeof tree.message === 'string' && tree.message) return tree.message;
  for (const [key, child] of Object.entries(tree)) {
    if (key === 'ref' || key === 'types') continue;
    const message = firstMessage(child);
    if (message) return message;
  }
  return undefined;
}

/** A field's name with its rule, for a screen reader: "Name for The week in review". */
const nameIn = (label: string, rule: string): string => `${label} for ${rule}`;

/** The most rules a ledger may have (the schema's limit). */
const MAX_RULES = 20;

/** What "Add rule" offers: each kind of rule, as a new rule of that kind starts. */
const newRules: readonly { kind: string; menu: string; make: () => RulesValues['rules'][number] }[] = [
  {
    kind: 'budget_item',
    menu: 'Budget item rule',
    make: () => ({ key: newKey('budget'), label: 'Most of a budget used', enabled: true, sendBy: 'both', kind: 'budget_item', when: { all: [{ fact: 'percent_used', gte: 90 }, { fact: 'budgeted', gt: 0 }] } }),
  },
  {
    kind: 'transaction',
    menu: 'Transaction rule',
    make: () => ({
      key: newKey('transaction'),
      label: 'A transaction that matches',
      enabled: true,
      sendBy: 'both',
      kind: 'transaction',
      audience: 'everyone',
      when: { all: [{ fact: 'type', is: 'expense' }, { fact: 'size', gte: 500 }] },
    }),
  },
  {
    kind: 'review_reminder',
    menu: 'Review reminder',
    make: () => ({ key: newKey('review'), label: 'Transactions waiting for review', enabled: true, sendBy: 'both', kind: 'review_reminder', when: { fact: 'unreviewed_count', gte: 10 }, everyDays: 3, hour: 9 }),
  },
  {
    kind: 'digest',
    menu: 'Weekly digest',
    make: () => ({ key: newKey('digest'), label: 'The week in review', enabled: true, sendBy: 'both', kind: 'digest', weekday: 7, hour: 18 }),
  },
  {
    kind: 'bill',
    menu: 'Bill rule',
    make: () => ({
      key: newKey('bill'),
      label: 'A bill due soon',
      enabled: true,
      sendBy: 'both',
      kind: 'bill',
      when: { all: [{ fact: 'paid', is: false }, { fact: 'skipped', is: false }, { fact: 'days_until_due', gte: 0 }, { fact: 'days_until_due', lte: 3 }] },
    }),
  },
  {
    kind: 'loan',
    menu: 'Loan rule',
    make: () => ({ key: newKey('loan'), label: 'A loan milestone', enabled: true, sendBy: 'both', kind: 'loan', when: { fact: 'new_milestone', gt: 0 } }),
  },
];

/**
 * A refused save's reason, and its problems with the field each names (validateBody's
 * `details`: `{ field: 'rules.1.when', message }`), as the API helpers leave them.
 */
function serverProblems(error: unknown): { message: string; issues: { field: string; message: string }[] } {
  const details = (error as { details?: unknown } | null)?.details;
  return {
    message: apiErrorMessage(error, 'The rules didn’t save. Try again.'),
    issues: Array.isArray(details)
      ? details.filter((d): d is { field: string; message: string } => typeof d?.field === 'string' && typeof d?.message === 'string')
      : [],
  };
}

const NotificationRulesPage: React.FC = () => {
  const rules = useNotificationRulesQuery({ meta: { suppressErrorToast: true } });

  if (rules.isError) {
    return (
      <LoadError
        title="Notifications didn’t load"
        message="The notification rules didn't load. Check the connection and try again."
        error={rules.error}
        onRetry={() => void rules.refetch()}
        retrying={rules.isFetching}
      />
    );
  }

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow="Settings · This ledger"
        title="Notifications"
        subtitle="What this ledger tells its members about, and when."
      />
      {rules.isPending ? <PageLoader /> : <RulesForm rules={rules.data} />}
    </PageContainer>
  );
};

function RulesForm({ rules }: { rules: NotificationRules }) {
  const { tenantRole, orgRole, isDeploymentAdmin } = useAuth();
  const readOnly = !(tenantRole === 'admin' || orgRole === 'admin' || isDeploymentAdmin);
  const save = useSaveNotificationRulesMutation();
  const starter = useAddStarterNotificationRulesMutation();
  const [message, setMessage] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [startedWith, setStartedWith] = useState(false);
  const { control, register, handleSubmit, reset, setError, formState } = useForm<RulesValues, unknown, RulesResult>({
    resolver: zodResolver(notificationRulesSchema),
    defaultValues: rules,
  });
  const list = useFieldArray({ control, name: 'rules' });
  const values = useWatch({ control, name: 'rules' });
  const form = useRef<HTMLFormElement>(null);

  const submit = handleSubmit(async (changed) => {
    setMessage(undefined);
    try {
      reset(await save.mutateAsync(changed));
      setSaved(true);
    } catch (error) {
      logger.error({ err: error }, 'Failed to save notification rules');
      const problems = serverProblems(error);
      let placed = false;
      for (const issue of problems.issues) {
        // A problem within one rule ("rules.1.when"), placed on that field.
        if (/^rules\.\d+\../.test(issue.field)) {
          setError(issue.field as `rules.${number}.label`, { message: issue.message });
          placed = true;
        }
      }
      if (!placed) setMessage(problems.message);
    }
  });

  const add = (rule: RulesValues['rules'][number]) => {
    setSaved(false);
    setStartedWith(false);
    list.append(rule);
  };

  /** Add the starter rules, saved at once (one request); each can then be changed or removed. */
  const addStarters = async () => {
    setMessage(undefined);
    try {
      reset(await starter.mutateAsync());
      setSaved(false);
      setStartedWith(true);
      // Focus goes to the first rule added, which took the button's place.
      window.setTimeout(() => form.current?.querySelector<HTMLElement>('[data-rule-heading]')?.focus());
    } catch (error) {
      logger.error({ err: error }, 'Failed to add the starter notification rules');
      setMessage(apiErrorMessage(error, 'The starter rules weren’t added. Try again.'));
    }
  };

  // The saved rules are empty (someone removed them all), and nothing has been added here since.
  const offerStarters = !readOnly && rules.rules.length === 0 && list.fields.length === 0 && !formState.isDirty;

  const atLimit = list.fields.length >= MAX_RULES;
  const listError = formState.errors.rules?.root?.message ?? formState.errors.rules?.message;

  return (
    <DetailLayout
      sideFirstOnPhone
      side={
        <Notice title="How this works">
          Each person picks their own channels (email, phone) in{' '}
          <Link asChild>
            <RouterLink to="/profile">Profile</RouterLink>
          </Link>
          . These rules decide what is worth telling anyone, and Send by sets the channels a rule may use.
          {readOnly && ' Only ledger admins can change the rules.'}
        </Notice>
      }
    >
      <form ref={form} onSubmit={(event) => void submit(event)} noValidate>
        <PageStack>
          {list.fields.length === 0 && !offerStarters && (
            <EmptyState title="No rules, so no notifications." {...(readOnly ? {} : { description: 'Add a rule to tell this ledger’s members about bills, budgets and transactions.' })} />
          )}
          {offerStarters && (
            <EmptyState
              title="No rules, so no notifications."
              description={
                <>
                  Start with three rules: {starterNotificationRules.map((rule) => rule.label.toLowerCase()).join('; ')}. You
                  can change or remove each afterwards, or add rules of your own.
                </>
              }
              action={
                <Button type="button" size="3" loading={starter.isPending} onClick={() => void addStarters()}>
                  Add these
                </Button>
              }
            />
          )}

          {list.fields.map((field, index) => {
            const rule = values[index];
            if (!rule) return null;
            const label = rule.label || `Rule ${index + 1}`;
            const headingId = `notification-rule-${index}`;
            const conditionError = firstMessage(get(formState.errors, `rules.${index}.when`));
            const labelError = formState.errors.rules?.[index]?.label?.message;
            return (
              <Card key={field.id} role="group" aria-labelledby={headingId} className={CARD_PAD}>
                <Flex direction="column" gap="4">
                  <Flex justify="between" align="center" gap="3" wrap="wrap">
                    <Heading as="h2" size="3" weight="bold" id={headingId} tabIndex={-1} data-rule-heading className="text-[length:calc(17px*var(--scaling))]">
                      {label}
                    </Heading>
                    <Flex align="center" gap="4" ml="auto">
                      <Controller
                        control={control}
                        name={`rules.${index}.enabled`}
                        render={({ field: enabled }) => (
                          <Text as="label" weight="medium" className={SMALL_TEXT}>
                            <Flex gap="2" align="center">
                              Send it
                              <Switch
                                size="2"
                                aria-label={nameIn('Send it', label)}
                                disabled={readOnly}
                                checked={enabled.value === true}
                                onCheckedChange={(checked) => enabled.onChange(checked === true)}
                              />
                            </Flex>
                          </Text>
                        )}
                      />
                      {!readOnly && (
                        <Button
                          type="button"
                          size="2"
                          variant="ghost"
                          color="gray"
                          aria-label={`Remove ${label}`}
                          onClick={() => {
                            setSaved(false);
                            list.remove(index);
                            // The button goes with its rule, so focus moves to the rule
                            // that takes its place, or to adding one.
                            window.setTimeout(() => {
                              const next = form.current?.querySelectorAll<HTMLElement>('[data-rule-heading]')[index]
                                ?? form.current?.querySelector<HTMLElement>('[data-add-rule]');
                              next?.focus();
                            });
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </Flex>
                  </Flex>

                  <FormSection>
                    <FormField label="Name" htmlFor={`${headingId}-label`} error={labelError}>
                      <TextField.Root
                        id={`${headingId}-label`}
                        size="3"
                        aria-label={nameIn('Name', label)}
                        readOnly={readOnly}
                        {...register(`rules.${index}.label`)}
                        {...fieldErrorProps(`${headingId}-label`, labelError)}
                      />
                    </FormField>
                    <ChoiceField control={control} name={`rules.${index}.sendBy`} id={`${headingId}-send-by`} label="Send by" rule={label} choices={sendByChoices} readOnly={readOnly} />
                    {rule.kind === 'transaction' && (
                      <ChoiceField control={control} name={`rules.${index}.audience`} id={`${headingId}-audience`} label="Who gets it" rule={label} choices={audiences} readOnly={readOnly} />
                    )}
                    {rule.kind === 'review_reminder' && (
                      <ChoiceField control={control} name={`rules.${index}.everyDays`} id={`${headingId}-every`} label="At most" rule={label} choices={everyDaysChoices} readOnly={readOnly} />
                    )}
                    {rule.kind === 'review_reminder' && (
                      <ChoiceField control={control} name={`rules.${index}.hour`} id={`${headingId}-hour`} label="Not before" hint={TIME_ZONE_HINT} rule={label} choices={hours} readOnly={readOnly} />
                    )}
                    {rule.kind === 'digest' && (
                      <ChoiceField control={control} name={`rules.${index}.weekday`} id={`${headingId}-weekday`} label="Day" rule={label} choices={weekdays} readOnly={readOnly} />
                    )}
                    {rule.kind === 'digest' && (
                      <ChoiceField control={control} name={`rules.${index}.hour`} id={`${headingId}-hour`} label="Time" hint={TIME_ZONE_HINT} rule={label} choices={hours} readOnly={readOnly} />
                    )}
                  </FormSection>

                  {rule.kind === 'digest' ? (
                    <Text as="p" color="gray" className={SMALL_TEXT}>
                      {kindIntro[rule.kind]}
                    </Text>
                  ) : (
                    <FormSection title="Sent when" description={kindIntro[rule.kind]} columns={1}>
                      <Flex direction="column" gap="2" minWidth="0">
                        <Controller
                          control={control}
                          name={`rules.${index}.when`}
                          render={({ field: when }) => (
                            <ConditionEditor
                              // The schema's input type for a recursive condition is wide;
                              // the form only holds conditions the editor made.
                              value={when.value as Condition}
                              onChange={(next) => {
                                setSaved(false);
                                when.onChange(next);
                              }}
                              kind={rule.kind as Exclude<NotificationRuleKind, 'digest'>}
                              label={`${label}, sent when`}
                              readOnly={readOnly}
                            />
                          )}
                        />
                        {conditionError && (
                          <Text size="2" color="red" role="alert">
                            {conditionError}
                          </Text>
                        )}
                      </Flex>
                    </FormSection>
                  )}
                </Flex>
              </Card>
            );
          })}

          {listError && (
            <Text size="2" color="red" role="alert">
              {listError}
            </Text>
          )}
          {message && (
            <Text size="2" color="red" role="alert">
              {message}
            </Text>
          )}

          {!readOnly && (
            <FormActions
              divider={false}
              start={
                <Text color="gray" role="status" className={SMALL_TEXT}>
                  {saved && !formState.isDirty
                    ? 'Saved.'
                    : startedWith && !formState.isDirty
                      ? 'Added and saved the starter rules.'
                      : atLimit
                        ? `A ledger can have up to ${MAX_RULES} rules.`
                        : ''}
                </Text>
              }
            >
              <DropdownMenu.Root>
                <DropdownMenu.Trigger disabled={atLimit}>
                  <Button type="button" size="3" variant="soft" color="gray" data-add-rule>
                    Add rule
                    <DropdownMenu.TriggerIcon />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Content align="end">
                  {newRules.map((choice) => (
                    <DropdownMenu.Item key={choice.kind} onSelect={() => add(choice.make())}>
                      {choice.menu}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Root>
              <Button type="submit" size="3" loading={save.isPending} disabled={!formState.isDirty}>
                Save the rules
              </Button>
            </FormActions>
          )}
        </PageStack>
      </form>
    </DetailLayout>
  );
}

const TIME_ZONE_HINT = 'In the application time zone.';

function ChoiceField({
  control,
  name,
  id,
  label,
  rule,
  hint,
  choices,
  readOnly,
}: {
  control: RulesControl;
  name: `rules.${number}.audience` | `rules.${number}.weekday` | `rules.${number}.hour` | `rules.${number}.everyDays` | `rules.${number}.sendBy`;
  /** The select's id. */
  id: string;
  label: string;
  /** The rule's name, said with the label to a screen reader ("Send by for A bill due soon"). */
  rule: string;
  hint?: string;
  choices: readonly (readonly [string, string])[];
  readOnly: boolean;
}) {
  return (
    <FormField label={label} htmlFor={id} {...(hint ? { hint } : {})}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => {
          const current = String(field.value);
          // A value set elsewhere (MCP, say) that isn't one of the choices stays shown.
          const shown = choices.some(([value]) => value === current) ? choices : [...choices, [current, current] as const];
          return (
            <FormSelectRoot size="3" value={current} onValueChange={field.onChange} disabled={readOnly}>
              <Select.Trigger id={id} aria-label={nameIn(hint ? `${label}, ${hint.replace(/\.$/, '').toLowerCase()}` : label, rule)} {...(hint ? { 'aria-describedby': fieldHintId(id) } : {})} />
              <Select.Content position="popper">
                {shown.map(([value, text]) => (
                  <Select.Item key={value} value={value}>{text}</Select.Item>
                ))}
              </Select.Content>
            </FormSelectRoot>
          );
        }}
      />
    </FormField>
  );
}

export default NotificationRulesPage;
