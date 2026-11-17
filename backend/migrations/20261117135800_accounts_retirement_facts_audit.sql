-- Migration: who last changed an account's retirement facts
-- Created: 2026-11-17T13:58:00.000Z
--
-- An account's retirement facts (tax_treatment, owner_person_id, tax_split and its date,
-- asset_mix and its date, use_look_through) change every plan and scenario of the ledger, and
-- the accounts table records no editor. These say who changed them last, and when:
--
--  - retirement_facts_updated_by_user_id: the user (NULL once their account is deleted);
--  - retirement_facts_updated_at: the instant.
--
-- Both NULL until a change of the facts. Two nullable columns, no default: no rewrite. The index
-- is the foreign key's (a user's deletion sets it NULL).

ALTER TABLE public.accounts
    ADD COLUMN retirement_facts_updated_by_user_id integer,
    ADD COLUMN retirement_facts_updated_at timestamp with time zone,
    ADD CONSTRAINT accounts_retirement_facts_updated_by_user_id_fkey FOREIGN KEY (retirement_facts_updated_by_user_id)
        REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX idx_accounts_retirement_facts_updated_by_user_id ON public.accounts USING btree (retirement_facts_updated_by_user_id);

COMMENT ON COLUMN public.accounts.retirement_facts_updated_by_user_id IS 'Who last changed the account''s retirement facts (tax treatment, owner, tax split, asset mix, look-through); NULL before any change.';
COMMENT ON COLUMN public.accounts.retirement_facts_updated_at IS 'When the account''s retirement facts were last changed; NULL before any change.';

-- === DOWN ===

DROP INDEX public.idx_accounts_retirement_facts_updated_by_user_id;
ALTER TABLE public.accounts
    DROP CONSTRAINT accounts_retirement_facts_updated_by_user_id_fkey,
    DROP COLUMN retirement_facts_updated_at,
    DROP COLUMN retirement_facts_updated_by_user_id;
