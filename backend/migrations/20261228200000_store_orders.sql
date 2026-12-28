-- Migration: store orders
-- Created: 2026-12-28T20:00:00.000Z
--
-- What was bought behind a transaction: the orders a household places with any online store, their
-- items, and the charges and refunds each was paid with, linked to the bank's transactions.
-- @nuggets/shared storeOrders.ts holds the request and answer shapes.
--
--  - stores: a store, and how a link to one of its orders is written. merchants.store_id says which
--    merchants its charges come in under (a store can have several).
--  - store_orders: an order, once per store and order number. One known only from its charge has no
--    date, total or items yet.
--  - store_order_items: what was in it. budget_item_id is the budget item a person or a split filed
--    the product under, which the next order of the same product is offered.
--  - store_order_charges: the money: a charge below 0, a refund above, signed as a transaction is. One is
--    linked to one transaction at most, and a transaction to one charge. link_method says whether the rule
--    or a person linked it; auto_link_off keeps the rule off one a person unlinked.
--  - payment_cards: which account a card's last four digits belong to. With no account, the card isn't
--    kept here, and no transaction is looked for. An account's own number needs no row.
--
-- Nothing here is money of the household's: no balance, budget or report reads these tables.
-- Records of purchases, kept like the transactions they explain: no retention job. New, empty
-- tables, and a nullable column with no default: no rewrite.

CREATE TABLE public.stores (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    name character varying(100) NOT NULL,
    order_link character varying(500),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT stores_uuid_key UNIQUE (uuid),
    CONSTRAINT stores_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT stores_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT stores_name_check CHECK (length(btrim((name)::text)) > 0)
);

CREATE UNIQUE INDEX stores_name_key ON public.stores USING btree (tenant_id, lower((name)::text));

COMMENT ON TABLE public.stores IS 'A store the household orders from. Its charges come in under the merchants that name it (merchants.store_id).';
COMMENT ON COLUMN public.stores.order_link IS 'The address of one of its orders, with {order_number} where the number goes.';

ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stores FORCE ROW LEVEL SECURITY;
CREATE POLICY stores_tenant_isolation ON public.stores
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stores TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.stores_id_seq TO nuggets_app;
CREATE TRIGGER update_stores_updated_at BEFORE UPDATE ON public.stores
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.merchants
    ADD COLUMN store_id integer,
    ADD CONSTRAINT merchants_store_id_fkey FOREIGN KEY (tenant_id, store_id)
        REFERENCES public.stores(tenant_id, id) ON DELETE SET NULL (store_id);
CREATE INDEX idx_merchants_store ON public.merchants USING btree (tenant_id, store_id) WHERE (store_id IS NOT NULL);
COMMENT ON COLUMN public.merchants.store_id IS 'The store whose charges come in under this merchant.';

CREATE TABLE public.store_orders (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    store_id integer NOT NULL,
    order_number character varying(100) NOT NULL,
    order_date date,
    person_id integer,
    status character varying(20) DEFAULT 'placed'::character varying NOT NULL,
    status_text character varying(200),
    total numeric(12,2),
    current_total numeric(12,2),
    ship_to character varying(200),
    link character varying(2048),
    created_by_user_id integer,
    updated_by_user_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_orders_uuid_key UNIQUE (uuid),
    CONSTRAINT store_orders_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT store_orders_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT store_orders_number_key UNIQUE (tenant_id, store_id, order_number),
    CONSTRAINT store_orders_number_check CHECK (length(btrim((order_number)::text)) > 0),
    CONSTRAINT store_orders_status_check CHECK (((status)::text = ANY (ARRAY[('placed'::character varying)::text, ('delivered'::character varying)::text, ('cancelled'::character varying)::text, ('refunded'::character varying)::text]))),
    CONSTRAINT store_orders_store_id_fkey FOREIGN KEY (tenant_id, store_id)
        REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
    CONSTRAINT store_orders_person_id_fkey FOREIGN KEY (tenant_id, person_id)
        REFERENCES public.household_people(tenant_id, id) ON DELETE SET NULL (person_id),
    CONSTRAINT store_orders_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT store_orders_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_store_orders_person ON public.store_orders USING btree (tenant_id, person_id);
CREATE INDEX idx_store_orders_created_by_user_id ON public.store_orders USING btree (created_by_user_id);
CREATE INDEX idx_store_orders_updated_by_user_id ON public.store_orders USING btree (updated_by_user_id);

COMMENT ON TABLE public.store_orders IS 'An order placed with a store, once per order number. One known only from its charge has no date, total or items.';
COMMENT ON COLUMN public.store_orders.total IS 'What the order came to when it was placed.';
COMMENT ON COLUMN public.store_orders.current_total IS 'What it comes to now, after a cancelled or changed item; null when the store has said no other.';
COMMENT ON COLUMN public.store_orders.status_text IS 'The status in the store''s own words.';

ALTER TABLE public.store_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY store_orders_tenant_isolation ON public.store_orders
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.store_orders TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.store_orders_id_seq TO nuggets_app;
CREATE TRIGGER update_store_orders_updated_at BEFORE UPDATE ON public.store_orders
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.store_order_items (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    order_id integer NOT NULL,
    position integer NOT NULL,
    name character varying(500) NOT NULL,
    quantity numeric(12,3) DEFAULT 1 NOT NULL,
    unit_price numeric(12,2),
    line_total numeric(12,2),
    budget_item_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_order_items_uuid_key UNIQUE (uuid),
    CONSTRAINT store_order_items_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT store_order_items_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT store_order_items_name_check CHECK (length(btrim((name)::text)) > 0),
    CONSTRAINT store_order_items_quantity_check CHECK (quantity > (0)::numeric),
    CONSTRAINT store_order_items_price_check CHECK (((unit_price >= (0)::numeric) AND (line_total >= (0)::numeric))),
    CONSTRAINT store_order_items_order_id_fkey FOREIGN KEY (tenant_id, order_id)
        REFERENCES public.store_orders(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT store_order_items_budget_item_id_fkey FOREIGN KEY (tenant_id, budget_item_id)
        REFERENCES public.budget_items(tenant_id, id) ON DELETE SET NULL (budget_item_id)
);

CREATE INDEX idx_store_order_items_order ON public.store_order_items USING btree (tenant_id, order_id, position);
CREATE INDEX idx_store_order_items_budget_item ON public.store_order_items USING btree (tenant_id, budget_item_id) WHERE (budget_item_id IS NOT NULL);

COMMENT ON TABLE public.store_order_items IS 'A product in a store order, at the price before tax, shipping and discounts, which the order''s total has.';
COMMENT ON COLUMN public.store_order_items.budget_item_id IS 'The budget item the product was filed under: offered for the next order of it. No budget figure reads it.';

ALTER TABLE public.store_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY store_order_items_tenant_isolation ON public.store_order_items
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.store_order_items TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.store_order_items_id_seq TO nuggets_app;
CREATE TRIGGER update_store_order_items_updated_at BEFORE UPDATE ON public.store_order_items
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.store_order_charges (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    order_id integer NOT NULL,
    charge_date date NOT NULL,
    amount numeric(12,2) NOT NULL,
    pending boolean DEFAULT false NOT NULL,
    pending_from date,
    pending_to date,
    payment_method character varying(200),
    card_ending character varying(4),
    paid_elsewhere boolean DEFAULT false NOT NULL,
    transaction_id integer,
    link_method character varying(20),
    auto_link_off boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_order_charges_uuid_key UNIQUE (uuid),
    CONSTRAINT store_order_charges_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT store_order_charges_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT store_order_charges_amount_check CHECK (amount <> (0)::numeric),
    CONSTRAINT store_order_charges_card_ending_check CHECK ((card_ending)::text ~ '^[0-9]{4}$'::text),
    CONSTRAINT store_order_charges_link_method_check CHECK (((link_method)::text = ANY (ARRAY[('rule'::character varying)::text, ('person'::character varying)::text]))),
    CONSTRAINT store_order_charges_linked_check CHECK (((transaction_id IS NULL) OR ((link_method IS NOT NULL) AND (NOT paid_elsewhere)))),
    CONSTRAINT store_order_charges_order_id_fkey FOREIGN KEY (tenant_id, order_id)
        REFERENCES public.store_orders(tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT store_order_charges_transaction_id_fkey FOREIGN KEY (tenant_id, transaction_id)
        REFERENCES public.transactions(tenant_id, id) ON DELETE SET NULL (transaction_id)
);

CREATE UNIQUE INDEX store_order_charges_transaction_key ON public.store_order_charges USING btree (tenant_id, transaction_id) WHERE (transaction_id IS NOT NULL);
CREATE INDEX idx_store_order_charges_order ON public.store_order_charges USING btree (tenant_id, order_id);

COMMENT ON TABLE public.store_order_charges IS 'A charge (below 0) or refund (above 0) of a store order, signed as a transaction is, and the transaction it is at the bank.';
COMMENT ON COLUMN public.store_order_charges.pending_from IS 'The first day it was shown on while pending, kept once it posts: an older copy of the order sent again is known by it.';
COMMENT ON COLUMN public.store_order_charges.pending_to IS 'The last day it was shown on while pending.';
COMMENT ON COLUMN public.store_order_charges.paid_elsewhere IS 'Paid with something no account here has, such as a gift card: no transaction is looked for.';
COMMENT ON COLUMN public.store_order_charges.link_method IS 'Who linked its transaction: the matching rule or a person. Read only while there is a transaction.';
COMMENT ON COLUMN public.store_order_charges.auto_link_off IS 'A person unlinked it: the matching rule leaves it alone.';

ALTER TABLE public.store_order_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_order_charges FORCE ROW LEVEL SECURITY;
CREATE POLICY store_order_charges_tenant_isolation ON public.store_order_charges
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.store_order_charges TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.store_order_charges_id_seq TO nuggets_app;
CREATE TRIGGER update_store_order_charges_updated_at BEFORE UPDATE ON public.store_order_charges
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE public.payment_cards (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tenant_id integer DEFAULT public.current_tenant_id() NOT NULL,
    ending character varying(4) NOT NULL,
    account_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_cards_uuid_key UNIQUE (uuid),
    CONSTRAINT payment_cards_tenant_id_id_key UNIQUE (tenant_id, id),
    CONSTRAINT payment_cards_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id),
    CONSTRAINT payment_cards_ending_key UNIQUE (tenant_id, ending),
    CONSTRAINT payment_cards_ending_check CHECK ((ending)::text ~ '^[0-9]{4}$'::text),
    CONSTRAINT payment_cards_account_id_fkey FOREIGN KEY (tenant_id, account_id)
        REFERENCES public.accounts(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_payment_cards_account ON public.payment_cards USING btree (tenant_id, account_id);

COMMENT ON TABLE public.payment_cards IS 'The account a card''s last four digits belong to. No account: the card isn''t kept here. An account''s own number needs no row.';

ALTER TABLE public.payment_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY payment_cards_tenant_isolation ON public.payment_cards
    USING ((tenant_id = public.current_tenant_id())) WITH CHECK ((tenant_id = public.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_cards TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.payment_cards_id_seq TO nuggets_app;
CREATE TRIGGER update_payment_cards_updated_at BEFORE UPDATE ON public.payment_cards
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- === DOWN ===

DROP TABLE public.payment_cards;
DROP TABLE public.store_order_charges;
DROP TABLE public.store_order_items;
DROP TABLE public.store_orders;
ALTER TABLE public.merchants DROP COLUMN store_id;
DROP TABLE public.stores;
