-- The page of the bank's own site where an account's statements are downloaded, opened from the
-- Accounts list and the account's page.
ALTER TABLE public.accounts ADD COLUMN statements_url character varying(2048);
COMMENT ON COLUMN public.accounts.statements_url IS 'The bank''s page to download the account''s statements from.';

-- === DOWN ===

ALTER TABLE public.accounts DROP COLUMN statements_url;
