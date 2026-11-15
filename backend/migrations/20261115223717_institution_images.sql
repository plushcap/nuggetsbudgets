-- Migration: institution images
-- Created: 2026-11-15T22:37:17.000Z
--
-- An institution may have a logo, uploaded on its edit page and shown on the Institutions page
-- and before the accounts at it. Like an account's, a goal's or a merchant's image, the bytes are
-- a stored_images row of the tenant (type read from them, metadata stripped) and the column holds
-- its URL, /api/images/<uuid>, or NULL for none.
--
-- A nullable column without a default: it neither rewrites the table nor checks existing rows.

ALTER TABLE public.account_institutions
    ADD COLUMN institution_image text;

COMMENT ON COLUMN public.account_institutions.institution_image IS 'The institution''s logo: /api/images/<uuid> of one of the tenant''s stored_images, or NULL for none.';

-- === DOWN ===

ALTER TABLE public.account_institutions
    DROP COLUMN institution_image;
