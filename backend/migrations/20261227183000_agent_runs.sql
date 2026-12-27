-- Agent runs: what an agent did in one run, logged once at its end and never answered. Agent Chat
-- held these as conversations of their own ("summary"), among those that ask something. A
-- conversation may name the run it came from or is about (conversations.agent_run_id).

CREATE TABLE public.agent_runs (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    agent_id integer,
    on_behalf_of_user_id integer,
    agent_name text NOT NULL,
    title character varying(200) NOT NULL,
    summary text NOT NULL,
    left_alone text,
    worth_knowing text,
    idempotency_key character varying(100),
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT agent_runs_uuid_key UNIQUE (uuid),
    CONSTRAINT agent_runs_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT agent_runs_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT agent_runs_agent_id_fkey FOREIGN KEY (tenant_id, agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE SET NULL (agent_id),
    CONSTRAINT agent_runs_on_behalf_of_user_id_fkey FOREIGN KEY (on_behalf_of_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX idx_agent_runs_created ON public.agent_runs USING btree (tenant_id, created_at DESC, id DESC);
CREATE INDEX idx_agent_runs_agent ON public.agent_runs USING btree (tenant_id, agent_id);
CREATE INDEX idx_agent_runs_on_behalf_of_user_id ON public.agent_runs USING btree (on_behalf_of_user_id);
CREATE UNIQUE INDEX agent_runs_idempotency_key ON public.agent_runs USING btree (tenant_id, agent_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);

COMMENT ON TABLE public.agent_runs IS 'What an agent did in one run, logged at its end. It waits on nobody; what it asked is a conversation of its own.';
COMMENT ON COLUMN public.agent_runs.agent_name IS 'The agent''s name when it ran, kept for when it is gone.';
COMMENT ON COLUMN public.agent_runs.idempotency_key IS 'The key the agent sent with it: the same key from the same agent again is the same run.';

ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_runs_tenant_isolation ON public.agent_runs
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_runs TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.agent_runs_id_seq TO nuggets_app;

CREATE TABLE public.agent_run_items (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    run_id integer NOT NULL,
    record_type character varying(20) NOT NULL,
    label text NOT NULL,
    record_date date,
    amount numeric(12,2),
    filed_under text,
    filed_budget_item_id integer,
    note text,
    transaction_id integer,
    account_id integer,
    merchant_id integer,
    budget_item_id integer,
    paycheck_id integer,
    attachment_id integer,
    CONSTRAINT agent_run_items_uuid_key UNIQUE (uuid),
    -- One record at most, of the item's type; none once the record is deleted.
    CONSTRAINT agent_run_items_record_check CHECK (
        CASE (record_type)::text
            WHEN 'transaction'::text THEN num_nonnulls(account_id, merchant_id, budget_item_id, paycheck_id, attachment_id) = 0
            WHEN 'account'::text THEN num_nonnulls(transaction_id, merchant_id, budget_item_id, paycheck_id, attachment_id) = 0
            WHEN 'merchant'::text THEN num_nonnulls(transaction_id, account_id, budget_item_id, paycheck_id, attachment_id) = 0
            WHEN 'budget_item'::text THEN num_nonnulls(transaction_id, account_id, merchant_id, paycheck_id, attachment_id) = 0
            WHEN 'paycheck'::text THEN num_nonnulls(transaction_id, account_id, merchant_id, budget_item_id, attachment_id) = 0
            WHEN 'document'::text THEN num_nonnulls(transaction_id, account_id, merchant_id, budget_item_id, paycheck_id) = 0
            ELSE false
        END),
    CONSTRAINT agent_run_items_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT agent_run_items_run_id_fkey FOREIGN KEY (tenant_id, run_id)
        REFERENCES public.agent_runs(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT agent_run_items_filed_budget_item_id_fkey FOREIGN KEY (tenant_id, filed_budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE SET NULL (filed_budget_item_id),
    CONSTRAINT agent_run_items_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE SET NULL (transaction_id),
    CONSTRAINT agent_run_items_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE SET NULL (account_id),
    CONSTRAINT agent_run_items_merchant_id_fkey FOREIGN KEY (tenant_id, merchant_id)
        REFERENCES public.merchants(tenant_id, id) ON DELETE SET NULL (merchant_id),
    CONSTRAINT agent_run_items_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE SET NULL (budget_item_id),
    CONSTRAINT agent_run_items_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE SET NULL (paycheck_id),
    CONSTRAINT agent_run_items_attachment_id_fkey FOREIGN KEY (tenant_id, attachment_id)
        REFERENCES public.attachments(tenant_id, id) ON DELETE SET NULL (attachment_id)
);
CREATE INDEX idx_agent_run_items_run ON public.agent_run_items USING btree (tenant_id, run_id);
CREATE INDEX idx_agent_run_items_filed_budget_item ON public.agent_run_items USING btree (tenant_id, filed_budget_item_id) WHERE (filed_budget_item_id IS NOT NULL);
CREATE INDEX idx_agent_run_items_transaction ON public.agent_run_items USING btree (tenant_id, transaction_id) WHERE (transaction_id IS NOT NULL);
CREATE INDEX idx_agent_run_items_account ON public.agent_run_items USING btree (tenant_id, account_id) WHERE (account_id IS NOT NULL);
CREATE INDEX idx_agent_run_items_merchant ON public.agent_run_items USING btree (tenant_id, merchant_id) WHERE (merchant_id IS NOT NULL);
CREATE INDEX idx_agent_run_items_budget_item ON public.agent_run_items USING btree (tenant_id, budget_item_id) WHERE (budget_item_id IS NOT NULL);
CREATE INDEX idx_agent_run_items_paycheck ON public.agent_run_items USING btree (tenant_id, paycheck_id) WHERE (paycheck_id IS NOT NULL);
CREATE INDEX idx_agent_run_items_attachment ON public.agent_run_items USING btree (tenant_id, attachment_id) WHERE (attachment_id IS NOT NULL);

COMMENT ON TABLE public.agent_run_items IS 'A record an agent worked on in a run, as it stood when the run was logged. Deleting the record leaves the row with its name and nothing to open.';
COMMENT ON COLUMN public.agent_run_items.label IS 'The record''s name when the run was logged, as record_date and amount are its day and amount then. No budget or balance reads them.';
COMMENT ON COLUMN public.agent_run_items.filed_under IS 'The name of the budget item a transaction was filed under when the run was logged, or the names of its splits''.';
COMMENT ON COLUMN public.agent_run_items.filed_budget_item_id IS 'That budget item, to tell whether the transaction has moved since; null where its splits were in several.';
COMMENT ON COLUMN public.agent_run_items.note IS 'What the agent said of it.';

ALTER TABLE public.agent_run_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_run_items FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_run_items_tenant_isolation ON public.agent_run_items
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agent_run_items TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.agent_run_items_id_seq TO nuggets_app;

ALTER TABLE public.conversations ADD COLUMN agent_run_id integer;
ALTER TABLE public.conversations ADD CONSTRAINT conversations_agent_run_id_fkey FOREIGN KEY (tenant_id, agent_run_id)
    REFERENCES public.agent_runs(tenant_id, id) ON DELETE SET NULL (agent_run_id);
CREATE INDEX idx_conversations_agent_run ON public.conversations USING btree (tenant_id, agent_run_id) WHERE (agent_run_id IS NOT NULL);
COMMENT ON COLUMN public.conversations.agent_run_id IS 'The agent''s run it came from, or is about.';

-- The summaries agents posted so far -------------------------------------------------------

-- Each becomes a run with the conversation's uuid, its words and its records as they are now, and
-- the conversation is about that run, and closed unless it waits on a person.
INSERT INTO public.agent_runs (tenant_id, uuid, agent_id, on_behalf_of_user_id, agent_name, title, summary, created_at)
SELECT c.tenant_id, c.uuid, m.agent_id, m.on_behalf_of_user_id, m.author_name,
       COALESCE(NULLIF(btrim(c.topic), ''), NULLIF(left(btrim(split_part(btrim(replace(m.body, '**', ''), E' \t\r\n'), E'\n', 1)), 200), ''), m.author_name), m.body, m.created_at
  FROM public.conversations c
  JOIN public.conversation_messages m ON m.tenant_id = c.tenant_id AND m.conversation_id = c.id AND m.seq = 1
 WHERE m.author_kind = 'agent' AND m.kind = 'summary'
 ORDER BY m.created_at, c.id;

INSERT INTO public.agent_run_items (tenant_id, run_id, record_type, label, record_date, amount, filed_under, filed_budget_item_id,
                                    transaction_id, account_id, merchant_id, budget_item_id, paycheck_id, attachment_id)
SELECT l.tenant_id, r.id, l.record_type, l.label, COALESCE(t.transaction_date, p.pay_date), COALESCE(t.amount, p.net_pay), filed.names, filed.id,
       l.transaction_id, l.account_id, l.merchant_id, l.budget_item_id, l.paycheck_id, l.attachment_id
  FROM public.agent_runs r
  JOIN public.conversations c ON c.uuid = r.uuid
  JOIN public.conversation_messages m ON m.tenant_id = c.tenant_id AND m.conversation_id = c.id AND m.seq = 1
  JOIN public.conversation_message_links l ON l.tenant_id = m.tenant_id AND l.message_id = m.id
  LEFT JOIN public.transactions t ON t.tenant_id = l.tenant_id AND t.id = l.transaction_id
  LEFT JOIN LATERAL (
       SELECT string_agg(DISTINCT b.name, ', ') AS names, CASE WHEN count(DISTINCT b.id) = 1 THEN min(b.id) END AS id
         FROM public.transactions s JOIN public.budget_items b ON b.tenant_id = s.tenant_id AND b.id = s.budget_item_id
        WHERE s.tenant_id = t.tenant_id AND (s.id = t.id OR s.parent_transaction_id = t.id)) filed ON true
  LEFT JOIN public.paychecks p ON p.tenant_id = l.tenant_id AND p.id = l.paycheck_id
 ORDER BY r.id, l.id;

UPDATE public.conversations c SET agent_run_id = r.id FROM public.agent_runs r WHERE r.uuid = c.uuid;

-- One that waits on a person, or on people since its agents have had their six turns in a row, has
-- something to answer in it, so it stays open. An agent still finds what it has yet to read in its inbox, closed or not.
UPDATE public.conversations c
   SET closed_at = now()
 WHERE c.agent_run_id IS NOT NULL AND c.closed_at IS NULL AND c.agent_turns < 6
   AND NOT EXISTS (SELECT 1 FROM public.conversation_waits w WHERE w.tenant_id = c.tenant_id AND w.conversation_id = c.id AND w.agent_id IS NULL);

-- === DOWN ===

-- The summaries are conversations still; those the UP closed (nobody else closes one without a
-- name) open again. The runs logged since are lost.
UPDATE public.conversations c
   SET closed_at = NULL
  FROM public.agent_runs r
 WHERE r.uuid = c.uuid AND c.closed_by_user_id IS NULL AND c.closed_by_agent_id IS NULL;

DROP INDEX public.idx_conversations_agent_run;
ALTER TABLE public.conversations DROP COLUMN agent_run_id;
DROP TABLE public.agent_run_items;
DROP TABLE public.agent_runs;
