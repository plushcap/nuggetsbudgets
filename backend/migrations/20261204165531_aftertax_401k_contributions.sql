-- Migration: after-tax 401(k) contributions
-- Created: 2026-12-04T16:55:31.928Z
--
-- A workplace plan takes three kinds of the member's own money: pre-tax and Roth deferrals, held
-- together to the elective-deferral limit (26 USC 402(g)), and after-tax money, which isn't a
-- deferral: it is held only to the plan's annual-additions limit (26 USC 415(c)) with the
-- employer's money. A plan that allows it lets members put in after-tax money past the deferral
-- limit and convert it to Roth in the plan, or roll it to a Roth IRA (a "mega backdoor Roth").
--
-- annual_contribution stays the member's deferrals (contribution_split says how much of them is
-- Roth). Two columns say the after-tax money:
--  - annual_after_tax_contribution: a year, stopping at the owner's retirement; 0: none.
--  - after_tax_to_roth: whether it is converted to Roth (counted as Roth money in the account) or
--    stays after-tax money (its earnings taxed when it comes out).
--
-- Both have defaults: no rewrite of the table, and every plan projects as it did.

ALTER TABLE public.retirement_account_settings
    ADD COLUMN annual_after_tax_contribution numeric(12,2) DEFAULT 0 NOT NULL,
    ADD COLUMN after_tax_to_roth boolean DEFAULT true NOT NULL,
    ADD CONSTRAINT retirement_account_settings_after_tax_check CHECK (annual_after_tax_contribution >= 0);

COMMENT ON COLUMN public.retirement_account_settings.annual_after_tax_contribution IS 'A workplace plan''s after-tax (not Roth) money from the member a year, held to the 415(c) limit with the employer''s, not to the deferral limit; stopping at the owner''s retirement.';
COMMENT ON COLUMN public.retirement_account_settings.after_tax_to_roth IS 'Whether the after-tax money is converted to Roth (in the plan, or rolled to a Roth IRA) and counted as Roth money; false: it stays after-tax money.';

-- === DOWN ===

ALTER TABLE public.retirement_account_settings
    DROP CONSTRAINT retirement_account_settings_after_tax_check,
    DROP COLUMN after_tax_to_roth,
    DROP COLUMN annual_after_tax_contribution;
