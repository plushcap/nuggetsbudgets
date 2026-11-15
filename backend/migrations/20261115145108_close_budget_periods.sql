-- Migration: close budget periods
-- Created: 2026-11-15T14:51:08.000Z
--
-- A member closes a month once its close-out steps are done: its budget and the transactions
-- filed under it are then read-only, until a ledger admin reopens it. closed_at is the instant
-- it was closed (NULL while it is open) and closed_by who closed it; reopened_at and
-- reopened_by keep the last reopening, through a later close. The users go with ON DELETE
-- SET NULL, as every audit column does.
--
-- Four nullable columns without defaults: no rewrite, and no check of existing rows. Each
-- user column has an index, as every foreign key does (a user's delete looks its rows up);
-- the table has a row per month, so building them holds its lock for no time at all.

ALTER TABLE public.budget_period
    ADD COLUMN closed_at timestamp with time zone,
    ADD COLUMN closed_by integer,
    ADD COLUMN reopened_at timestamp with time zone,
    ADD COLUMN reopened_by integer;

COMMENT ON COLUMN public.budget_period.closed_at IS 'When the period was closed, which makes its budget and its transactions read-only; NULL while it is open.';
COMMENT ON COLUMN public.budget_period.closed_by IS 'Who closed the period; NULL while it is open (an audit column, never used for access).';
COMMENT ON COLUMN public.budget_period.reopened_at IS 'When an admin last reopened the period; NULL when it never was.';
COMMENT ON COLUMN public.budget_period.reopened_by IS 'Who last reopened the period (an audit column, never used for access).';

-- NOT VALID, then validated: the columns are new, so every row passes, and the validation
-- takes a lock that lets writes through.
ALTER TABLE public.budget_period
    ADD CONSTRAINT budget_period_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES public.users(id) ON DELETE SET NULL NOT VALID,
    ADD CONSTRAINT budget_period_reopened_by_fkey FOREIGN KEY (reopened_by) REFERENCES public.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.budget_period VALIDATE CONSTRAINT budget_period_closed_by_fkey;
ALTER TABLE public.budget_period VALIDATE CONSTRAINT budget_period_reopened_by_fkey;

CREATE INDEX idx_budget_period_closed_by ON public.budget_period USING btree (closed_by);
CREATE INDEX idx_budget_period_reopened_by ON public.budget_period USING btree (reopened_by);

-- === DOWN ===

DROP INDEX public.idx_budget_period_reopened_by;
DROP INDEX public.idx_budget_period_closed_by;

ALTER TABLE public.budget_period
    DROP CONSTRAINT budget_period_reopened_by_fkey,
    DROP CONSTRAINT budget_period_closed_by_fkey,
    DROP COLUMN reopened_by,
    DROP COLUMN reopened_at,
    DROP COLUMN closed_by,
    DROP COLUMN closed_at;
