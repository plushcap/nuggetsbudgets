-- Agent Chat: conversations between a tenant's people and its named agents, in place of the notes
-- (annotations) that hung off one transaction each.
--
-- An MCP token now belongs to a named agent (agents), which outlives it: every post made with the
-- token is that agent's, on behalf of the token's user. A conversation is a run of messages with
-- reactions, links to records and detail cards; conversation_waits says who has something to
-- answer in it, a person or an agent, and is each agent's inbox.
--
-- Every thread of annotations becomes a conversation with the thread's uuid, closed. The table
-- annotations stays as it is, written by nothing any more, so this can be undone; a later
-- migration drops it.

-- Agents ---------------------------------------------------------------------------------

CREATE TABLE public.agents (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    user_id integer,
    name character varying(60) NOT NULL,
    icon character varying(32) DEFAULT '🤖'::character varying NOT NULL,
    purpose text,
    is_default boolean DEFAULT false NOT NULL,
    retired_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT agents_uuid_key UNIQUE (uuid),
    CONSTRAINT agents_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT agents_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT agents_default_check CHECK (NOT (is_default AND retired_at IS NOT NULL)),
    CONSTRAINT agents_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT agents_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX agents_name_key ON public.agents USING btree (tenant_id, lower((name)::text)) WHERE (retired_at IS NULL);
CREATE UNIQUE INDEX agents_default_key ON public.agents USING btree (tenant_id) WHERE is_default;
CREATE INDEX idx_agents_user_id ON public.agents USING btree (user_id);

COMMENT ON TABLE public.agents IS 'A named agent of a tenant: who its MCP tokens post as in Agent Chat. It outlives its tokens and is retired, never deleted.';
COMMENT ON COLUMN public.agents.user_id IS 'The person it acts for, whose tokens it has. NULL once they are gone.';
COMMENT ON COLUMN public.agents.purpose IS 'What it does, in a line or two, for people and for the agent itself.';
COMMENT ON COLUMN public.agents.is_default IS 'Whether it answers a person''s message that names nobody; at most one of a tenant''s does.';

ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agents FORCE ROW LEVEL SECURITY;
CREATE POLICY agents_tenant_isolation ON public.agents
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.agents TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.agents_id_seq TO nuggets_app;
CREATE TRIGGER update_agents_updated_at BEFORE UPDATE ON public.agents
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.personal_access_tokens
    ADD COLUMN agent_id integer,
    ADD CONSTRAINT personal_access_tokens_agent_id_fkey FOREIGN KEY (tenant_id, agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE SET NULL (agent_id);
CREATE INDEX idx_personal_access_tokens_agent ON public.personal_access_tokens USING btree (tenant_id, agent_id);
-- The index above serves a tenant's tokens too.
DROP INDEX public.idx_personal_access_tokens_tenant_id;
COMMENT ON COLUMN public.personal_access_tokens.agent_id IS 'The agent it posts as. NULL only for a token that had stopped working before agents had names.';

-- Conversations --------------------------------------------------------------------------

CREATE TABLE public.conversations (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    topic character varying(200),
    last_seq integer DEFAULT 0 NOT NULL,
    agent_turns integer DEFAULT 0 NOT NULL,
    last_activity_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    closed_at timestamp with time zone,
    closed_by_user_id integer,
    closed_by_agent_id integer,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT conversations_uuid_key UNIQUE (uuid),
    CONSTRAINT conversations_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT conversations_closed_by_check CHECK (num_nonnulls(closed_by_user_id, closed_by_agent_id) <= 1 AND (closed_at IS NOT NULL OR num_nonnulls(closed_by_user_id, closed_by_agent_id) = 0)),
    CONSTRAINT conversations_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT conversations_closed_by_user_id_fkey FOREIGN KEY (closed_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT conversations_closed_by_agent_id_fkey FOREIGN KEY (tenant_id, closed_by_agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE SET NULL (closed_by_agent_id)
);
CREATE INDEX idx_conversations_activity ON public.conversations USING btree (tenant_id, last_activity_at DESC, id DESC);
CREATE INDEX idx_conversations_closed_by_user_id ON public.conversations USING btree (closed_by_user_id);
CREATE INDEX idx_conversations_closed_by_agent ON public.conversations USING btree (tenant_id, closed_by_agent_id);

COMMENT ON TABLE public.conversations IS 'A conversation in Agent Chat. Every member of the tenant sees every one.';
COMMENT ON COLUMN public.conversations.last_seq IS 'Goes up by one with each message and each reaction added. An agent says how far it has read by it.';
COMMENT ON COLUMN public.conversations.agent_turns IS 'Messages agents have posted in a row since a person last wrote or closed it. At the limit they post no more until one does.';

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY conversations_tenant_isolation ON public.conversations
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversations TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.conversations_id_seq TO nuggets_app;

CREATE TABLE public.conversation_messages (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    conversation_id integer NOT NULL,
    seq integer NOT NULL,
    kind character varying(20) DEFAULT 'message'::character varying NOT NULL,
    author_kind character varying(10) NOT NULL,
    author_user_id integer,
    agent_id integer,
    on_behalf_of_user_id integer,
    author_name text NOT NULL,
    typed_by_member boolean DEFAULT false NOT NULL,
    body text NOT NULL,
    cards jsonb,
    idempotency_key character varying(100),
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT conversation_messages_uuid_key UNIQUE (uuid),
    CONSTRAINT conversation_messages_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT conversation_messages_seq_key UNIQUE (tenant_id, conversation_id, seq),
    CONSTRAINT conversation_messages_kind_check CHECK (((kind)::text = ANY (ARRAY[('message'::character varying)::text, ('question'::character varying)::text, ('summary'::character varying)::text, ('heads_up'::character varying)::text]))),
    CONSTRAINT conversation_messages_author_check CHECK (
        CASE (author_kind)::text
            WHEN 'person'::text THEN agent_id IS NULL AND on_behalf_of_user_id IS NULL
            WHEN 'agent'::text THEN author_user_id IS NULL AND NOT typed_by_member
            WHEN 'system'::text THEN num_nonnulls(author_user_id, agent_id, on_behalf_of_user_id) = 0 AND NOT typed_by_member
            ELSE false
        END),
    CONSTRAINT conversation_messages_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT conversation_messages_conversation_id_fkey FOREIGN KEY (tenant_id, conversation_id)
        REFERENCES public.conversations(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT conversation_messages_agent_id_fkey FOREIGN KEY (tenant_id, agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE SET NULL (agent_id),
    CONSTRAINT conversation_messages_author_user_id_fkey FOREIGN KEY (author_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT conversation_messages_on_behalf_of_user_id_fkey FOREIGN KEY (on_behalf_of_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX conversation_messages_idempotency_key ON public.conversation_messages USING btree (tenant_id, agent_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX idx_conversation_messages_agent ON public.conversation_messages USING btree (tenant_id, agent_id);
CREATE INDEX idx_conversation_messages_author_user_id ON public.conversation_messages USING btree (author_user_id);
CREATE INDEX idx_conversation_messages_on_behalf_of_user_id ON public.conversation_messages USING btree (on_behalf_of_user_id);

COMMENT ON TABLE public.conversation_messages IS 'A message in a conversation, by a person, a named agent or Nuggets itself. The first (lowest seq) starts it.';
COMMENT ON COLUMN public.conversation_messages.author_name IS 'The author''s name as it was when they wrote, kept for when they are gone.';
COMMENT ON COLUMN public.conversation_messages.agent_id IS 'The agent that wrote it, from its token. NULL on an agent''s message from before agents had names: author_name is what it called itself.';
COMMENT ON COLUMN public.conversation_messages.typed_by_member IS 'Whether a member posted it from a signed-in browser: only such a message is a request an agent may act on.';
COMMENT ON COLUMN public.conversation_messages.cards IS 'Detail cards (an order, a list), shaped by chatCardSchema. No budget or balance reads their amounts.';
COMMENT ON COLUMN public.conversation_messages.idempotency_key IS 'The key an agent sent with it: the same key from the same agent again is the same message.';

ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_messages_tenant_isolation ON public.conversation_messages
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversation_messages TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.conversation_messages_id_seq TO nuggets_app;

CREATE TABLE public.conversation_message_links (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    message_id integer NOT NULL,
    record_type character varying(20) NOT NULL,
    label text NOT NULL,
    transaction_id integer,
    account_id integer,
    merchant_id integer,
    budget_item_id integer,
    paycheck_id integer,
    attachment_id integer,
    CONSTRAINT conversation_message_links_uuid_key UNIQUE (uuid),
    -- One record at most, of the link's type; none once the record is deleted.
    CONSTRAINT conversation_message_links_record_check CHECK (
        CASE (record_type)::text
            WHEN 'transaction'::text THEN num_nonnulls(account_id, merchant_id, budget_item_id, paycheck_id, attachment_id) = 0
            WHEN 'account'::text THEN num_nonnulls(transaction_id, merchant_id, budget_item_id, paycheck_id, attachment_id) = 0
            WHEN 'merchant'::text THEN num_nonnulls(transaction_id, account_id, budget_item_id, paycheck_id, attachment_id) = 0
            WHEN 'budget_item'::text THEN num_nonnulls(transaction_id, account_id, merchant_id, paycheck_id, attachment_id) = 0
            WHEN 'paycheck'::text THEN num_nonnulls(transaction_id, account_id, merchant_id, budget_item_id, attachment_id) = 0
            WHEN 'document'::text THEN num_nonnulls(transaction_id, account_id, merchant_id, budget_item_id, paycheck_id) = 0
            ELSE false
        END),
    CONSTRAINT conversation_message_links_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT conversation_message_links_message_id_fkey FOREIGN KEY (tenant_id, message_id)
        REFERENCES public.conversation_messages(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT conversation_message_links_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE SET NULL (transaction_id),
    CONSTRAINT conversation_message_links_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE SET NULL (account_id),
    CONSTRAINT conversation_message_links_merchant_id_fkey FOREIGN KEY (tenant_id, merchant_id)
        REFERENCES public.merchants(tenant_id, id) ON DELETE SET NULL (merchant_id),
    CONSTRAINT conversation_message_links_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE SET NULL (budget_item_id),
    CONSTRAINT conversation_message_links_paycheck_id_fkey FOREIGN KEY (tenant_id, paycheck_id)
        REFERENCES public.paychecks(tenant_id, id) ON DELETE SET NULL (paycheck_id),
    CONSTRAINT conversation_message_links_attachment_id_fkey FOREIGN KEY (tenant_id, attachment_id)
        REFERENCES public.attachments(tenant_id, id) ON DELETE SET NULL (attachment_id)
);
CREATE INDEX idx_conversation_message_links_message ON public.conversation_message_links USING btree (tenant_id, message_id);
CREATE INDEX idx_conversation_message_links_transaction ON public.conversation_message_links USING btree (tenant_id, transaction_id) WHERE (transaction_id IS NOT NULL);
CREATE INDEX idx_conversation_message_links_account ON public.conversation_message_links USING btree (tenant_id, account_id) WHERE (account_id IS NOT NULL);
CREATE INDEX idx_conversation_message_links_merchant ON public.conversation_message_links USING btree (tenant_id, merchant_id) WHERE (merchant_id IS NOT NULL);
CREATE INDEX idx_conversation_message_links_budget_item ON public.conversation_message_links USING btree (tenant_id, budget_item_id) WHERE (budget_item_id IS NOT NULL);
CREATE INDEX idx_conversation_message_links_paycheck ON public.conversation_message_links USING btree (tenant_id, paycheck_id) WHERE (paycheck_id IS NOT NULL);
CREATE INDEX idx_conversation_message_links_attachment ON public.conversation_message_links USING btree (tenant_id, attachment_id) WHERE (attachment_id IS NOT NULL);

COMMENT ON TABLE public.conversation_message_links IS 'A record a message links to. Deleting the record leaves the link with its name and nothing to open, never the message gone.';
COMMENT ON COLUMN public.conversation_message_links.label IS 'The record''s name when it was linked.';

ALTER TABLE public.conversation_message_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_message_links FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_message_links_tenant_isolation ON public.conversation_message_links
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversation_message_links TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.conversation_message_links_id_seq TO nuggets_app;

CREATE TABLE public.conversation_message_mentions (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    message_id integer NOT NULL,
    user_id integer,
    agent_id integer,
    written_as text NOT NULL,
    CONSTRAINT conversation_message_mentions_uuid_key UNIQUE (uuid),
    CONSTRAINT conversation_message_mentions_key UNIQUE NULLS NOT DISTINCT (tenant_id, message_id, user_id, agent_id),
    CONSTRAINT conversation_message_mentions_one_check CHECK (num_nonnulls(user_id, agent_id) = 1),
    CONSTRAINT conversation_message_mentions_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT conversation_message_mentions_message_id_fkey FOREIGN KEY (tenant_id, message_id)
        REFERENCES public.conversation_messages(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT conversation_message_mentions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE,
    CONSTRAINT conversation_message_mentions_agent_id_fkey FOREIGN KEY (tenant_id, agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_conversation_message_mentions_user_id ON public.conversation_message_mentions USING btree (user_id);
CREATE INDEX idx_conversation_message_mentions_agent ON public.conversation_message_mentions USING btree (tenant_id, agent_id);

COMMENT ON TABLE public.conversation_message_mentions IS 'A person or an agent a message names: who it is for, never who may see it.';

COMMENT ON COLUMN public.conversation_message_mentions.written_as IS 'The name as the message has it after the @, which a rename since leaves as it was.';

ALTER TABLE public.conversation_message_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_message_mentions FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_message_mentions_tenant_isolation ON public.conversation_message_mentions
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversation_message_mentions TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.conversation_message_mentions_id_seq TO nuggets_app;

CREATE TABLE public.conversation_message_reactions (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    message_id integer NOT NULL,
    user_id integer,
    agent_id integer,
    emoji character varying(32) NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT conversation_message_reactions_uuid_key UNIQUE (uuid),
    CONSTRAINT conversation_message_reactions_key UNIQUE NULLS NOT DISTINCT (tenant_id, message_id, emoji, user_id, agent_id),
    CONSTRAINT conversation_message_reactions_one_check CHECK (num_nonnulls(user_id, agent_id) = 1),
    CONSTRAINT conversation_message_reactions_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT conversation_message_reactions_message_id_fkey FOREIGN KEY (tenant_id, message_id)
        REFERENCES public.conversation_messages(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT conversation_message_reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE,
    CONSTRAINT conversation_message_reactions_agent_id_fkey FOREIGN KEY (tenant_id, agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_conversation_message_reactions_user_id ON public.conversation_message_reactions USING btree (user_id);
CREATE INDEX idx_conversation_message_reactions_agent ON public.conversation_message_reactions USING btree (tenant_id, agent_id);

COMMENT ON TABLE public.conversation_message_reactions IS 'An emoji a person or an agent put on a message, once each.';

ALTER TABLE public.conversation_message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_message_reactions FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_message_reactions_tenant_isolation ON public.conversation_message_reactions
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversation_message_reactions TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.conversation_message_reactions_id_seq TO nuggets_app;

CREATE TABLE public.conversation_waits (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    conversation_id integer NOT NULL,
    user_id integer,
    agent_id integer,
    reason character varying(20) NOT NULL,
    message_id integer NOT NULL,
    seq integer NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT conversation_waits_uuid_key UNIQUE (uuid),
    CONSTRAINT conversation_waits_one_check CHECK (num_nonnulls(user_id, agent_id) <= 1),
    CONSTRAINT conversation_waits_reason_check CHECK (((reason)::text = ANY (ARRAY[('mention'::character varying)::text, ('question'::character varying)::text, ('message'::character varying)::text, ('reaction'::character varying)::text]))),
    CONSTRAINT conversation_waits_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT conversation_waits_conversation_id_fkey FOREIGN KEY (tenant_id, conversation_id)
        REFERENCES public.conversations(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT conversation_waits_message_id_fkey FOREIGN KEY (tenant_id, message_id)
        REFERENCES public.conversation_messages(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT conversation_waits_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT conversation_waits_agent_id_fkey FOREIGN KEY (tenant_id, agent_id)
        REFERENCES public.agents(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_conversation_waits_user_id ON public.conversation_waits USING btree (user_id);
CREATE INDEX idx_conversation_waits_agent ON public.conversation_waits USING btree (tenant_id, agent_id);
CREATE INDEX idx_conversation_waits_conversation ON public.conversation_waits USING btree (tenant_id, conversation_id);
CREATE INDEX idx_conversation_waits_message ON public.conversation_waits USING btree (tenant_id, message_id);
-- One of an agent's for each message, however many people react to it.
CREATE UNIQUE INDEX conversation_waits_agent_message_key ON public.conversation_waits USING btree (tenant_id, message_id, agent_id) WHERE agent_id IS NOT NULL;

COMMENT ON TABLE public.conversation_waits IS 'Who a conversation waits on: a person (user_id), an agent (agent_id: its inbox), or any member (neither). A row for each message they have yet to answer, which goes when they do.';
COMMENT ON COLUMN public.conversation_waits.message_id IS 'The message they have to answer (for a reaction, their own that it is on).';
COMMENT ON COLUMN public.conversation_waits.seq IS 'The conversation''s last_seq as the message or the latest reaction came: someone who has read less than this hasn''t answered it.';
COMMENT ON COLUMN public.conversation_waits.created_at IS 'Since when it waits on them.';

ALTER TABLE public.conversation_waits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_waits FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_waits_tenant_isolation ON public.conversation_waits
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversation_waits TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.conversation_waits_id_seq TO nuggets_app;

-- An agent for each token that works -------------------------------------------------------

-- A person's tokens with the same label in a tenant are one agent (a token and its replacement).
-- A name taken in the tenant, by an agent or a person, gets a number, and the tokens are labelled
-- with it.
DO $$
DECLARE
    grp record;
    base text;
    chosen text;
    n integer;
    new_id integer;
BEGIN
    FOR grp IN
        SELECT p.tenant_id, p.user_id, lower(btrim(regexp_replace(p.label, '\s+', ' ', 'g'))) AS key,
               (array_agg(btrim(regexp_replace(p.label, '\s+', ' ', 'g')) ORDER BY p.id))[1] AS label,
               array_agg(p.id) AS token_ids, min(p.id) AS first_id
          FROM public.personal_access_tokens p
         WHERE p.revoked_at IS NULL AND p.expires_at > now()
         GROUP BY 1, 2, 3
         ORDER BY first_id
    LOOP
        base := COALESCE(NULLIF(btrim(left(grp.label, 50)), ''), 'Agent');
        chosen := base;
        n := 1;
        WHILE EXISTS (SELECT 1 FROM public.agents a WHERE a.tenant_id = grp.tenant_id AND lower(a.name) = lower(chosen))
              OR EXISTS (SELECT 1 FROM public.users u
                          WHERE lower(COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), 'Member')) = lower(chosen)
                            AND (EXISTS (SELECT 1 FROM public.tenant_users tu WHERE tu.user_id = u.id AND tu.tenant_id = grp.tenant_id)
                                 OR EXISTS (SELECT 1 FROM public.organization_users ou JOIN public.tenants t ON t.organization_id = ou.organization_id
                                             WHERE ou.user_id = u.id AND ou.is_admin AND t.id = grp.tenant_id))) LOOP
            n := n + 1;
            chosen := base || ' ' || n;
        END LOOP;
        INSERT INTO public.agents (tenant_id, user_id, name) VALUES (grp.tenant_id, grp.user_id, chosen) RETURNING id INTO new_id;
        UPDATE public.personal_access_tokens SET agent_id = new_id, label = chosen WHERE id = ANY (grp.token_ids);
    END LOOP;
END;
$$;

-- The one used last answers messages that name nobody, until a person picks another.
UPDATE public.agents SET is_default = true
 WHERE id IN (SELECT DISTINCT ON (p.tenant_id) p.agent_id
                FROM public.personal_access_tokens p
               WHERE p.agent_id IS NOT NULL
               ORDER BY p.tenant_id, p.last_used_at DESC NULLS LAST, p.id DESC);

-- Today's threads, closed ------------------------------------------------------------------

INSERT INTO public.conversations (tenant_id, uuid, created_at, last_activity_at, closed_at, closed_by_user_id)
SELECT a.tenant_id, a.uuid, a.created_at, a.created_at, COALESCE(a.resolved_at, now()), u.id
  FROM public.annotations a
  LEFT JOIN public.users u ON u.id = a.resolved_by_user_id
 WHERE a.parent_id IS NULL
 ORDER BY a.id;

-- Its entries, and a person's verdict with its reason as a message of Nuggets' own: who gave it
-- wasn't kept. An agent's name was only what it called itself, so no agent of today's wrote it.
-- None is marked as typed by a member: a token could save an entry as a person's.
WITH entries AS (
    SELECT a.tenant_id, r.uuid AS conversation_uuid, a.uuid, a.id AS entry_id, 0 AS part, a.created_at,
           a.parent_id IS NULL AS is_root,
           CASE a.kind WHEN 'question' THEN 'question' ELSE 'message' END AS kind,
           CASE a.author_kind WHEN 'agent' THEN 'agent' WHEN 'system' THEN 'system' ELSE 'person' END AS author_kind,
           u.id AS user_id,
           CASE a.author_kind
               WHEN 'agent' THEN COALESCE(NULLIF(btrim(a.agent_name), ''), 'Agent')
               WHEN 'system' THEN 'Nuggets'
               ELSE COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), 'Member')
           END AS author_name,
           a.body
      FROM public.annotations a
      JOIN public.annotations r ON r.id = COALESCE(a.root_id, a.id)
      LEFT JOIN public.users u ON u.id = a.author_user_id
    UNION ALL
    SELECT a.tenant_id, a.uuid, uuidv7(), a.id, 1, GREATEST(a.updated_at, a.created_at), false, 'message', 'system', NULL, 'Nuggets',
           CASE a.feedback WHEN 'correct' THEN 'Marked as right.' ELSE 'Marked as wrong' END
           || CASE WHEN a.feedback = 'correct' THEN '' WHEN NULLIF(btrim(a.feedback_reason), '') IS NULL THEN '.' ELSE ': ' || btrim(a.feedback_reason) END
      FROM public.annotations a
     WHERE a.parent_id IS NULL AND a.feedback IS NOT NULL
)
INSERT INTO public.conversation_messages (tenant_id, conversation_id, uuid, seq, kind, author_kind, author_user_id, on_behalf_of_user_id, author_name, body, created_at)
SELECT e.tenant_id, c.id, e.uuid,
       row_number() OVER (PARTITION BY c.id ORDER BY e.is_root DESC, e.created_at, e.entry_id, e.part),
       e.kind, e.author_kind, CASE WHEN e.author_kind = 'person' THEN e.user_id END,
       CASE WHEN e.author_kind = 'agent' THEN e.user_id END, e.author_name, e.body, e.created_at
  FROM entries e
  JOIN public.conversations c ON c.uuid = e.conversation_uuid
 ORDER BY c.id, 4;

UPDATE public.conversations c
   SET last_seq = m.last_seq, last_activity_at = m.last_at
  FROM (SELECT conversation_id, max(seq) AS last_seq, max(created_at) AS last_at FROM public.conversation_messages GROUP BY 1) m
 WHERE m.conversation_id = c.id;

-- What each was about, on its first message.
INSERT INTO public.conversation_message_links (tenant_id, message_id, record_type, label, transaction_id, account_id, merchant_id, budget_item_id)
SELECT a.tenant_id, m.id, a.subject_type,
       COALESCE(NULLIF(btrim(COALESCE(t.description, ac.name, me.name, bi.name)), ''), 'Transaction'),
       t.id, ac.id, me.id, bi.id
  FROM public.annotations a
  JOIN public.conversation_messages m ON m.uuid = a.uuid
  LEFT JOIN public.transactions t ON a.subject_type = 'transaction' AND t.tenant_id = a.tenant_id AND t.id = a.subject_id
  LEFT JOIN public.accounts ac ON a.subject_type = 'account' AND ac.tenant_id = a.tenant_id AND ac.id = a.subject_id
  LEFT JOIN public.merchants me ON a.subject_type = 'merchant' AND me.tenant_id = a.tenant_id AND me.id = a.subject_id
  LEFT JOIN public.budget_items bi ON a.subject_type = 'budget_item' AND bi.tenant_id = a.tenant_id AND bi.id = a.subject_id
 WHERE a.parent_id IS NULL AND num_nonnulls(t.id, ac.id, me.id, bi.id) = 1
 ORDER BY a.id;

COMMENT ON TABLE public.annotations IS 'Retired: its threads are conversations now, and nothing writes here. Kept for one release so the change can be undone.';

-- === DOWN ===

-- The threads are still in annotations, as they were; what was said in Agent Chat since is lost.
COMMENT ON TABLE public.annotations IS NULL;

DROP TABLE public.conversation_waits;
DROP TABLE public.conversation_message_reactions;
DROP TABLE public.conversation_message_mentions;
DROP TABLE public.conversation_message_links;
DROP TABLE public.conversation_messages;
DROP TABLE public.conversations;

CREATE INDEX idx_personal_access_tokens_tenant_id ON public.personal_access_tokens USING btree (tenant_id);
ALTER TABLE public.personal_access_tokens DROP COLUMN agent_id;
DROP TABLE public.agents;
