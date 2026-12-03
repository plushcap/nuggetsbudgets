-- Migration: MCP token access levels
-- Created: 2026-12-03T19:34:30.000Z
--
-- A personal access token (an MCP token) had a scope, read or read_write. It now has an access
-- level: 0 (Off) or 1 to 4, each allowing more. A tool, and each API route the tools call, needs a
-- level (mcp/src/tools: level 1 is the tools that change nothing), and a token reaches it only
-- when its own level is at least that. The token's owner sets the level when making the token and
-- changes it at any time; the API reads it from this row on every request.
--
-- A read token becomes 1 and a read_write token 4: each can do exactly what it could before.
--
-- The owner may also raise a token for a while (raised_level until raised_until); access_level
-- stays the level it goes back to, so a raise that has ended needs no write to end it, and code
-- that reads access_level alone never sees more than the token's lasting level.
--
-- A deployment admin may move a tool to another level without a release
-- (mcp_tool_level_overrides: one row per moved tool; a tool without one keeps the level the code
-- gives it).

ALTER TABLE public.personal_access_tokens ADD COLUMN access_level smallint;
UPDATE public.personal_access_tokens SET access_level = CASE scope WHEN 'read' THEN 1 ELSE 4 END;
ALTER TABLE public.personal_access_tokens
    ALTER COLUMN access_level SET NOT NULL,
    ADD CONSTRAINT personal_access_tokens_access_level_check CHECK (access_level BETWEEN 0 AND 4),
    ADD COLUMN raised_level smallint,
    ADD COLUMN raised_until timestamp with time zone,
    -- A raise has both, and is above the lasting level.
    ADD CONSTRAINT personal_access_tokens_raise_check CHECK (
        (raised_level IS NULL) = (raised_until IS NULL)
        AND (raised_level IS NULL OR (raised_level > access_level AND raised_level <= 4)));
ALTER TABLE public.personal_access_tokens DROP COLUMN scope;

COMMENT ON COLUMN public.personal_access_tokens.access_level IS 'What the token may do: 0 (Off) or 1 to 4; it reaches a tool or route that needs at most this level. While a raise lasts (raised_until in the future) raised_level applies instead, and this is the level it goes back to.';
COMMENT ON COLUMN public.personal_access_tokens.raised_level IS 'The level a raise for a while gives the token, above access_level, until raised_until; NULL without a raise.';
COMMENT ON COLUMN public.personal_access_tokens.raised_until IS 'When the raise ends and the token is back at access_level (nothing is written then); NULL without a raise.';

CREATE TABLE public.mcp_tool_level_overrides (
    id serial PRIMARY KEY,
    uuid uuid DEFAULT uuidv7() NOT NULL,
    tool_name text NOT NULL,
    level smallint NOT NULL,
    set_by_user_id integer,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_tool_level_overrides_uuid_key UNIQUE (uuid),
    CONSTRAINT mcp_tool_level_overrides_tool_name_key UNIQUE (tool_name),
    CONSTRAINT mcp_tool_level_overrides_tool_name_check CHECK (char_length(tool_name) BETWEEN 1 AND 100),
    CONSTRAINT mcp_tool_level_overrides_level_check CHECK (level BETWEEN 1 AND 4),
    CONSTRAINT mcp_tool_level_overrides_set_by_user_id_fkey FOREIGN KEY (set_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX idx_mcp_tool_level_overrides_set_by_user_id ON public.mcp_tool_level_overrides USING btree (set_by_user_id);

COMMENT ON TABLE public.mcp_tool_level_overrides IS 'The MCP tools a deployment admin moved to another access level, one row each, for every token in the deployment; a tool without a row needs the level the code gives it. A name no tool has any more is ignored.';
COMMENT ON COLUMN public.mcp_tool_level_overrides.level IS 'The access level the tool needs instead of its own: 1 to 4 (1 only for a tool that changes nothing).';

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_tool_level_overrides TO nuggets_app;
GRANT SELECT, USAGE ON SEQUENCE public.mcp_tool_level_overrides_id_seq TO nuggets_app;

-- === DOWN ===

-- The tools go back to the levels the code gives them.
DROP TABLE public.mcp_tool_level_overrides;

-- Level 0 or 1 reads; 2 and above read and write (an Off token can read again). A raise ends.
ALTER TABLE public.personal_access_tokens ADD COLUMN scope text DEFAULT 'read_write'::text NOT NULL;
UPDATE public.personal_access_tokens SET scope = CASE WHEN access_level <= 1 THEN 'read' ELSE 'read_write' END;
ALTER TABLE public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_scope_check CHECK ((scope = ANY (ARRAY['read'::text, 'read_write'::text])));
COMMENT ON COLUMN public.personal_access_tokens.scope IS 'What the token may do on the routes it reaches: read (GET/HEAD only) or read_write.';
ALTER TABLE public.personal_access_tokens
    DROP COLUMN raised_until,
    DROP COLUMN raised_level,
    DROP COLUMN access_level;
