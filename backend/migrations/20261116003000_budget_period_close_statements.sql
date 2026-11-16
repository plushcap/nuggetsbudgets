-- Migration: budget period close statements
-- Created: 2026-11-16T00:30:00.000Z
--
-- A closed month's close-out statement, saved when it is closed: the checks, the period
-- statement, the zero-balance accounts and the envelope reconciliation as they stood then
-- (closeOutStatementSchema in @nuggets/shared, money in whole cents). The Close-out page shows
-- it for the closed month instead of working the figures out again: the account side moves
-- with what closing doesn't lock (an unfiled transaction dated in the month, an account made an
-- envelope or zero-balance account, or no longer one, hidden or closed).
--
-- One row per period, written in the transaction that closes it and under its locks (a close,
-- or closing every earlier month as it is), replaced by a close after a reopen, and deleted by
-- the reopen. closed_at is the close it belongs to (budget_period.closed_at), so a row of
-- another close is never read as this one's. Periods closed before this migration have none:
-- their figures were today's when they were closed, and today's figures are all there is.
--
-- A new, empty table: no rewrite, nothing to check.

CREATE TABLE public.budget_period_close_statements (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    budget_period_id integer NOT NULL,
    closed_at timestamp with time zone NOT NULL,
    statement jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT budget_period_close_statements_uuid_key UNIQUE (uuid),
    CONSTRAINT budget_period_close_statements_period_key UNIQUE (tenant_id, budget_period_id),
    CONSTRAINT budget_period_close_statements_statement_check CHECK (jsonb_typeof(statement) = 'object'),
    CONSTRAINT budget_period_close_statements_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT budget_period_close_statements_budget_period_id_fkey FOREIGN KEY (tenant_id, budget_period_id)
        REFERENCES public.budget_period(tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE public.budget_period_close_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_period_close_statements FORCE ROW LEVEL SECURITY;

CREATE POLICY budget_period_close_statements_tenant_isolation ON public.budget_period_close_statements
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.budget_period_close_statements TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.budget_period_close_statements_id_seq TO nuggets_app;

COMMENT ON TABLE public.budget_period_close_statements IS 'A closed budget period''s close-out statement as it stood at the close, which its Close-out page shows; one per closed period, deleted by a reopen.';
COMMENT ON COLUMN public.budget_period_close_statements.closed_at IS 'The close it was saved by: the period''s closed_at then.';
COMMENT ON COLUMN public.budget_period_close_statements.statement IS 'The statement (closeOutStatementSchema in @nuggets/shared): the checks, the period statement, the zero-balance accounts, the envelope reconciliation and savings transfer, money in whole cents.';

-- === DOWN ===

DROP TABLE public.budget_period_close_statements;
