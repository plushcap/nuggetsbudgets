-- Migration: close periods in order
-- Created: 2026-11-15T20:15:00.000Z
--
-- Budget periods are closed oldest first, and a ledger admin may close every earlier month "as
-- it is", without its close-out checks (a ledger that never closed a month would otherwise have
-- to repair each one first). closed_unchecked says a period was closed that way: set by that
-- close, false after a close that made the checks, and after a reopening.
--
-- The Home page warns about what arrived in a closed month after it was closed, not about
-- everything that was left unreviewed in it. A new row's created_at says when it arrived;
-- closed_period_changed_at is the instant a bank sync last brought the row into a closed month
-- (filed under no period) or changed the amount of a row filed under a closed period (which it
-- puts up for review), NULL when none did.
--
-- A boolean with a constant default and a nullable column without one: neither rewrites its
-- table nor checks existing rows.

ALTER TABLE public.budget_period
    ADD COLUMN closed_unchecked boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.budget_period.closed_unchecked IS 'Whether the period was closed as it was, without its close-out checks (an admin closing every earlier month); false while it is open.';

ALTER TABLE public.transactions
    ADD COLUMN closed_period_changed_at timestamp with time zone;

COMMENT ON COLUMN public.transactions.closed_period_changed_at IS 'When a bank sync last brought this row into a closed budget period''s month, or changed its amount while its period was closed; NULL when none did.';

-- === DOWN ===

ALTER TABLE public.transactions
    DROP COLUMN closed_period_changed_at;

ALTER TABLE public.budget_period
    DROP COLUMN closed_unchecked;
