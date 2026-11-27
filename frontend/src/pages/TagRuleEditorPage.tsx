import React, { useEffect, useId, useMemo, useReducer, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'react-hot-toast';
import { Button, Callout, Flex, SegmentedControl, Text, TextField } from '@radix-ui/themes';
import {
  TAG_RULE_APPLIES_TO,
  TAG_RULE_MODES,
  TAG_RULE_PROBLEM_LABELS,
  tagRuleAppliesTo,
  tagRuleMode,
  tagRuleWriteSchema,
  type TagRuleTestInput,
} from '@nuggets/shared';
import {
  useAccountsQuery,
  useBudgetItemsQuery,
  useCategoriesQuery,
  useCreateTagRuleMutation,
  useMerchantsQuery,
  useTagRuleQuery,
  useTagRuleTestQuery,
  useTagsQuery,
  useUpdateTagRuleMutation,
} from '../hooks/queries';
import type { Tag } from '../services/api';
import type { TagRule } from '../services/api/tagRules';
import { createDefaultTagRuleForm, type TagRuleFormData } from '../types/forms';
import PageContainer from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import FormCard from '../components/FormCard';
import FormSection, { FormField, ToggleField, fieldHintId } from '../components/FormSection';
import FormActions from '../components/FormActions';
import SingleTagSelector from '../components/SingleTagSelector';
import CategoryPicker from '../components/CategoryPicker';
import { fieldErrorDescribedBy, fieldErrorProps } from '../components/forms/FieldError';
import { useBreadcrumb } from '../components/shell/pageChrome';
import ConditionTree from '../components/tagRules/ConditionTree';
import TagRulePreview from '../components/tagRules/TagRulePreview';
import CategoryRuleAssign from '../components/tagRules/CategoryRuleAssign';
import type { RuleChoices } from '../components/tagRules/ReferenceField';
import {
  checkDraft,
  draftFromConditions,
  draftReducer,
  draftToConditions,
  fieldsFor,
  leavesOutside,
  startingConditions,
  type DraftGroup,
} from '../components/tagRules/ruleDraft';
import {
  APPLIES_TO_HINTS,
  APPLIES_TO_LABELS,
  CATEGORY_CONDITION_NOTE,
  CATEGORY_FALLBACK,
  CATEGORY_MODE_HINTS,
  CATEGORY_ORDER_NOTE,
  CATEGORY_PERSON_WINS,
  MODE_HINTS,
  MODE_LABELS,
  ORDER_NOTE,
} from '../components/tagRules/ruleText';
import { ruleKindOf, rulePathsOf, type RuleKind } from '../components/tagRules/tagRulePaths';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { sameOriginPath } from '../utils/safeUrls';

/** How long the conditions rest before what they match is asked again. */
export const PREVIEW_DEBOUNCE_MS = 400;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `value`, once it has stayed the same (by its JSON) for `delay` ms. */
function useSettled<T>(value: T, delay: number): T {
  const text = JSON.stringify(value);
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled) return undefined;
    const timer = setTimeout(() => setSettled(text), delay);
    return () => clearTimeout(timer);
  }, [text, settled, delay]);
  return useMemo(() => JSON.parse(settled) as T, [settled]);
}

/** The report root a tag is under (its top-level tag, when that is one), from the ledger's tags. */
function reportRootOf(tagUuid: string | null, tags: readonly Tag[]): string | null {
  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  let tag = tags.find((t) => t.uuid === tagUuid);
  for (let hops = 0; tag && tag.parent_id !== null && hops < 10; hops += 1) tag = byId.get(tag.parent_id);
  return tag?.is_report_root ? tag.name : null;
}

interface EditorProps {
  /** What the rule gives: a tag, or (a category rule) a category. */
  kind: RuleKind;
  /** The rule being edited; null for a new one. */
  rule: TagRule | null;
  /** A new rule's start, from the address (`?budget_item=`, `?merchant=`). */
  start: { field: 'budget_item' | 'merchant'; uuid: string } | null;
  /** Where Cancel and a save go. */
  back: string;
}

/**
 * The editor: the rule's own fields, its conditions, and what they match now beside them. A
 * category rule gives a category (a category picker where a tag rule has its tag) and applies to
 * transactions only; a saved one's matches in other categories can be reviewed and put in it.
 */
const TagRuleEditor: React.FC<EditorProps> = ({ kind, rule, start, back }) => {
  const isCategory = kind === 'category';
  const navigate = useNavigate();
  const idPrefix = useId();
  const id = (name: string) => `${idPrefix}-${name}`;
  const { data: tags = EMPTY_LIST } = useTagsQuery();
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true, { closed: true });
  const { data: merchants = EMPTY_LIST } = useMerchantsQuery({ lite: true });
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const { data: categories = EMPTY_LIST } = useCategoriesQuery();
  const choices = useMemo<RuleChoices>(() => ({ accounts, merchants, budgetItems, categories }), [accounts, merchants, budgetItems, categories]);
  const create = useCreateTagRuleMutation();
  const update = useUpdateTagRuleMutation();
  const saving = create.isPending || update.isPending;

  const form = useForm<TagRuleFormData>({
    defaultValues: rule
      ? {
          name: rule.name,
          tag_uuid: rule.tag?.uuid ?? null,
          category_uuid: rule.category?.uuid ?? null,
          applies_to: rule.applies_to,
          mode: rule.mode,
          is_active: rule.is_active,
        }
      : createDefaultTagRuleForm(
          start?.field === 'budget_item' && !isCategory ? tagRuleAppliesTo.enum.budget_items : tagRuleAppliesTo.enum.transactions,
        ),
  });
  const { control, register, handleSubmit, setError, clearErrors, formState: { errors } } = form;
  // A category rule applies to transactions, whatever was stored.
  const watchedAppliesTo = useWatch({ control, name: 'applies_to' });
  const appliesTo = isCategory ? tagRuleAppliesTo.enum.transactions : watchedAppliesTo;
  const mode = useWatch({ control, name: 'mode' });
  const tagUuid = useWatch({ control, name: 'tag_uuid' });
  const categoryUuid = useWatch({ control, name: 'category_uuid' });
  const chosenCategory = categories.find((category) => category.uuid === categoryUuid) ?? null;

  const [root, dispatch] = useReducer(draftReducer, null, (): DraftGroup => (rule ? draftFromConditions(rule.conditions) : startingConditions(start)));
  const [tried, setTried] = useState(false);
  const check = useMemo(() => checkDraft(root, appliesTo), [root, appliesTo]);
  const outside = useMemo(() => leavesOutside(root, appliesTo), [root, appliesTo]);

  // What the conditions match now: asked once they rest, while the server would take them.
  const settledTest = useSettled<TagRuleTestInput | null>(check.test, PREVIEW_DEBOUNCE_MS);
  const preview = useTagRuleTestQuery(settledTest, { meta: { suppressErrorToast: true } });
  const waiting = check.test !== null && JSON.stringify(check.test) !== JSON.stringify(settledTest);
  const firstProblem = check.tree ?? [...check.nodes.values()][0] ?? null;
  const blocked =
    check.test !== null
      ? null
      : root.conditions.length === 0
        ? 'Add a condition to see what it matches.'
        : `Finish the conditions to see what they match: ${firstProblem?.message ?? 'one isn’t finished'}.`;

  // A saved category rule's matches in other categories are reviewed as the rule is saved.
  const savedConditions = useMemo(() => (rule ? JSON.stringify(draftToConditions(draftFromConditions(rule.conditions))) : null), [rule]);
  const unsaved = rule !== null && (JSON.stringify(draftToConditions(root)) !== savedConditions || categoryUuid !== (rule.category?.uuid ?? null));
  const assignBlocked = rule?.problem
    ? 'Fix what was deleted and save the rule first.'
    : unsaved
      ? 'Save your changes first: this looks at the saved rule.'
      : null;

  const reportRoot = isCategory ? null : rule?.tag && tagUuid === rule.tag.uuid ? (rule.tag.report_root?.name ?? null) : reportRootOf(tagUuid, tags);
  const selectedTag = tags.find((tag) => tag.uuid === tagUuid) ?? null;

  const onSubmit = handleSubmit(async (values) => {
    setTried(true);
    clearErrors();
    // The rule gives one thing: its tag, or a category rule's category.
    const target = isCategory ? { category_uuid: values.category_uuid } : { tag_uuid: values.tag_uuid };
    const parsed = tagRuleWriteSchema.safeParse({
      name: values.name,
      ...target,
      applies_to: appliesTo,
      mode: values.mode,
      is_active: values.is_active,
      conditions: draftToConditions(root),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'name') setError('name', { message: issue.message }, { shouldFocus: true });
        if (issue.path[0] === 'tag_uuid' || issue.path[0] === 'category_uuid') {
          if (isCategory) setError('category_uuid', { message: 'Choose the category the rule gives' });
          else setError('tag_uuid', { message: 'Choose the tag the rule gives' });
        }
      }
    }
    if (!parsed.success || check.test === null) {
      toast.error('The rule can’t be saved yet: see what is marked.');
      return;
    }
    try {
      const saved = rule ? await update.mutateAsync({ uuid: rule.uuid, rule: parsed.data }) : await create.mutateAsync(parsed.data);
      toast.success(rule ? `Saved “${saved.name}”` : `Added “${saved.name}”`);
      navigate(back);
    } catch (error) {
      toast.error(apiErrorMessage(error, 'Could not save the rule'));
    }
  });

  return (
    <>
      {rule?.problem && (
        <Callout.Root color="red" mb="4">
          <Callout.Text>
            {TAG_RULE_PROBLEM_LABELS[rule.problem]} Remove what was deleted (or choose another), turn it on, and save.
          </Callout.Text>
        </Callout.Root>
      )}
      <DetailLayout
        side={
          <>
            <TagRulePreview
              appliesTo={appliesTo}
              result={settledTest ? preview.data : undefined}
              loading={waiting || preview.isFetching}
              error={preview.error}
              blocked={blocked}
            />
            {isCategory && rule?.category && <CategoryRuleAssign ruleUuid={rule.uuid} categoryPath={rule.category.path} ruleActive={rule.is_active} blocked={assignBlocked} />}
          </>
        }
      >
        <FormCard onSubmit={(event) => void onSubmit(event)}>
          <FormSection title="The rule">
            <FormField label="Name" htmlFor={id('name')} required error={errors.name?.message}>
              <TextField.Root id={id('name')} size="3" autoComplete="off" maxLength={100} {...register('name')} {...fieldErrorProps(id('name'), errors.name)} />
            </FormField>

            {isCategory ? (
              <FormField
                label="Category"
                htmlFor={id('category')}
                labelId={id('category-label')}
                required
                hint="The category it gives the transactions that match."
              >
                {/* The picker says what is missing under itself. */}
                <CategoryPicker
                  id={id('category')}
                  aria-labelledby={id('category-label')}
                  aria-describedby={fieldHintId(id('category'))}
                  categories={categories}
                  value={chosenCategory?.id ?? null}
                  onChange={(categoryId) => {
                    const category = categories.find((each) => each.id === categoryId);
                    form.setValue('category_uuid', category?.uuid ?? null, { shouldDirty: true });
                    if (category) clearErrors('category_uuid');
                  }}
                  allowNone={false}
                  placeholder="Choose a category"
                  error={errors.category_uuid?.message}
                />
              </FormField>
            ) : (
              <FormField
                label="Tag"
                htmlFor={id('tag')}
                labelId={id('tag-label')}
                required
                error={errors.tag_uuid?.message}
                {...(reportRoot ? { hint: `In the report root ${reportRoot}: the order of the rules counts.` } : {})}
              >
                <SingleTagSelector
                  aria-labelledby={id('tag-label')}
                  aria-describedby={fieldErrorDescribedBy(id('tag'), errors.tag_uuid, reportRoot ? fieldHintId(id('tag')) : undefined)}
                  selectedTag={selectedTag}
                  onChange={(tag) => {
                    form.setValue('tag_uuid', tag?.uuid ?? null, { shouldDirty: true });
                    if (tag) clearErrors('tag_uuid');
                  }}
                  tags={tags}
                  placeholder="Choose a tag"
                />
              </FormField>
            )}

            {!isCategory && (
              <FormField label="Tags" htmlFor={id('applies-to')} labelId={id('applies-to-label')} hint={APPLIES_TO_HINTS[appliesTo]} span="full">
                <Controller
                  control={control}
                  name="applies_to"
                  render={({ field }) => (
                    <SegmentedControl.Root
                      id={id('applies-to')}
                      size="3"
                      value={field.value}
                      onValueChange={(value) => field.onChange(tagRuleAppliesTo.parse(value))}
                      aria-labelledby={id('applies-to-label')}
                      aria-describedby={fieldHintId(id('applies-to'))}
                    >
                      {TAG_RULE_APPLIES_TO.map((kind) => (
                        <SegmentedControl.Item key={kind} value={kind}>
                          {APPLIES_TO_LABELS[kind]}
                        </SegmentedControl.Item>
                      ))}
                    </SegmentedControl.Root>
                  )}
                />
              </FormField>
            )}

            <FormField label="Mode" htmlFor={id('mode')} labelId={id('mode-label')} hint={(isCategory ? CATEGORY_MODE_HINTS : MODE_HINTS)[mode]} span="full">
              <Controller
                control={control}
                name="mode"
                render={({ field }) => (
                  <SegmentedControl.Root
                    id={id('mode')}
                    size="3"
                    value={field.value}
                    onValueChange={(value) => field.onChange(tagRuleMode.parse(value))}
                    aria-labelledby={id('mode-label')}
                    aria-describedby={fieldHintId(id('mode'))}
                  >
                    {TAG_RULE_MODES.map((each) => (
                      <SegmentedControl.Item key={each} value={each}>
                        {MODE_LABELS[each]}
                      </SegmentedControl.Item>
                    ))}
                  </SegmentedControl.Root>
                )}
              />
            </FormField>

            <Controller
              control={control}
              name="is_active"
              render={({ field }) => (
                <ToggleField
                  id={id('active')}
                  label="On"
                  hint={isCategory ? 'A rule that is off gives no category: a two-way rule’s transactions go to the next matching rule’s, or their budget item’s.' : 'A rule that is off tags nothing: a two-way rule’s tags come off.'}
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              )}
            />

            {isCategory ? (
              <Flex gridColumn="1 / -1" direction="column" gap="1">
                {[CATEGORY_ORDER_NOTE, CATEGORY_PERSON_WINS, CATEGORY_FALLBACK, CATEGORY_CONDITION_NOTE].map((line) => (
                  <Text key={line} as="p" size="1" color="gray">
                    {line}
                  </Text>
                ))}
              </Flex>
            ) : (
              reportRoot && (
                <Flex gridColumn="1 / -1">
                  <Text as="p" size="1" color="gray">
                    {ORDER_NOTE}
                  </Text>
                </Flex>
              )
            )}
          </FormSection>

          <FormSection title="Conditions" columns={1}>
            {outside.length > 0 && (
              <Callout.Root color="amber" size="1">
                <Callout.Text>
                  A rule for budget items compares only budget items and categories: {outside.length === 1 ? 'one condition' : `${outside.length} conditions`} here
                  can’t be used.{' '}
                  <Button type="button" size="1" variant="soft" color="amber" onClick={() => dispatch({ type: 'keepFields', keep: fieldsFor(appliesTo) })}>
                    {outside.length === 1 ? 'Remove it' : 'Remove them'}
                  </Button>
                </Callout.Text>
              </Callout.Root>
            )}
            <ConditionTree root={root} appliesTo={appliesTo} choices={choices} check={check} showIncomplete={tried} dispatch={dispatch} />
          </FormSection>

          <FormActions>
            <Button asChild size="3" variant="soft" color="gray">
              <Link to={back}>Cancel</Link>
            </Button>
            <Button size="3" type="submit" disabled={saving} loading={saving}>
              {rule ? 'Save' : 'Add rule'}
            </Button>
          </FormActions>
        </FormCard>
      </DetailLayout>
    </>
  );
};

/**
 * A tag rule's editor (`/settings/tag-rules/add`, `/settings/tag-rules/:uuid/edit`): its name, tag,
 * what it tags, its mode, on or off, and its conditions, with what they match now beside them. A
 * new rule may start from a row (`?budget_item=<uuid>`: a budget items rule naming it;
 * `?merchant=<uuid>`), and `?returnTo=` names the page to go back to. With `kind` 'category'
 * (Settings → Category rules) it edits a category rule: a category in place of the tag, and
 * transactions only (`?budget_item=` starts a transactions rule naming the item).
 */
const TagRuleEditorPage: React.FC<{ kind?: RuleKind }> = ({ kind: pageKind = 'tag' }) => {
  const { uuid } = useParams<{ uuid: string }>();
  const [searchParams] = useSearchParams();
  const ruleQuery = useTagRuleQuery(uuid, { meta: { suppressErrorToast: true } });
  // A saved rule is edited as what it gives, whichever page's address opened it.
  const kind = uuid && ruleQuery.data ? ruleKindOf(ruleQuery.data) : pageKind;
  const paths = rulePathsOf(kind);
  const back = sameOriginPath(searchParams.get('returnTo')) ?? paths.list;
  const kindName = kind === 'category' ? 'Category rules' : 'Tag rules';

  const start = useMemo<EditorProps['start']>(() => {
    const item = searchParams.get('budget_item');
    if (item && UUID.test(item)) return { field: 'budget_item', uuid: item };
    const merchant = searchParams.get('merchant');
    if (merchant && UUID.test(merchant)) return { field: 'merchant', uuid: merchant };
    return null;
  }, [searchParams]);

  const rule = uuid ? (ruleQuery.data ?? null) : null;
  useBreadcrumb([], uuid ? (rule ? rule.name : 'Edit rule') : 'Add rule');

  const header = (title: string) => <SettingsPageHeader eyebrow={`Settings · ${kindName}`} title={title} backPath={back} />;

  // A rule on screen stays while a refetch of it fails: the draft isn't lost.
  if (uuid && !ruleQuery.data && ruleQuery.isLoading) {
    return (
      <PageContainer width="editor">
        <PageLoader label="Loading the rule…" />
      </PageContainer>
    );
  }

  if (uuid && !ruleQuery.data && ruleQuery.isError) {
    return (
      <PageContainer width="editor">
        {errorStatus(ruleQuery.error) === 404 ? (
          <>
            {header('Rule not found')}
            <EmptyState
              title="Rule not found"
              description="It may have been deleted, or the link is wrong."
              action={
                <Button asChild variant="soft" color="gray">
                  <Link to={paths.list}>Back to {kindName.toLowerCase()}</Link>
                </Button>
              }
            />
          </>
        ) : (
          <LoadError title="Edit rule" message="The rule didn’t load." error={ruleQuery.error} onRetry={() => void ruleQuery.refetch()} retrying={ruleQuery.isRefetching} />
        )}
      </PageContainer>
    );
  }

  return (
    <PageContainer width="editor">
      {header(rule ? `Edit ${rule.name}` : kind === 'category' ? 'Add category rule' : 'Add tag rule')}
      <TagRuleEditor key={`${kind}-${rule?.uuid ?? 'new'}`} kind={kind} rule={rule} start={start} back={back} />
    </PageContainer>
  );
};

export default TagRuleEditorPage;
