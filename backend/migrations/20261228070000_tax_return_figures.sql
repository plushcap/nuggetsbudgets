-- Migration: a tax return's effective rate, and one whose filing day isn't known
-- Created: 2026-12-28T07:00:00.000Z
--
-- tax_returns.effective_tax_rate_percent: the rate the return's summary prints. It is kept, not worked
-- out: tax software may leave some taxes out of it, so it needn't be total_tax over adjusted_gross_income.
--
-- An old return's summary doesn't say which day it was filed, so a filed one may have none. An
-- extension still never has one. A new nullable column and a wider CHECK on a table of a few rows: no
-- rewrite.

ALTER TABLE public.tax_returns
    ADD COLUMN effective_tax_rate_percent numeric(5,2),
    ADD CONSTRAINT tax_returns_effective_tax_rate_check CHECK (((effective_tax_rate_percent >= (0)::numeric) AND (effective_tax_rate_percent <= (100)::numeric))),
    DROP CONSTRAINT tax_returns_filed_check,
    ADD CONSTRAINT tax_returns_filed_check CHECK (((status = 'filed'::text) OR (filed_on IS NULL)));

COMMENT ON COLUMN public.tax_returns.effective_tax_rate_percent IS 'As the return''s summary prints it, in percent. Not worked out from the other figures.';
COMMENT ON COLUMN public.tax_returns.filed_on IS 'The day it was filed; null for an extension, and for a filed return whose day isn''t known.';

-- === DOWN ===

-- The old CHECK needs a day on every filed return: one without gets the day it was recorded here.
UPDATE public.tax_returns SET filed_on = created_at::date WHERE status = 'filed' AND filed_on IS NULL;

ALTER TABLE public.tax_returns
    DROP CONSTRAINT tax_returns_filed_check,
    ADD CONSTRAINT tax_returns_filed_check CHECK (((status = 'filed'::text) = (filed_on IS NOT NULL))),
    DROP COLUMN effective_tax_rate_percent;
COMMENT ON COLUMN public.tax_returns.filed_on IS NULL;
