-- How to download an account's statements from the bank's site: steps an agent or a person wrote
-- down, beside the page they start from (statements_url).
ALTER TABLE public.accounts ADD COLUMN statement_instructions text;
COMMENT ON COLUMN public.accounts.statement_instructions IS 'How to download the account''s statements from the bank''s page (statements_url), step by step.';

-- === DOWN ===

ALTER TABLE public.accounts DROP COLUMN statement_instructions;
