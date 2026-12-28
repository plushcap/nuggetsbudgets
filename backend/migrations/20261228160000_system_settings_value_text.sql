-- Migration: a deployment setting of any length
-- Created: 2026-12-28T16:00:00.000Z
--
-- system_settings.setting_value held at most 500 characters. The S3 copies of backups keep the
-- certificate this server signs in to AWS with there, and its sealed private key, which are longer.
-- varchar to text changes the catalog only: no rewrite, and every value stays as it is.

ALTER TABLE public.system_settings ALTER COLUMN setting_value TYPE text;

-- === DOWN ===

-- A value too long for the old column can't be kept, nor cut: half a certificate is no certificate.
-- The S3 settings go together, so backups are disconnected from S3 rather than left half set up.
UPDATE public.system_settings SET setting_value = ''
    WHERE setting_key IN ('s3_connection', 's3_certificate', 's3_private_key', 's3_auto_copy', 's3_last_copy')
       OR length(setting_value) > 500;

ALTER TABLE public.system_settings ALTER COLUMN setting_value TYPE character varying(500);
