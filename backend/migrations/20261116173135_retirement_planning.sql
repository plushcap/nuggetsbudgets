-- Migration: retirement planning
-- Created: 2026-11-16T17:31:35.383Z
--
-- The data a retirement plan is built from, all of it the household's shared data:
--
--  - household_people: the people a plan models (children and spouses who aren't users
--    included), with their birth dates. user_id is a label only, never used for access.
--  - accounts.tax_treatment, owner_person_id, tax_split and tax_split_as_of: facts about an
--    account (how its withdrawals are taxed, whose it is, and for a workplace plan with several
--    sources in one balance, 'mixed', how much of it is each, read off a statement on a date).
--  - accounts.asset_mix, asset_mix_as_of and use_look_through: the account's stock, bond and
--    cash mix, read off a statement on a date, and whether a plan reads its holdings' look-through
--    instead (off unless chosen).
--  - retirement_plans: one base plan per tenant, and its scenarios (parent_plan_id), one
--    level deep. A scenario stores only what it changes: settings is a partial document
--    there, and each row of the tables below in a scenario overrides the fields it lists in
--    overridden_fields of the base's row for the same person, account, budget item or cash
--    flow (or of the defaults, where the base has none).
--  - retirement_plan_people, retirement_account_settings, retirement_spending_items: a
--    plan's choices per person, per account and per budget item.
--  - retirement_cash_flows: future income and spending that aren't budget items. A
--    scenario's flow with overrides_cash_flow_id overrides that base flow's fields it lists in
--    overridden_fields, or removes it when excluded; one without it is an addition.
--
-- New, empty tables, six nullable columns on accounts and a boolean one with a constant
-- default: no rewrite. None of these tables
-- grows with use, so none has a retention job.

-- People -------------------------------------------------------------------------------

CREATE TABLE public.household_people (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    name character varying(100) NOT NULL,
    birth_date date NOT NULL,
    relationship character varying(20) NOT NULL,
    user_id integer,
    sex character varying(10),
    sort_order integer DEFAULT 0 NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT household_people_uuid_key UNIQUE (uuid),
    CONSTRAINT household_people_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT household_people_relationship_check CHECK (((relationship)::text = ANY (ARRAY[('self'::character varying)::text, ('spouse'::character varying)::text, ('partner'::character varying)::text, ('child'::character varying)::text, ('dependent'::character varying)::text, ('other'::character varying)::text]))),
    CONSTRAINT household_people_sex_check CHECK (((sex)::text = ANY (ARRAY[('female'::character varying)::text, ('male'::character varying)::text]))),
    CONSTRAINT household_people_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT household_people_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT household_people_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT household_people_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_household_people_user_id ON public.household_people USING btree (user_id);
CREATE INDEX idx_household_people_created_by_user_id ON public.household_people USING btree (created_by_user_id);
CREATE INDEX idx_household_people_updated_by_user_id ON public.household_people USING btree (updated_by_user_id);

COMMENT ON TABLE public.household_people IS 'The people a retirement plan models: members, spouses and children, users or not.';
COMMENT ON COLUMN public.household_people.user_id IS 'The user this person is, as a label only: never used for access.';
COMMENT ON COLUMN public.household_people.sex IS 'Optional; kept for choosing a mortality table.';

-- Accounts: facts a plan reads ---------------------------------------------------------

ALTER TABLE public.accounts
    ADD COLUMN tax_treatment character varying(20),
    ADD COLUMN owner_person_id integer,
    ADD COLUMN tax_split jsonb,
    ADD COLUMN tax_split_as_of date,
    ADD COLUMN asset_mix jsonb,
    ADD COLUMN asset_mix_as_of date,
    ADD COLUMN use_look_through boolean DEFAULT false NOT NULL,
    ADD CONSTRAINT accounts_tax_treatment_check CHECK (((tax_treatment)::text = ANY (ARRAY[('taxable'::character varying)::text, ('traditional'::character varying)::text, ('roth'::character varying)::text, ('hsa'::character varying)::text, ('529'::character varying)::text, ('cash'::character varying)::text, ('pension'::character varying)::text, ('mixed'::character varying)::text, ('none'::character varying)::text]))),
    ADD CONSTRAINT accounts_tax_split_check CHECK ((jsonb_typeof(tax_split) = 'object'::text)),
    ADD CONSTRAINT accounts_tax_split_mixed_check CHECK (((tax_split IS NOT NULL) = ((tax_treatment IS NOT NULL) AND ((tax_treatment)::text = 'mixed'::text)))),
    ADD CONSTRAINT accounts_asset_mix_check CHECK ((jsonb_typeof(asset_mix) = 'object'::text)),
    ADD CONSTRAINT accounts_owner_person_id_fkey FOREIGN KEY (tenant_id, owner_person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE SET NULL (owner_person_id);

CREATE INDEX idx_accounts_owner_person_id ON public.accounts USING btree (owner_person_id);

COMMENT ON COLUMN public.accounts.tax_treatment IS 'How withdrawals are taxed: taxable, traditional, roth, hsa, 529, cash, pension, mixed (several, by tax_split) or none. NULL is unset (the pages suggest one from the subtype).';
COMMENT ON COLUMN public.accounts.owner_person_id IS 'The household person who owns the account.';
COMMENT ON COLUMN public.accounts.tax_split IS 'For a mixed account (tax_treatment mixed, and only then): the balance by treatment, in percent, {"traditional": 55, "roth": 35, "taxable": 10} (taxSplitSchema in @nuggets/shared: summing to 100, two parts or more).';
COMMENT ON COLUMN public.accounts.tax_split_as_of IS 'The statement date tax_split was read from.';
COMMENT ON COLUMN public.accounts.asset_mix IS 'The account''s mix, in percent, {"stock": 60, "bond": 35, "cash": 5} (assetMixSchema in @nuggets/shared: summing to 100), read off a statement. A plan uses it unless use_look_through is on and the account has priced holdings.';
COMMENT ON COLUMN public.accounts.asset_mix_as_of IS 'The statement date asset_mix was read from.';
COMMENT ON COLUMN public.accounts.use_look_through IS 'A plan takes the mix from the holdings'' look-through (their funds'' compositions) rather than asset_mix.';

-- Plans and scenarios ------------------------------------------------------------------

CREATE TABLE public.retirement_plans (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    name character varying(100) NOT NULL,
    parent_plan_id integer,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    notes text,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_plans_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_plans_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_plans_settings_check CHECK (jsonb_typeof(settings) = 'object'),
    CONSTRAINT retirement_plans_not_own_parent_check CHECK (parent_plan_id <> id),
    CONSTRAINT retirement_plans_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_plans_parent_plan_id_fkey FOREIGN KEY (tenant_id, parent_plan_id)
        REFERENCES public.retirement_plans(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_plans_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_plans_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

-- One base plan per tenant.
CREATE UNIQUE INDEX retirement_plans_one_base_key ON public.retirement_plans USING btree (tenant_id) WHERE parent_plan_id IS NULL;
CREATE INDEX idx_retirement_plans_parent_plan_id ON public.retirement_plans USING btree (parent_plan_id);
CREATE INDEX idx_retirement_plans_created_by_user_id ON public.retirement_plans USING btree (created_by_user_id);
CREATE INDEX idx_retirement_plans_updated_by_user_id ON public.retirement_plans USING btree (updated_by_user_id);

-- Scenarios are one level deep: a scenario's parent is a base plan, and a plan with
-- scenarios stays a base plan.
CREATE FUNCTION public.retirement_plans_one_level() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.parent_plan_id IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.retirement_plans p WHERE p.id = NEW.parent_plan_id AND p.parent_plan_id IS NOT NULL) THEN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'a scenario''s parent must be a base plan';
        END IF;
        IF EXISTS (SELECT 1 FROM public.retirement_plans p WHERE p.parent_plan_id = NEW.id) THEN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'a plan with scenarios cannot become a scenario';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER retirement_plans_one_level BEFORE INSERT OR UPDATE OF parent_plan_id ON public.retirement_plans
    FOR EACH ROW EXECUTE FUNCTION public.retirement_plans_one_level();

COMMENT ON TABLE public.retirement_plans IS 'A retirement plan: the base plan (parent_plan_id NULL, one per tenant) or a scenario of it, which stores only what it changes.';
COMMENT ON COLUMN public.retirement_plans.settings IS 'Rates, ages and choices, never money but the target threshold (retirementPlanSettingsSchema in @nuggets/shared). A scenario''s is partial, merged over the base''s.';

-- A plan's people ----------------------------------------------------------------------

CREATE TABLE public.retirement_plan_people (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    plan_id integer NOT NULL,
    person_id integer NOT NULL,
    retirement_age_months integer,
    annual_salary numeric(12,2) DEFAULT 0 NOT NULL,
    salary_growth_percent numeric(6,3) DEFAULT 0 NOT NULL,
    ss_benefit_at_fra numeric(12,2),
    ss_claim_age_months integer,
    planning_age_years integer DEFAULT 95 NOT NULL,
    overridden_fields text[] DEFAULT '{}'::text[] NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_plan_people_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_plan_people_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_plan_people_plan_person_key UNIQUE (tenant_id, plan_id, person_id),
    CONSTRAINT retirement_plan_people_retirement_age_check CHECK (retirement_age_months BETWEEN 0 AND 1440),
    CONSTRAINT retirement_plan_people_salary_check CHECK (annual_salary >= 0),
    CONSTRAINT retirement_plan_people_salary_growth_check CHECK (salary_growth_percent BETWEEN -50 AND 50),
    CONSTRAINT retirement_plan_people_ss_benefit_check CHECK (ss_benefit_at_fra >= 0),
    CONSTRAINT retirement_plan_people_ss_claim_age_check CHECK (ss_claim_age_months BETWEEN 744 AND 840),
    CONSTRAINT retirement_plan_people_planning_age_check CHECK (planning_age_years BETWEEN 50 AND 120),
    CONSTRAINT retirement_plan_people_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_plan_people_plan_id_fkey FOREIGN KEY (tenant_id, plan_id)
        REFERENCES public.retirement_plans(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_plan_people_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id),
    CONSTRAINT retirement_plan_people_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_plan_people_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_retirement_plan_people_person_id ON public.retirement_plan_people USING btree (person_id);
CREATE INDEX idx_retirement_plan_people_created_by_user_id ON public.retirement_plan_people USING btree (created_by_user_id);
CREATE INDEX idx_retirement_plan_people_updated_by_user_id ON public.retirement_plan_people USING btree (updated_by_user_id);

COMMENT ON TABLE public.retirement_plan_people IS 'A person a plan models, with their work, salary and Social Security choices; a scenario''s row overrides the base''s fields it lists in overridden_fields.';
COMMENT ON COLUMN public.retirement_plan_people.overridden_fields IS 'In a scenario''s row: the fields it overrides (overriddenFieldsAfter in @nuggets/shared); its other fields are the base row''s, or the defaults. Empty in a base plan''s row.';
COMMENT ON COLUMN public.retirement_plan_people.retirement_age_months IS 'The age they retire at, in months; NULL is already retired or not working.';
COMMENT ON COLUMN public.retirement_plan_people.salary_growth_percent IS 'Real salary growth a year, above inflation.';
COMMENT ON COLUMN public.retirement_plan_people.ss_benefit_at_fra IS 'The monthly Social Security benefit at full retirement age, in today''s dollars.';

-- A plan's accounts --------------------------------------------------------------------

CREATE TABLE public.retirement_account_settings (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    plan_id integer NOT NULL,
    account_id integer NOT NULL,
    included boolean DEFAULT true NOT NULL,
    annual_contribution numeric(12,2) DEFAULT 0 NOT NULL,
    annual_employer_contribution numeric(12,2) DEFAULT 0 NOT NULL,
    contribution_split jsonb,
    employer_contribution_treatment character varying(20) DEFAULT 'traditional'::character varying NOT NULL,
    expected_return_percent numeric(6,3),
    overridden_fields text[] DEFAULT '{}'::text[] NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_account_settings_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_account_settings_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_account_settings_plan_account_key UNIQUE (tenant_id, plan_id, account_id),
    CONSTRAINT retirement_account_settings_contributions_check CHECK (annual_contribution >= 0 AND annual_employer_contribution >= 0),
    CONSTRAINT retirement_account_settings_contribution_split_check CHECK ((jsonb_typeof(contribution_split) = 'object'::text)),
    CONSTRAINT retirement_account_settings_employer_treatment_check CHECK (((employer_contribution_treatment)::text = ANY (ARRAY[('traditional'::character varying)::text, ('roth'::character varying)::text]))),
    CONSTRAINT retirement_account_settings_return_check CHECK (expected_return_percent BETWEEN -50 AND 50),
    CONSTRAINT retirement_account_settings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_account_settings_plan_id_fkey FOREIGN KEY (tenant_id, plan_id)
        REFERENCES public.retirement_plans(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_account_settings_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_account_settings_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_account_settings_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_retirement_account_settings_account_id ON public.retirement_account_settings USING btree (account_id);
CREATE INDEX idx_retirement_account_settings_created_by_user_id ON public.retirement_account_settings USING btree (created_by_user_id);
CREATE INDEX idx_retirement_account_settings_updated_by_user_id ON public.retirement_account_settings USING btree (updated_by_user_id);

COMMENT ON TABLE public.retirement_account_settings IS 'A plan''s choices for one account: included, contributions and a return override; a scenario''s row overrides the base''s fields it lists in overridden_fields.';
COMMENT ON COLUMN public.retirement_account_settings.overridden_fields IS 'In a scenario''s row: the fields it overrides (overriddenFieldsAfter in @nuggets/shared); its other fields are the base row''s, or the defaults. Empty in a base plan''s row.';
COMMENT ON COLUMN public.retirement_account_settings.annual_contribution IS 'The member''s own contribution a year, stopping at the owner''s retirement.';
COMMENT ON COLUMN public.retirement_account_settings.contribution_split IS 'For a mixed account: the member''s own contribution by treatment, in percent (as accounts.tax_split); NULL uses the account''s tax_split.';
COMMENT ON COLUMN public.retirement_account_settings.employer_contribution_treatment IS 'Where the employer''s contribution goes in a workplace account: traditional (pre-tax) or roth.';
COMMENT ON COLUMN public.retirement_account_settings.expected_return_percent IS 'A nominal annual return that overrides the one from the allocation.';

-- A plan's spending: a fate per budget item ---------------------------------------------

CREATE TABLE public.retirement_spending_items (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    plan_id integer NOT NULL,
    budget_item_id integer NOT NULL,
    fate character varying(20) NOT NULL,
    amount_basis character varying(20) DEFAULT 'actual' NOT NULL,
    custom_monthly_amount numeric(12,2),
    change_percent numeric(7,2),
    milestone_kind character varying(20),
    milestone_person_id integer,
    milestone_age_years integer,
    milestone_date date,
    inflation_class character varying(20) DEFAULT 'general' NOT NULL,
    follows_curve boolean DEFAULT false NOT NULL,
    overridden_fields text[] DEFAULT '{}'::text[] NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_spending_items_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_spending_items_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_spending_items_plan_item_key UNIQUE (tenant_id, plan_id, budget_item_id),
    CONSTRAINT retirement_spending_items_fate_check CHECK (((fate)::text = ANY (ARRAY[('continues'::character varying)::text, ('changes'::character varying)::text, ('ends'::character varying)::text, ('starts'::character varying)::text, ('excluded'::character varying)::text]))),
    CONSTRAINT retirement_spending_items_amount_basis_check CHECK (((amount_basis)::text = ANY (ARRAY[('actual'::character varying)::text, ('planned'::character varying)::text, ('custom'::character varying)::text]))),
    CONSTRAINT retirement_spending_items_milestone_kind_check CHECK (((milestone_kind)::text = ANY (ARRAY[('retirement'::character varying)::text, ('person_age'::character varying)::text, ('date'::character varying)::text]))),
    CONSTRAINT retirement_spending_items_inflation_class_check CHECK (((inflation_class)::text = ANY (ARRAY[('general'::character varying)::text, ('healthcare'::character varying)::text, ('education'::character varying)::text, ('none'::character varying)::text]))),
    CONSTRAINT retirement_spending_items_custom_check CHECK ((amount_basis = 'custom') = (custom_monthly_amount IS NOT NULL) AND custom_monthly_amount >= 0),
    CONSTRAINT retirement_spending_items_change_check CHECK ((fate = 'changes') = (change_percent IS NOT NULL) AND change_percent BETWEEN -100 AND 1000),
    CONSTRAINT retirement_spending_items_milestone_check CHECK ((((fate)::text = ANY (ARRAY[('changes'::character varying)::text, ('ends'::character varying)::text, ('starts'::character varying)::text])) = (milestone_kind IS NOT NULL))),
    CONSTRAINT retirement_spending_items_milestone_fields_check CHECK (
        CASE milestone_kind
            WHEN 'retirement' THEN milestone_age_years IS NULL AND milestone_date IS NULL
            WHEN 'person_age' THEN milestone_person_id IS NOT NULL AND milestone_age_years IS NOT NULL AND milestone_date IS NULL
            WHEN 'date' THEN milestone_date IS NOT NULL AND milestone_person_id IS NULL AND milestone_age_years IS NULL
            ELSE milestone_person_id IS NULL AND milestone_age_years IS NULL AND milestone_date IS NULL
        END
    ),
    CONSTRAINT retirement_spending_items_milestone_age_check CHECK (milestone_age_years BETWEEN 0 AND 120),
    CONSTRAINT retirement_spending_items_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_spending_items_plan_id_fkey FOREIGN KEY (tenant_id, plan_id)
        REFERENCES public.retirement_plans(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_spending_items_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_spending_items_milestone_person_id_fkey FOREIGN KEY (tenant_id, milestone_person_id)
        REFERENCES public.household_people(tenant_id, id),
    CONSTRAINT retirement_spending_items_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_spending_items_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_retirement_spending_items_budget_item_id ON public.retirement_spending_items USING btree (budget_item_id);
CREATE INDEX idx_retirement_spending_items_milestone_person_id ON public.retirement_spending_items USING btree (milestone_person_id);
CREATE INDEX idx_retirement_spending_items_created_by_user_id ON public.retirement_spending_items USING btree (created_by_user_id);
CREATE INDEX idx_retirement_spending_items_updated_by_user_id ON public.retirement_spending_items USING btree (updated_by_user_id);

COMMENT ON TABLE public.retirement_spending_items IS 'A plan''s fate for one budget item (continues, changes, ends, starts or excluded) and the milestone it happens at; a scenario''s row overrides the base''s fields it lists in overridden_fields. Items without a row take the default fate.';
COMMENT ON COLUMN public.retirement_spending_items.overridden_fields IS 'In a scenario''s row: the fields it overrides (overriddenFieldsAfter in @nuggets/shared); its other fields are the base row''s, or the defaults. Empty in a base plan''s row.';
COMMENT ON COLUMN public.retirement_spending_items.milestone_person_id IS 'For a retirement milestone, whose retirement (NULL: the household''s retirement, when the last of the plan''s working people retires); for a person_age one, whose age.';
COMMENT ON COLUMN public.retirement_spending_items.follows_curve IS 'After retirement, the item follows the plan''s spending curve.';

-- A plan's cash flows ------------------------------------------------------------------

CREATE TABLE public.retirement_cash_flows (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    plan_id integer NOT NULL,
    name character varying(100) NOT NULL,
    direction character varying(10) NOT NULL,
    kind character varying(20) NOT NULL,
    amount numeric(12,2) NOT NULL,
    frequency character varying(10) NOT NULL,
    every_n_years integer,
    start_kind character varying(20) DEFAULT 'now' NOT NULL,
    start_person_id integer,
    start_age_years integer,
    start_date date,
    end_kind character varying(20) DEFAULT 'never' NOT NULL,
    end_person_id integer,
    end_age_years integer,
    end_date date,
    inflation_class character varying(20) DEFAULT 'general' NOT NULL,
    cola_percent numeric(6,3),
    essential boolean DEFAULT true NOT NULL,
    owner_person_id integer,
    taxable boolean DEFAULT true NOT NULL,
    overrides_cash_flow_id integer,
    excluded boolean DEFAULT false NOT NULL,
    overridden_fields text[] DEFAULT '{}'::text[] NOT NULL,
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT retirement_cash_flows_uuid_key UNIQUE (uuid),
    CONSTRAINT retirement_cash_flows_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT retirement_cash_flows_plan_override_key UNIQUE (tenant_id, plan_id, overrides_cash_flow_id),
    CONSTRAINT retirement_cash_flows_direction_check CHECK (((direction)::text = ANY (ARRAY[('income'::character varying)::text, ('expense'::character varying)::text]))),
    CONSTRAINT retirement_cash_flows_kind_check CHECK (((kind)::text = ANY (ARRAY[('expense'::character varying)::text, ('pension'::character varying)::text, ('annuity'::character varying)::text, ('rental'::character varying)::text, ('part_time'::character varying)::text, ('windfall'::character varying)::text, ('other'::character varying)::text]))),
    CONSTRAINT retirement_cash_flows_frequency_check CHECK (((frequency)::text = ANY (ARRAY[('once'::character varying)::text, ('monthly'::character varying)::text, ('annual'::character varying)::text]))),
    CONSTRAINT retirement_cash_flows_start_kind_check CHECK (((start_kind)::text = ANY (ARRAY[('now'::character varying)::text, ('retirement'::character varying)::text, ('person_age'::character varying)::text, ('date'::character varying)::text]))),
    CONSTRAINT retirement_cash_flows_end_kind_check CHECK (((end_kind)::text = ANY (ARRAY[('never'::character varying)::text, ('retirement'::character varying)::text, ('person_age'::character varying)::text, ('date'::character varying)::text]))),
    CONSTRAINT retirement_cash_flows_inflation_class_check CHECK (((inflation_class)::text = ANY (ARRAY[('general'::character varying)::text, ('healthcare'::character varying)::text, ('education'::character varying)::text, ('none'::character varying)::text]))),
    CONSTRAINT retirement_cash_flows_amount_check CHECK (amount >= 0),
    CONSTRAINT retirement_cash_flows_every_n_years_check CHECK (every_n_years BETWEEN 1 AND 100),
    CONSTRAINT retirement_cash_flows_repeat_check CHECK (((every_n_years IS NULL) OR ((frequency)::text = ANY (ARRAY[('once'::character varying)::text, ('annual'::character varying)::text])))),
    CONSTRAINT retirement_cash_flows_once_check CHECK (frequency <> 'once' OR end_kind = 'never' OR every_n_years IS NOT NULL),
    CONSTRAINT retirement_cash_flows_start_fields_check CHECK (
        CASE start_kind
            WHEN 'retirement' THEN start_age_years IS NULL AND start_date IS NULL
            WHEN 'person_age' THEN start_person_id IS NOT NULL AND start_age_years IS NOT NULL AND start_date IS NULL
            WHEN 'date' THEN start_date IS NOT NULL AND start_person_id IS NULL AND start_age_years IS NULL
            ELSE start_person_id IS NULL AND start_age_years IS NULL AND start_date IS NULL
        END
    ),
    CONSTRAINT retirement_cash_flows_end_fields_check CHECK (
        CASE end_kind
            WHEN 'retirement' THEN end_age_years IS NULL AND end_date IS NULL
            WHEN 'person_age' THEN end_person_id IS NOT NULL AND end_age_years IS NOT NULL AND end_date IS NULL
            WHEN 'date' THEN end_date IS NOT NULL AND end_person_id IS NULL AND end_age_years IS NULL
            ELSE end_person_id IS NULL AND end_age_years IS NULL AND end_date IS NULL
        END
    ),
    CONSTRAINT retirement_cash_flows_start_age_check CHECK (start_age_years BETWEEN 0 AND 120),
    CONSTRAINT retirement_cash_flows_end_age_check CHECK (end_age_years BETWEEN 0 AND 120),
    CONSTRAINT retirement_cash_flows_cola_check CHECK (cola_percent BETWEEN -20 AND 20),
    CONSTRAINT retirement_cash_flows_excluded_check CHECK (NOT excluded OR overrides_cash_flow_id IS NOT NULL),
    CONSTRAINT retirement_cash_flows_not_own_override_check CHECK (overrides_cash_flow_id <> id),
    CONSTRAINT retirement_cash_flows_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT retirement_cash_flows_plan_id_fkey FOREIGN KEY (tenant_id, plan_id)
        REFERENCES public.retirement_plans(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_cash_flows_overrides_cash_flow_id_fkey FOREIGN KEY (tenant_id, overrides_cash_flow_id)
        REFERENCES public.retirement_cash_flows(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT retirement_cash_flows_start_person_id_fkey FOREIGN KEY (tenant_id, start_person_id)
        REFERENCES public.household_people(tenant_id, id),
    CONSTRAINT retirement_cash_flows_end_person_id_fkey FOREIGN KEY (tenant_id, end_person_id)
        REFERENCES public.household_people(tenant_id, id),
    CONSTRAINT retirement_cash_flows_owner_person_id_fkey FOREIGN KEY (tenant_id, owner_person_id)
        REFERENCES public.household_people(tenant_id, id),
    CONSTRAINT retirement_cash_flows_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT retirement_cash_flows_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_retirement_cash_flows_overrides_cash_flow_id ON public.retirement_cash_flows USING btree (overrides_cash_flow_id);
CREATE INDEX idx_retirement_cash_flows_start_person_id ON public.retirement_cash_flows USING btree (start_person_id);
CREATE INDEX idx_retirement_cash_flows_end_person_id ON public.retirement_cash_flows USING btree (end_person_id);
CREATE INDEX idx_retirement_cash_flows_owner_person_id ON public.retirement_cash_flows USING btree (owner_person_id);
CREATE INDEX idx_retirement_cash_flows_created_by_user_id ON public.retirement_cash_flows USING btree (created_by_user_id);
CREATE INDEX idx_retirement_cash_flows_updated_by_user_id ON public.retirement_cash_flows USING btree (updated_by_user_id);

COMMENT ON TABLE public.retirement_cash_flows IS 'A plan''s future income or spending that isn''t a budget item, in today''s dollars. A scenario''s flow with overrides_cash_flow_id overrides that base flow''s fields it lists in overridden_fields, or removes it when excluded.';
COMMENT ON COLUMN public.retirement_cash_flows.overridden_fields IS 'In a scenario''s change of a base flow (overrides_cash_flow_id): the fields it overrides (overriddenFieldsAfter in @nuggets/shared); its other fields are the base flow''s. Empty otherwise.';
COMMENT ON COLUMN public.retirement_cash_flows.every_n_years IS 'For a once or annual flow that repeats every N years.';
COMMENT ON COLUMN public.retirement_cash_flows.cola_percent IS 'A nominal yearly increase (a pension''s COLA); NULL follows inflation.';

-- Row-level security, grants and updated_at ----------------------------------------------

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['household_people', 'retirement_plans', 'retirement_plan_people',
                             'retirement_account_settings', 'retirement_spending_items', 'retirement_cash_flows'] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON public.%I USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()))',
                       t || '_tenant_isolation', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO nuggets_app', t);
        EXECUTE format('GRANT SELECT, USAGE ON SEQUENCE public.%I TO nuggets_app', t || '_id_seq');
        EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column()',
                       'update_' || t || '_updated_at', t);
    END LOOP;
END;
$$;

GRANT ALL ON FUNCTION public.retirement_plans_one_level() TO nuggets_app;

-- === DOWN ===

DROP TABLE public.retirement_cash_flows;
DROP TABLE public.retirement_spending_items;
DROP TABLE public.retirement_account_settings;
DROP TABLE public.retirement_plan_people;
DROP TABLE public.retirement_plans;
DROP FUNCTION public.retirement_plans_one_level();
DROP INDEX public.idx_accounts_owner_person_id;
ALTER TABLE public.accounts
    DROP CONSTRAINT accounts_owner_person_id_fkey,
    DROP CONSTRAINT accounts_asset_mix_check,
    DROP CONSTRAINT accounts_tax_split_mixed_check,
    DROP CONSTRAINT accounts_tax_split_check,
    DROP CONSTRAINT accounts_tax_treatment_check,
    DROP COLUMN use_look_through,
    DROP COLUMN asset_mix_as_of,
    DROP COLUMN asset_mix,
    DROP COLUMN tax_split_as_of,
    DROP COLUMN tax_split,
    DROP COLUMN owner_person_id,
    DROP COLUMN tax_treatment;
DROP TABLE public.household_people;
