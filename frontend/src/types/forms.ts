/**
 * Shared form-shape types + default-value factories.
 *
 * These are the generics and `defaultValues` for the pages' react-hook-form
 * `useForm(...)` calls. They derive from the API entity types and exclude
 * database-generated fields (id, uuid, user_id, created_at, updated_at).
 *
 * Validation is NOT done here: each form's `zodResolver` uses the shared
 * schemas in `@nuggets/shared`.
 */

import type { AdminUser, Patch, Transaction } from '../services/api';
import type {
  TransactionType,
  TransactionStatus,
  TransactionReviewStatus,
  CostBasisMethod,
  CorporateActionType,
  FeeType,
  TagReportFlowMeasure,
  TagRuleAppliesTo,
  TagRuleMode,
  BudgetItemAmountField,
  BudgetItemRequest,
  BackupKeyKind,
  CashFlowDirection,
  CashFlowEndKind,
  CashFlowFrequency,
  CashFlowKind,
  CashFlowStartKind,
  EmployerContributionTreatment,
  EmployerResponse,
  HouseholdRelationship,
  HouseholdSex,
  InflationClass,
  MilestoneKind,
  SpendingMilestoneKind,
  ModelTaxTreatment,
  PaycheckCountsAs,
  PaycheckEffect,
  PaycheckTaxTreatment,
  TaxTreatment,
  W2AmountBox,
  W2Box12Code,
  W2Box13Flag,
  RetirementPlanSettings,
  RetirementReturnSetId,
  RetirementSpendingCurve,
  RetirementWithdrawalOrder,
  RetirementTaxMode,
  SpendingAmountBasis,
  SpendingFate,
  TaxFilingDetail,
  TaxForm,
  TaxFormStatus,
  TaxJurisdiction,
  TaxLine,
  TaxPaymentKind,
  TaxReturnStatus,
} from '@nuggets/shared';
import { TAX_LINES } from '@nuggets/shared';
import { todayLocal } from '../utils/dateUtils';

// ====================================================================
// BASE FORM TYPES
// ====================================================================

/**
 * Generic form data type - excludes DB-generated fields. Use this as a base for an entity's
 * form type. Each field may be left out, `undefined` or `null` (none), as the API's request
 * schemas take them: under `exactOptionalPropertyTypes`, `Partial<T>` took
 * neither unless `T` did, so a form couldn't clear a field its entity's type had as `string`.
 */
type FormData<T> = Patch<Omit<T, 'id' | 'uuid' | 'user_id' | 'created_at' | 'updated_at'>>;

// ====================================================================
// BUDGET ITEM FORMS
// ====================================================================

/**
 * Base type for all budget item forms: the fields a budget item request writes
 * (BudgetItemRequest: each may be left out, `undefined`, and set to `null` where the item may
 * have none), its amounts as the numbers the amount inputs hold (NaN for one that can't be read,
 * which the request leaves out).
 */
export type BudgetItemFormData = {
  [K in keyof BudgetItemRequest]?: K extends BudgetItemAmountField ? number | null | undefined : BudgetItemRequest[K];
};

/**
 * Income form types + defaults now live with the shared field component:
 * components/forms/IncomeFormFields.tsx.
 */

/**
 * Expense form types + defaults now live with the shared field component:
 * components/forms/ExpenseFormFields.tsx.
 */

/**
 * Bill form types + defaults now live with the shared field component:
 * components/forms/BillFormFields.tsx.
 */

// ====================================================================
// ACCOUNT FORMS
// ====================================================================
// Account form types + defaults now live with the shared field component:
// components/forms/AccountFormFields.tsx.

// ====================================================================
// USER FORMS
// ====================================================================

/**
 * User form data - base type for user operations
 */
export type UserFormData = FormData<AdminUser>;

/**
 * User creation form - includes password field (not in User type)
 */
export interface CreateUserFormData extends UserFormData {
  email: string; // Required
  password: string; // Only for creation
  first_name: string; // Required
  last_name: string; // Required
}

/**
 * Creates default values for user creation form
 */
export const createDefaultUserForm = (): CreateUserFormData => ({
  email: '',
  password: '',
  first_name: '',
  last_name: '',
});

/**
 * =============================================================================
 * BUDGET PERIOD FORM TYPES
 * =============================================================================
 */

/**
 * Budget period creation form - minimal fields for creating new period
 */
export interface CreateBudgetPeriodFormData {
  year: number;
  month: number; // 1-12
}

/**
 * Creates default values for budget period creation form
 */
export const createDefaultBudgetPeriodForm = (): CreateBudgetPeriodFormData => ({
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1, // JavaScript months are 0-based
});

/**
 * =============================================================================
 * EDIT USER FORM TYPES (User Profile Editing)
 * =============================================================================
 */

/**
 * A deployment admin's edit of an account - the account (AdminUser) with a file upload field
 */
export interface EditUserFormData extends AdminUser {
  profile_image_file: File | null; // File object for upload (null = no change)
}

/**
 * Password change form - separate from user profile editing
 */
export interface PasswordChangeFormData {
  newPassword: string;
  confirmPassword: string;
}

/**
 * Creates default values for password change form
 */
export const createDefaultPasswordChangeForm = (): PasswordChangeFormData => ({
  newPassword: '',
  confirmPassword: '',
});

/**
 * =============================================================================
 * MERCHANT FORM TYPES
 * =============================================================================
 *
 * Merchant create/edit form types + defaults now live with the shared field
 * component: `components/forms/MerchantFormFields.tsx`. The merchant matching
 * rule form types remain below.
 */

/**
 * Institution form types + defaults now live with the shared field component:
 * `components/forms/InstitutionFormFields.tsx`.
 */

/**
 * Goal form types + defaults now live with the shared field component:
 * `components/forms/GoalFormFields.tsx`.
 */

/**
 * =============================================================================
 * TRANSACTION FORM TYPES
 * =============================================================================
 */

/**
 * Base transaction form data - derived from Transaction API type
 */
type TransactionFormData = Omit<Transaction, 'id' | 'uuid' | 'user_id' | 'created_at' | 'updated_at' | 'running_account_balance' | 'account_name' | 'account_uuid' | 'account_class' | 'budget_item_name' | 'budget_item_uuid' | 'budget_period_item_name' | 'budget_period_name' | 'merchant_name' | 'assigned_user'>;

/**
 * Add Transaction (AddTransactionPage, react-hook-form; validated by
 * `addTransactionFormSchema` there). The account comes from the route. The type,
 * status and review status are the database's values (`@nuggets/shared`): lowercase.
 */
export interface CreateTransactionFormData {
  merchant_name: string; // For merchant autocomplete/creation
  merchant_id: number | null;
  /** null until an amount is entered. */
  amount: number | null;
  transaction_date: string;
  type: TransactionType;
  status: TransactionStatus;
  review_status: TransactionReviewStatus;
  description: string;
  budget_item_id: number | null;
  budget_period_id: number | null;
}

/**
 * Creates default values for transaction creation form. The status was 'Pending',
 * which the database refuses (it takes 'pending'), so a transaction saved without
 * touching the Status select failed with a server error.
 */
export const createDefaultTransactionForm = (): CreateTransactionFormData => ({
  merchant_name: '',
  merchant_id: null,
  amount: null,
  description: '',
  transaction_date: todayLocal(),
  type: 'expense',
  status: 'pending',
  review_status: 'needs review',
  budget_item_id: null,
  budget_period_id: null,
});

/**
 * Transaction editing form - for editing existing transactions. The type, status and
 * review status are the database's values, as the create form's are: Save Changes sends
 * the form as it is, and the server refuses a label ('Cleared').
 */
export interface EditTransactionFormData extends Omit<TransactionFormData, 'merchant_name' | 'amount' | 'transaction_date' | 'type' | 'status' | 'review_status' | 'account_id' | 'description' | 'budget_item_id' | 'merchant_id' | 'budget_period_id' | 'notes' | 'assigned_to' | 'external_transaction_id' | 'external_link'> {
  merchant_name?: string; // Optional for editing (may already have merchant)
  amount: number;
  transaction_date: string;
  // The stored value, which a transaction may keep from before today's lists.
  type: Transaction['type'];
  status: Transaction['status'];
  review_status: Transaction['review_status'];
  account_id: number;
  description?: string;
  budget_item_id?: number | null;
  merchant_id?: number | null;
  budget_period_id?: number | null;
  notes?: string;
  assigned_to?: number | null;
  external_transaction_id?: string;
  external_link?: string;
}

/**
 * Category form types + defaults now live with the shared field component:
 * `components/forms/CategoryFormFields.tsx`.
 */

/**
 * =============================================================================
 * MERCHANT RULE FORM TYPES
 * =============================================================================
 */

/**
 * Merchant rule creation/editing form - for merchant matching rules
 */
export interface MerchantRuleFormData {
  method: 'exact' | 'contains' | 'starts_with' | 'ends_with' | 'regex';
  matching_text: string;
}

/**
 * Creates default values for merchant rule form
 */
export const createDefaultMerchantRuleForm = (): MerchantRuleFormData => ({
  method: 'contains',
  matching_text: '',
});

/**
 * =============================================================================
 * BUDGET MATCHING RULE FORM TYPES
 * =============================================================================
 *
 * Budget matching rule form types + defaults now live with the shared field
 * component: `components/forms/BudgetMatchingRuleFormFields.tsx`.
 */

/**
 * =============================================================================
 * MEMBERSHIP FORM TYPES
 * =============================================================================
 */

/** Invite someone to an organization (InviteMemberDialog); validated by `createInvitationSchema`. */
export interface InviteMemberFormData {
  email: string;
  isAdmin: boolean;
}

export const createDefaultInviteMemberForm = (): InviteMemberFormData => ({
  email: '',
  isAdmin: false,
});

/** Add a member of the ledger's organization to the ledger (AddLedgerMemberForm). */
export interface AddLedgerMemberFormData {
  /** The chosen organization member's user uuid; null for no selection. */
  userUuid: string | null;
  isAdmin: boolean;
}

export const createDefaultAddLedgerMemberForm = (): AddLedgerMemberFormData => ({
  userUuid: null,
  isAdmin: false,
});

/**
 * =============================================================================
 * INVESTMENT EVENT FORM TYPES
 * =============================================================================
 *
 * The six investment event pages share one form, `components/investments/InvestmentEventForm`,
 * each with its own field config (`components/investments/investmentEventConfigs.tsx`), which
 * checks a submit against the event's `@nuggets/shared` request schema. A share count or
 * ratio is text, sent as typed (the API reads it exactly); an amount is CurrencyInput's
 * number, null while empty; an optional amount (fees) is 0 when empty and NaN when its text
 * can't be read (forms/optionalAmount.ts).
 */

/** Record buy (`buyEventSchema`). */
export interface BuyEventFormData {
  account_uuid: string;
  security_uuid: string;
  event_date: string;
  shares: string;
  price_per_share: number | null;
  /** Optional: 0 when empty, NaN when unreadable. */
  fees: number;
  /** The shares and price are already adjusted for the splits recorded after its date. */
  adjusted_for_splits: boolean;
}

export const createDefaultBuyEventForm = (): BuyEventFormData => ({
  account_uuid: '',
  security_uuid: '',
  event_date: todayLocal(),
  shares: '',
  price_per_share: null,
  fees: 0,
  adjusted_for_splits: false,
});

/** Record sell (`sellEventSchema`): a buy's fields, the method, and each open lot's shares for a specific-lots sale. */
export interface SellEventFormData extends BuyEventFormData {
  method: CostBasisMethod;
  /** By lot uuid: the shares sold from it, as typed ('' or absent for none). */
  lot_shares: Record<string, string>;
}

export const createDefaultSellEventForm = (): SellEventFormData => ({
  ...createDefaultBuyEventForm(),
  method: 'fifo',
  lot_shares: {},
});

/** Record dividend (`dividendEventSchema`). */
export interface DividendEventFormData {
  account_uuid: string;
  security_uuid: string;
  event_date: string;
  total_amount: number | null;
  is_qualified: boolean;
  reinvest: boolean;
  /** The reinvestment price, sent only when reinvested. */
  price_per_share: number | null;
  /** The reinvestment price is already adjusted for the splits recorded after it; sent only when reinvested. */
  adjusted_for_splits: boolean;
}

export const createDefaultDividendEventForm = (): DividendEventFormData => ({
  account_uuid: '',
  security_uuid: '',
  event_date: todayLocal(),
  total_amount: null,
  is_qualified: true,
  reinvest: false,
  price_per_share: null,
  adjusted_for_splits: false,
});

/** The fee form's Security choice for a fee on the account as a whole. */
export const ACCOUNT_LEVEL_FEE = 'none';

/** Record fee (`feeEventSchema`). */
export interface FeeEventFormData {
  account_uuid: string;
  /** A security's uuid, or ACCOUNT_LEVEL_FEE. */
  security_uuid: string;
  fee_type: FeeType;
  amount: number | null;
  event_date: string;
  description: string;
}

export const createDefaultFeeEventForm = (): FeeEventFormData => ({
  account_uuid: '',
  security_uuid: ACCOUNT_LEVEL_FEE,
  fee_type: 'advisory',
  amount: null,
  event_date: todayLocal(),
  description: '',
});

/**
 * A corporate action (`splitActionSchema`, `returnOfCapitalSchema`, `spinoffActionSchema`,
 * `mergerCashSchema`, `mergerStockSchema`): each action sends the fields it uses. The split's
 * new shares, the spinoff's share ratio and the stock merger's exchange ratio are one value,
 * kept as the action changes.
 */
export interface CorporateActionFormData {
  security_uuid: string;
  /** The new security (spinoff) or the acquirer (stock merger). */
  other_security_uuid: string;
  action_type: CorporateActionType;
  action_date: string;
  numerator: string;
  denominator: string;
  /** Return of capital, or cash, per share. */
  amount_per_share: number | null;
  /** The spinoff's share of the basis, in percent, as typed. */
  allocation_percent: string;
}

export const createDefaultCorporateActionForm = (): CorporateActionFormData => ({
  security_uuid: '',
  other_security_uuid: '',
  action_type: 'split',
  action_date: todayLocal(),
  numerator: '2',
  denominator: '1',
  amount_per_share: null,
  allocation_percent: '20',
});

/** Add price (`priceUpsertSchema`). */
export interface PriceFormData {
  security_uuid: string;
  price_date: string;
  close: number | null;
}

export const createDefaultPriceForm = (securityUuid = ''): PriceFormData => ({
  security_uuid: securityUuid,
  price_date: todayLocal(),
  close: null,
});

/**
 * =============================================================================
 * PROFILE, FIRST-RUN SETUP AND TAG FORMS
 * =============================================================================
 */

/**
 * My Profile's details (ProfilePage), checked with `ownProfileUpdateSchema`'s fields and sent
 * to PUT /api/auth/profile as multipart, with the picture.
 */
export interface ProfileFormData {
  first_name: string;
  last_name: string;
  default_color: string;
  icon: string;
  /** A new picture to upload; null for none. */
  profile_image: File | null;
  /** Remove the current picture (sent as remove_profile_image: 'true'). */
  remove_profile_image: boolean;
}

/** The profile form for a signed-in user: their details, no picture change. */
export const createProfileForm = (user: {
  first_name?: string | null | undefined;
  last_name?: string | null | undefined;
  default_color?: string | null | undefined;
  icon?: string | null | undefined;
} | null): ProfileFormData => ({
  first_name: user?.first_name || '',
  last_name: user?.last_name || '',
  default_color: user?.default_color || '#3B82F6',
  icon: user?.icon || 'User',
  profile_image: null,
  remove_profile_image: false,
});

/** Change your own password (ProfilePage): the current one too (`changePasswordSchema`). */
export interface OwnPasswordChangeFormData extends PasswordChangeFormData {
  currentPassword: string;
}

export const createDefaultOwnPasswordChangeForm = (): OwnPasswordChangeFormData => ({
  currentPassword: '',
  ...createDefaultPasswordChangeForm(),
});

/** A new passkey's name (`passkeyRegistrationSchema`'s deviceName); empty for none. */
export interface PasskeyNameFormData {
  deviceName: string;
}

/** First-run setup (AdminSetupPage): the setup token and the first admin. */
export interface AdminSetupFormData {
  setupToken: string;
  email: string;
  password: string;
  confirmPassword: string;
  firstName: string;
  lastName: string;
}

export const createDefaultAdminSetupForm = (): AdminSetupFormData => ({
  setupToken: '',
  email: '',
  password: '',
  confirmPassword: '',
  firstName: '',
  lastName: '',
});

/** A tag, in the Tags page's Add and Edit dialogs (`tagWriteSchema`). */
export interface TagFormData {
  name: string;
  color: string;
  icon: string;
  description: string;
  parent_id: number | null;
  is_active: boolean;
  /** A top-level tag's report namespace (sent on its own after an edit). */
  is_report_root: boolean;
  report_flow_measure: TagReportFlowMeasure;
}

export const createDefaultTagForm = (parentId: number | null = null): TagFormData => ({
  name: '',
  color: '#3B82F6',
  icon: 'Tag',
  description: '',
  parent_id: parentId,
  is_active: true,
  is_report_root: false,
  report_flow_measure: 'actual',
});

/**
 * A tag rule's own fields, in its editor (the conditions are the editor's tree, ruleDraft.ts).
 * Checked with POST /api/tag-rules' own schema (tagRuleWriteSchema) on save, with the tree.
 */
export interface TagRuleFormData {
  name: string;
  /** The tag the rule gives; null until one is chosen (and for a category rule). */
  tag_uuid: string | null;
  /** A category rule's category; null until one is chosen (and for a tag rule). */
  category_uuid: string | null;
  applies_to: TagRuleAppliesTo;
  mode: TagRuleMode;
  is_active: boolean;
}

export const createDefaultTagRuleForm = (appliesTo: TagRuleAppliesTo = 'transactions'): TagRuleFormData => ({
  name: '',
  tag_uuid: null,
  category_uuid: null,
  applies_to: appliesTo,
  mode: 'two_way',
  is_active: true,
});

/** Add a backup key by its public key (BackupKeysCard): what age-keygen -y prints. */
export interface BackupKeyFormData {
  label: string;
  recipient: string;
}

export const createDefaultBackupKeyForm = (): BackupKeyFormData => ({
  label: '',
  recipient: '',
});

/** Make a backup key in the browser (BackupKeysCard): its name and kind. */
export interface MakeBackupKeyFormData {
  label: string;
  kind: BackupKeyKind;
}

export const createDefaultMakeBackupKeyForm = (): MakeBackupKeyFormData => ({
  label: 'Password manager',
  kind: 'post-quantum',
});

// ====================================================================
// RETIREMENT PLANNING FORMS
// ====================================================================
//
// Percentages, ages and years are typed into text boxes and held as the text typed ('' for
// none), which each dialog's schema reads; money is a CurrencyInput's number (null for none).
// A person is named by uuid in a form ('household' is the household's retirement, when the last working person retires,
// 'none' no one), and by id in the body sent.

/** A plan's or a scenario's name (New scenario, Rename). */
export interface RetirementPlanNameFormData {
  name: string;
}

export const createDefaultRetirementPlanNameForm = (name = ''): RetirementPlanNameFormData => ({ name });

/** A household person (People tab). */
export interface HouseholdPersonFormData {
  name: string;
  birth_date: string;
  relationship: HouseholdRelationship;
  sex: HouseholdSex | 'none';
  /** A child of 18 still in high school (their Social Security child's benefit runs to 19). */
  in_high_school: boolean;
  /** An adult's former spouse, for a divorced spouse's Social Security benefit. */
  has_former_spouse: boolean;
  /** Their benefit at full retirement age, a month in today's dollars. */
  former_spouse_benefit: number | null;
  former_spouse_birth_date: string;
  /** Whole years; '' when not given. */
  former_spouse_marriage_years: string;
  /** '' for more than two years ago. */
  former_spouse_divorce_date: string;
  /** '' while they are alive. */
  former_spouse_death_date: string;
}

export const createDefaultHouseholdPersonForm = (relationship: HouseholdRelationship = 'self'): HouseholdPersonFormData => ({
  name: '',
  birth_date: '',
  relationship,
  sex: 'none',
  in_high_school: false,
  has_former_spouse: false,
  former_spouse_benefit: null,
  former_spouse_birth_date: '',
  former_spouse_marriage_years: '',
  former_spouse_divorce_date: '',
  former_spouse_death_date: '',
});

/** The retirement age a person's form starts at when the plan has none for them (not working): Social Security's full retirement age for anyone born in 1960 or later. */
export const DEFAULT_RETIREMENT_AGE_YEARS = 67;

/** A person's figures in a plan (People tab). */
export interface PlanPersonFormData {
  /** Still working: the plan retires them at the age below. */
  working: boolean;
  retirement_age_years: string;
  /** 0 to 11. */
  retirement_age_months: string;
  annual_salary: number | null;
  salary_growth_percent: string;
  ss_benefit_at_fra: number | null;
  /** The claim age in months (744 to 840), or 'fra' for full retirement age. */
  ss_claim_age: string;
  planning_age_years: string;
  /** The age they die at, a scenario's what-if; '' is their planning age. */
  death_age_years: string;
  /** A benefit already being paid, a month in today's dollars (null: none); it replaces the benefit at full retirement age and the statement. */
  ss_benefit_in_payment: number | null;
  /** Whether the plan buys them healthcare after work: a Marketplace premium before 65, Medicare from 65. */
  healthcare_included: boolean;
  /** Each a month in today's dollars; null is the default (the national figures). */
  healthcare_pre65_monthly: number | null;
  healthcare_medicare_monthly: number | null;
  /** A child's or dependent's: the age in years the plan covers them until; '' is 26, the ACA's limit. */
  healthcare_cover_until_age: string;
  /** The survivor benefit's claim age in months (720 to 840), or 'own' for their own claim age. */
  ss_survivor_claim_age: string;
  /** The days the salary and the typed benefit were last set ('YYYY-MM-DD'), '' for none. */
  salary_as_of: string;
  ss_benefit_as_of: string;
}

export const createDefaultPlanPersonForm = (): PlanPersonFormData => ({
  working: true,
  retirement_age_years: String(DEFAULT_RETIREMENT_AGE_YEARS),
  retirement_age_months: '0',
  annual_salary: null,
  salary_growth_percent: '0',
  ss_benefit_at_fra: null,
  ss_claim_age: 'fra',
  planning_age_years: '95',
  death_age_years: '',
  ss_benefit_in_payment: null,
  healthcare_included: true,
  healthcare_pre65_monthly: null,
  healthcare_medicare_monthly: null,
  healthcare_cover_until_age: '',
  ss_survivor_claim_age: 'own',
  salary_as_of: '',
  ss_benefit_as_of: '',
});

/** A budget item's fate in retirement (Spending tab). */
export interface SpendingFateFormData {
  fate: SpendingFate;
  amount_basis: SpendingAmountBasis;
  custom_monthly_amount: number | null;
  change_percent: string;
  /** `loan_payoff`: when the loan in milestone_account is paid off. */
  milestone_kind: SpendingMilestoneKind;
  milestone_person: string;
  milestone_age_years: string;
  milestone_date: string;
  /** For `loan_payoff`: the loan account's uuid ('' for none chosen). */
  milestone_account: string;
  inflation_class: InflationClass;
  follows_curve: boolean;
  /** Whether the item's one-off months count in its actual figure. */
  include_one_offs: boolean;
}

export const createDefaultSpendingFateForm = (): SpendingFateFormData => ({
  fate: 'continues',
  amount_basis: 'actual',
  custom_monthly_amount: null,
  change_percent: '',
  milestone_kind: 'retirement',
  milestone_person: 'household',
  milestone_age_years: '',
  milestone_date: '',
  milestone_account: '',
  inflation_class: 'general',
  follows_curve: false,
  include_one_offs: false,
});

/** "keep": the bulk dialog leaves that field of each selected item as it is (nothing sent for it). */
export type KeepChoice = 'keep';

/** One fate for the budget items selected on the Spending tab: only the fields not `keep` are sent. */
export interface BulkSpendingFateFormData {
  fate: SpendingFate | KeepChoice;
  amount_basis: SpendingAmountBasis | KeepChoice;
  custom_monthly_amount: number | null;
  change_percent: string;
  milestone_kind: MilestoneKind;
  milestone_person: string;
  milestone_age_years: string;
  milestone_date: string;
  inflation_class: InflationClass | KeepChoice;
  follows_curve: 'yes' | 'no' | KeepChoice;
}

export const createDefaultBulkSpendingFateForm = (): BulkSpendingFateFormData => ({
  fate: 'keep',
  amount_basis: 'keep',
  custom_monthly_amount: null,
  change_percent: '',
  milestone_kind: 'retirement',
  milestone_person: 'household',
  milestone_age_years: '',
  milestone_date: '',
  inflation_class: 'keep',
  follows_curve: 'keep',
});

/** A future income or expense that isn't a budget item (Income & events tab). */
export interface CashFlowFormData {
  name: string;
  direction: CashFlowDirection;
  kind: CashFlowKind;
  amount: number | null;
  frequency: CashFlowFrequency;
  /** For a once or annual flow that comes back every N years. */
  repeats: boolean;
  every_n_years: string;
  start_kind: CashFlowStartKind;
  start_person: string;
  start_age_years: string;
  start_date: string;
  end_kind: CashFlowEndKind;
  end_person: string;
  end_age_years: string;
  end_date: string;
  inflation_class: InflationClass;
  /** A pension's nominal COLA in percent; '' follows inflation. */
  cola_percent: string;
  essential: boolean;
  taxable: boolean;
  owner_person: string;
  /** A pension's or annuity's share paid on after its owner's death, in percent; '' is none. */
  survivor_percent: string;
}

export const createDefaultCashFlowForm = (): CashFlowFormData => ({
  name: '',
  direction: 'expense',
  kind: 'expense',
  amount: null,
  frequency: 'monthly',
  repeats: false,
  every_n_years: '',
  start_kind: 'now',
  start_person: 'household',
  start_age_years: '',
  start_date: '',
  end_kind: 'never',
  end_person: 'household',
  end_age_years: '',
  end_date: '',
  inflation_class: 'general',
  cola_percent: '',
  essential: true,
  taxable: true,
  owner_person: 'none',
  survivor_percent: '',
});

/** The same settings for the accounts selected on the Accounts tab: only the fields not `keep` are sent. */
export interface BulkRetirementAccountsFormData {
  included: 'include' | 'leave_out' | KeepChoice;
  /** The member's own contribution: an amount a year, or a percent of the owner's salary. */
  contribution_kind: 'amount' | 'percent' | KeepChoice;
  annual_contribution: number | null;
  contribution_percent: string;
  /** The employer's fixed amount a year. */
  employer_kind: 'amount' | KeepChoice;
  annual_employer_contribution: number | null;
}

export const createDefaultBulkRetirementAccountsForm = (): BulkRetirementAccountsFormData => ({
  included: 'keep',
  contribution_kind: 'keep',
  annual_contribution: null,
  contribution_percent: '',
  employer_kind: 'keep',
  annual_employer_contribution: null,
});

/** A new start or end for the incomes and events selected on the Income & events tab: a group left `keep` is not sent. */
export interface BulkCashFlowDatesFormData {
  start_kind: CashFlowStartKind | KeepChoice;
  start_person: string;
  start_age_years: string;
  start_date: string;
  end_kind: CashFlowEndKind | KeepChoice;
  end_person: string;
  end_age_years: string;
  end_date: string;
}

export const createDefaultBulkCashFlowDatesForm = (): BulkCashFlowDatesFormData => ({
  start_kind: 'keep',
  start_person: 'household',
  start_age_years: '',
  start_date: '',
  end_kind: 'keep',
  end_person: 'household',
  end_age_years: '',
  end_date: '',
});

/** A split of a mixed account's money by treatment, each part's percent as text ('' for none). */
export type TaxSplitFormData = Record<ModelTaxTreatment, string>;

export const createDefaultTaxSplitForm = (): TaxSplitFormData => ({
  taxable: '',
  traditional: '',
  roth: '',
  hsa: '',
  '529': '',
  cash: '',
  pension: '',
});

/** An account's mix (stock, bonds, cash), in percent, as text: '' for a part not given. */
export interface AssetMixFormData {
  stock: string;
  bond: string;
  cash: string;
}

export const createDefaultAssetMixForm = (): AssetMixFormData => ({ stock: '', bond: '', cash: '' });

/**
 * An account's own tax and retirement facts (PUT /api/accounts/:uuid/retirement), which every plan
 * reads: the edit account page's "Taxes & retirement" and Investments tabs.
 */
export interface AccountFactsFormData {
  /** 'unset' leaves the suggestion (suggestedTaxTreatment). */
  tax_treatment: TaxTreatment | 'unset';
  /** A household person's uuid, or 'none'. */
  owner_person: string;
  /** A mixed account's balance by treatment, and the statement's date. */
  tax_split: TaxSplitFormData;
  tax_split_as_of: string;
  /** The account's mix from a statement (all empty: none), its date, and whether the plan reads the holdings' look-through instead. */
  asset_mix: AssetMixFormData;
  asset_mix_as_of: string;
  use_look_through: boolean;
}

export const createDefaultAccountFactsForm = (): AccountFactsFormData => ({
  tax_treatment: 'unset',
  owner_person: 'none',
  tax_split: createDefaultTaxSplitForm(),
  tax_split_as_of: '',
  asset_mix: createDefaultAssetMixForm(),
  asset_mix_as_of: '',
  use_look_through: false,
});

/**
 * An account in a plan (Accounts tab): the plan's settings for it (retirement_account_settings).
 * The account's own facts (tax treatment, owner, split, mix) are edited on the account.
 */
export interface RetirementAccountFormData {
  included: boolean;
  /** The member's own contribution: a fixed amount a year, or a percent of the owner's salary. */
  contribution_kind: 'amount' | 'percent';
  annual_contribution: number | null;
  /** A mixed account's deferrals as amounts (in place of annual_contribution and its split): pre-tax and Roth. */
  pretax_contribution: number | null;
  roth_contribution: number | null;
  contribution_percent: string;
  /** A workplace plan's after-tax money a year, and whether it is converted to Roth or left after-tax. */
  annual_after_tax_contribution: number | null;
  after_tax_money: 'converted' | 'kept';
  annual_employer_contribution: number | null;
  /** An employer match, "50% of contributions up to 6% of salary": both or neither ('' for none). */
  employer_match_percent: string;
  employer_match_limit_percent: string;
  /** A mixed account: the member's contribution is split as the balance is, or by its own split. */
  contribution_same_as_balance: boolean;
  contribution_split: TaxSplitFormData;
  employer_contribution_treatment: EmployerContributionTreatment;
  expected_return_percent: string;
  /** The day the contributions were last set ('YYYY-MM-DD'), '' for none: sent only when changed here. */
  contributions_as_of: string;
}

export const createDefaultRetirementAccountForm = (): RetirementAccountFormData => ({
  included: true,
  contribution_kind: 'amount',
  annual_contribution: null,
  pretax_contribution: null,
  roth_contribution: null,
  contribution_percent: '',
  annual_after_tax_contribution: null,
  after_tax_money: 'converted',
  annual_employer_contribution: null,
  employer_match_percent: '',
  employer_match_limit_percent: '',
  contribution_same_as_balance: true,
  contribution_split: createDefaultTaxSplitForm(),
  employer_contribution_treatment: 'traditional',
  expected_return_percent: '',
  contributions_as_of: '',
});

/** A plan's assumptions (Assumptions tab): the settings document, its numbers as text. */
export interface RetirementAssumptionsFormData {
  inflation_percent: string;
  healthcare_extra_inflation_percent: string;
  education_extra_inflation_percent: string;
  return_set: RetirementReturnSetId;
  custom_returns: { stock_percent: string; bond_percent: string; cash_percent: string };
  withdrawal_order: RetirementWithdrawalOrder;
  tax_mode: RetirementTaxMode;
  state_tax_percent: string;
  taxable_gains_share_percent: string;
  effective_tax_percent: {
    traditional: string;
    taxable: string;
    roth: string;
    hsa: string;
    '529': string;
    cash: string;
    pension: string;
    salary: string;
    social_security: string;
  };
  /** Off: the plan pays no Social Security (a household outside the US system). */
  social_security_enabled: boolean;
  ss_cut: { enabled: boolean; from_year: string; percent: string };
  spending_curve: RetirementSpendingCurve;
  phases: { slow_go_age: string; slow_go_percent: string; no_go_age: string; no_go_percent: string };
  min_ending_balance: number | null;
  simulation: { paths: string; seed: string; target_success_percent: string; single_stock_swings: boolean };
  /** After a death in the plan: the household's spending, as a percent of what it would have been. */
  survivor_spending_percent: string;
}

/** What a layoff's next job pays: as much as this one, another amount, or there is none. */
export type RetirementNextJob = 'same' | 'other' | 'none';

/**
 * A plan's stock grants and a layoff to try (Job & stock tab). The maps are by person or by stock:
 * '' for none.
 */
export interface RetirementWorkFormData {
  count: RetirementPlanSettings['stock_grants']['count'];
  count_until: string;
  last_days: Record<string, string>;
  price: RetirementPlanSettings['stock_grants']['price'];
  own_prices: Record<string, string>;
  price_drops: Record<string, string>;
  after_vest: RetirementPlanSettings['stock_grants']['after_vest'];
  laid_off: boolean;
  person_uuid: string;
  last_day: string;
  severance: number | null;
  months_without_pay: string;
  next_job: RetirementNextJob;
  next_salary: number | null;
}

/** The form for a plan's effective settings: a box for each person with shares to vest and each stock. */
export function createRetirementWorkForm({ stock_grants: grants, layoff }: RetirementPlanSettings, vesting: readonly string[], granted: readonly string[], falling: readonly string[], working: readonly string[]): RetirementWorkFormData {
  const boxes = (uuids: readonly string[], value: (uuid: string) => string | number | undefined) => Object.fromEntries(uuids.map((uuid) => [uuid, String(value(uuid) ?? '')]));
  return {
    count: grants.count,
    count_until: grants.count_until ?? '',
    last_days: boxes(vesting, (uuid) => grants.last_days[uuid]),
    price: grants.price,
    own_prices: boxes(granted, (uuid) => grants.own_prices[uuid]),
    price_drops: boxes(falling, (uuid) => grants.price_drops[uuid]),
    after_vest: grants.after_vest,
    laid_off: layoff.enabled,
    person_uuid: layoff.person_uuid ?? working[0] ?? '',
    last_day: layoff.last_day ?? '',
    severance: Number(layoff.severance) || null,
    months_without_pay: text(layoff.months_without_pay),
    next_job: layoff.next_salary === null ? 'same' : Number(layoff.next_salary) === 0 ? 'none' : 'other',
    next_salary: Number(layoff.next_salary) || null,
  };
}

const text = (value: number): string => String(value);

/** The form for a plan's effective settings (the defaults, the base's and a scenario's merged). */
export const createRetirementAssumptionsForm = (settings: RetirementPlanSettings): RetirementAssumptionsFormData => ({
  inflation_percent: text(settings.inflation_percent),
  healthcare_extra_inflation_percent: text(settings.healthcare_extra_inflation_percent),
  education_extra_inflation_percent: text(settings.education_extra_inflation_percent),
  return_set: settings.return_set,
  custom_returns: {
    stock_percent: text(settings.custom_returns.stock_percent),
    bond_percent: text(settings.custom_returns.bond_percent),
    cash_percent: text(settings.custom_returns.cash_percent),
  },
  withdrawal_order: settings.withdrawal_order,
  tax_mode: settings.tax_mode,
  state_tax_percent: text(settings.state_tax_percent),
  taxable_gains_share_percent: text(settings.taxable_gains_share_percent),
  effective_tax_percent: {
    traditional: text(settings.effective_tax_percent.traditional),
    taxable: text(settings.effective_tax_percent.taxable),
    roth: text(settings.effective_tax_percent.roth),
    hsa: text(settings.effective_tax_percent.hsa),
    '529': text(settings.effective_tax_percent['529']),
    cash: text(settings.effective_tax_percent.cash),
    pension: text(settings.effective_tax_percent.pension),
    salary: text(settings.effective_tax_percent.salary),
    social_security: text(settings.effective_tax_percent.social_security),
  },
  social_security_enabled: settings.social_security_enabled,
  ss_cut: { enabled: settings.ss_cut.enabled, from_year: text(settings.ss_cut.from_year), percent: text(settings.ss_cut.percent) },
  spending_curve: settings.spending_curve,
  phases: {
    slow_go_age: text(settings.phases.slow_go_age),
    slow_go_percent: text(settings.phases.slow_go_percent),
    no_go_age: text(settings.phases.no_go_age),
    no_go_percent: text(settings.phases.no_go_percent),
  },
  min_ending_balance: Number(settings.target.min_ending_balance) || null,
  simulation: {
    paths: text(settings.simulation.paths),
    seed: text(settings.simulation.seed),
    target_success_percent: text(settings.simulation.target_success_percent),
    single_stock_swings: settings.simulation.single_stock_swings,
  },
  survivor_spending_percent: text(settings.survivor_spending_percent),
});

// ====================================================================
// PAYCHECK FORMS
// ====================================================================

/**
 * One line item of the paycheck form. Its amounts are as the stub prints them (a deduction of
 * $12.50 is 12.5); the page signs them by the effect of the category's group when it sends them.
 * `category_uuid` is the category it is filed under, null until one is chosen. Hours are text,
 * '' for none, as a TextField holds them; amounts are null when empty and NaN when unreadable.
 */
export interface PaycheckLineItemFormData {
  category_uuid: string | null;
  /**
   * Where the category came from: `default` (the form's starting line items), `rule` (the
   * employer's rule for the description) or `chosen` (picked, or the saved or copied paycheck's).
   * A rule refiles a line item only while its category isn't `chosen`.
   */
  category_source: 'default' | 'rule' | 'chosen';
  description: string;
  amount: number | null;
  ytd_amount: number | null;
  hours: string;
  rate: number | null;
}

export const createDefaultPaycheckLineItem = (categoryUuid: string | null = null): PaycheckLineItemFormData => ({
  category_uuid: categoryUuid,
  category_source: 'default',
  description: '',
  amount: null,
  ytd_amount: null,
  hours: '',
  rate: null,
});

/** The paycheck form: the header (person, employer, dates, check number, gross and net pay as printed) and its line items. */
export interface PaycheckFormData {
  person_uuid: string;
  employer_uuid: string;
  pay_date: string;
  period_start: string;
  period_end: string;
  /** The day's check number, as text: 1 for the first, 2 for a second check the same day. */
  sequence: string;
  gross_pay: number | null;
  net_pay: number | null;
  notes: string;
  line_items: PaycheckLineItemFormData[];
}

/**
 * A new paycheck's form: a line item under each of `startingCategories` (the ledger's regular pay
 * and income tax, utils/paychecks.ts' startingCategories), or one empty line item without them.
 */
export const createDefaultPaycheckForm = (startingCategories: readonly string[] = []): PaycheckFormData => ({
  person_uuid: '',
  employer_uuid: '',
  pay_date: todayLocal(),
  period_start: '',
  period_end: '',
  sequence: '1',
  gross_pay: null,
  net_pay: null,
  notes: '',
  line_items: startingCategories.length > 0 ? startingCategories.map((uuid) => createDefaultPaycheckLineItem(uuid)) : [createDefaultPaycheckLineItem()],
});

/** An activity type's name, in the dialog that names one. */
export interface ActivityTypeFormData {
  name: string;
}

/** The activity type dialog's first values: the name it has, or empty to add one. */
export const createDefaultActivityTypeForm = (name = ''): ActivityTypeFormData => ({ name });

/** An employer, in the Add and Edit employer dialog (`employerCreateSchema`): its name, its EIN (box b of its W-2s) and notes, '' for none. */
export interface EmployerFormData {
  name: string;
  ein: string;
  notes: string;
}

/** The dialog's first values: the employer's, or empty to add one. */
export const createDefaultEmployerForm = (employer: Pick<EmployerResponse, 'name' | 'ein' | 'notes'> | null = null): EmployerFormData => ({
  name: employer?.name ?? '',
  ein: employer?.ein ?? '',
  notes: employer?.notes ?? '',
});

/** A paycheck group, in Settings → Paycheck categories' Add and Edit group dialog: its name, and its effect on pay ('' until chosen). */
export interface PaycheckGroupFormData {
  name: string;
  effect: PaycheckEffect | '';
}

export const createDefaultPaycheckGroupForm = (group: { name: string; effect: PaycheckEffect } | null = null): PaycheckGroupFormData => ({
  name: group?.name ?? '',
  effect: group?.effect ?? '',
});

/**
 * A paycheck category, in Settings → Paycheck categories' Add and Edit category dialog: its name,
 * its group (another group is a move), what it counts as and its tax treatment, each `none` for
 * none (a select's own value for no choice).
 */
export interface PaycheckCategoryFormData {
  name: string;
  group_uuid: string;
  counts_as: PaycheckCountsAs | 'none';
  tax_treatment: PaycheckTaxTreatment | 'none';
}

export const createDefaultPaycheckCategoryForm = (
  groupUuid: string,
  category: { name: string; counts_as: PaycheckCountsAs | null; tax_treatment: PaycheckTaxTreatment | null } | null = null,
): PaycheckCategoryFormData => ({
  name: category?.name ?? '',
  group_uuid: groupUuid,
  counts_as: category?.counts_as ?? 'none',
  tax_treatment: category?.tax_treatment ?? 'none',
});

/**
 * An employer's new category rule (Settings → Employers → an employer): the line item
 * description as the stub prints it, and the category's uuid (null until one is chosen).
 */
export interface PaycheckCategoryRuleFormData {
  description: string;
  category_uuid: string | null;
}

export const createDefaultPaycheckCategoryRuleForm = (): PaycheckCategoryRuleFormData => ({
  description: '',
  category_uuid: null,
});

// ====================================================================
// W-2s
// ====================================================================

/** A box 12 line: its code ('' until one is chosen) and its amount as printed (null until entered). */
export interface W2Box12FormData {
  code: W2Box12Code | '';
  amount: number | null;
}

/** A box 14 line: the employer's label, as printed, and its amount. */
export interface W2Box14FormData {
  label: string;
  amount: number | null;
}

/** One printed line of boxes 15-20: the texts '' for none, the amounts null for none. */
export interface W2StateLocalFormData {
  state: string;
  employer_state_id: string;
  state_wages: number | null;
  state_income_tax: number | null;
  local_wages: number | null;
  local_income_tax: number | null;
  locality: string;
}

/**
 * The W-2 form, laid out as the W-2 reads: who and from whom, the year and the W-2's number
 * (sequence, as text), box b, whether it is a W-2c; each amount box (null for a box left blank,
 * sent as 0); box 13's checkboxes; and its lines by box (sent as one list, box 12's, then box
 * 14's, then the state and local lines).
 */
export type W2FormData = {
  person_uuid: string;
  employer_uuid: string;
  tax_year: string;
  sequence: string;
  employer_ein: string;
  corrected: boolean;
  box12: W2Box12FormData[];
  box14: W2Box14FormData[];
  state_local: W2StateLocalFormData[];
  notes: string;
} & Record<W2AmountBox, number | null> &
  Record<W2Box13Flag, boolean>;

export const createDefaultW2Box12Line = (): W2Box12FormData => ({ code: '', amount: null });
export const createDefaultW2Box14Line = (): W2Box14FormData => ({ label: '', amount: null });
export const createDefaultW2StateLocalLine = (): W2StateLocalFormData => ({
  state: '',
  employer_state_id: '',
  state_wages: null,
  state_income_tax: null,
  local_wages: null,
  local_income_tax: null,
  locality: '',
});

/** A new W-2's form: for `taxYear` (last year's, by default: a W-2 comes in January), every box blank. */
export const createDefaultW2Form = (taxYear: string, values: Partial<Pick<W2FormData, 'person_uuid' | 'employer_uuid'>> = {}): W2FormData => ({
  person_uuid: values.person_uuid ?? '',
  employer_uuid: values.employer_uuid ?? '',
  tax_year: taxYear,
  sequence: '1',
  employer_ein: '',
  corrected: false,
  wages: null,
  federal_income_tax: null,
  social_security_wages: null,
  social_security_tax: null,
  medicare_wages: null,
  medicare_tax: null,
  social_security_tips: null,
  allocated_tips: null,
  dependent_care_benefits: null,
  nonqualified_plans: null,
  statutory_employee: false,
  retirement_plan: false,
  third_party_sick_pay: false,
  box12: [],
  box14: [],
  state_local: [],
  notes: '',
});

/** A documents folder's name, new or renamed (`documentFolderCreateSchema`'s name). */
export interface DocumentFolderNameFormData {
  name: string;
}

// ====================================================================
// Stock grants (RSUs)
// ====================================================================

/** One vest of a grant's form: its uuid when it is saved already (it keeps what is recorded on it), its day and its shares as typed. */
export interface StockVestRowFormData {
  uuid: string | null;
  vest_date: string;
  shares: string;
}

export interface StockGrantFormData {
  person_uuid: string;
  employer_uuid: string;
  security_uuid: string;
  grant_date: string;
  grant_number: string;
  /** Share counts are text, sent as typed: the API reads them exactly. */
  shares: string;
  vests: StockVestRowFormData[];
  notes: string;
}

export const createDefaultStockVestRow = (vestDate = '', shares = ''): StockVestRowFormData => ({ uuid: null, vest_date: vestDate, shares });

export const createDefaultStockGrantForm = (values: Partial<Pick<StockGrantFormData, 'person_uuid' | 'employer_uuid' | 'security_uuid'>> = {}): StockGrantFormData => ({
  person_uuid: '',
  employer_uuid: '',
  security_uuid: '',
  grant_date: '',
  grant_number: '',
  shares: '',
  vests: [],
  notes: '',
  ...values,
});

/** What happened when a vest's day came: blank for what isn't known yet, 'none' for no link. */
export interface StockVestFactsFormData {
  price_per_share: number | null;
  shares_withheld: string;
  paycheck_uuid: string;
  holding_event_uuid: string;
}

// ====================================================================
// Tax filings
// ====================================================================

/** A year's settings and typed figures. A figure left null is worked out from the ledger's records. */
export interface TaxFilingFormData {
  filing_status: TaxFilingDetail['filing']['filing_status'];
  /** A person's uuid, or 'everyone'. Read only for a single return. */
  person: string;
  state: string;
  /** In percent, as typed; read only for a state whose rules the app doesn't have. */
  state_rate_percent: string;
  /** Filers 65 or older: '0', '1' or '2'. */
  filers_65: string;
  children: string;
  notes: string;
  amounts: Record<TaxLine, number | null>;
}

export const createDefaultTaxFilingForm = (): TaxFilingFormData => ({
  filing_status: 'married',
  person: 'everyone',
  state: '',
  state_rate_percent: '',
  filers_65: '0',
  children: '0',
  notes: '',
  amounts: Object.fromEntries(TAX_LINES.map((line) => [line, null])) as Record<TaxLine, number | null>,
});

/** A return filed, or its extension. `refund` is never below zero: `outcome` says which way it went. */
export interface TaxReturnFormData {
  status: TaxReturnStatus;
  filed_on: string;
  adjusted_gross_income: number | null;
  taxable_income: number | null;
  total_tax: number | null;
  total_payments: number | null;
  outcome: 'refund' | 'owed';
  refund: number | null;
  /** Text, as typed. */
  effective_tax_rate_percent: string;
}

export const createDefaultTaxReturnForm = (): TaxReturnFormData => ({
  status: 'filed',
  filed_on: '',
  adjusted_gross_income: null,
  taxable_income: null,
  total_tax: null,
  total_payments: null,
  outcome: 'refund',
  refund: null,
  effective_tax_rate_percent: '',
});

/** An account's 1099-DIV: boxes 1a, 1b and 2a. */
export interface DividendStatementFormData {
  ordinary_dividends: number | null;
  qualified_dividends: number | null;
  capital_gain_distributions: number | null;
}

export const createDefaultDividendStatementForm = (): DividendStatementFormData => ({
  ordinary_dividends: null,
  qualified_dividends: null,
  capital_gain_distributions: null,
});

/** Money sent to a tax office or refunded by it. `transaction` is its uuid, or 'none'. */
export interface TaxPaymentFormData {
  jurisdiction: TaxJurisdiction;
  kind: TaxPaymentKind;
  paid_on: string;
  amount: number | null;
  transaction: string;
}

export const createDefaultTaxPaymentForm = (today = ''): TaxPaymentFormData => ({ jurisdiction: 'federal', kind: 'estimated', paid_on: today, amount: null, transaction: 'none' });

/** A form to expect that the ledger's records don't show. */
export interface TaxFormFormData {
  form: TaxForm;
  issuer: string;
  status: TaxFormStatus;
}

export const createDefaultTaxFormForm = (): TaxFormFormData => ({ form: '1099-MISC', issuer: '', status: 'expected' });

/** The tax year to add, as typed. */
export interface TaxYearFormData {
  tax_year: string;
}

export const createDefaultTaxYearForm = (): TaxYearFormData => ({ tax_year: '' });
