-- Migration: the indexes of a transaction's splits and transfer lead with its ledger
-- Created: 2026-11-16T02:20:00.000Z
--
-- nuggets:no-transaction
--
-- A split points at its parent and a transfer's side at the other side through keys that
-- include the ledger: (tenant_id, parent_transaction_id) and (tenant_id, transfer_transaction_id).
-- Their indexes had only the second column. While the table's statistics don't know a ledger yet
-- (its first big import, before autovacuum analyzes it), the planner takes the ledger for a row
-- or two, and a lookup of a row's splits (tenant_id = … AND parent_transaction_id = …) was as
-- cheap to it through the ledger's own index (tenant_id, id), with the parent as a filter: a read
-- of the whole ledger for each row. Deleting 20,000 transactions so (the foreign key's cascade
-- looks up each one's splits) took 18 s instead of 0.3 s. With the ledger leading, the index
-- serves both conditions and is always the cheaper one. Only splits and transfers are in them.
--
-- Built CONCURRENTLY, so the table takes writes meanwhile: statement by statement, each one
-- safe to run again (a failed build leaves an invalid index, dropped first).

DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_tenant_parent_id;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_transactions_tenant_parent_id
  ON transactions (tenant_id, parent_transaction_id) WHERE parent_transaction_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_parent_id;

DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_tenant_transfer_transaction_id;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_transactions_tenant_transfer_transaction_id
  ON transactions (tenant_id, transfer_transaction_id) WHERE transfer_transaction_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_transfer_transaction_id;

-- === DOWN ===

DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_parent_id;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_transactions_parent_id
  ON transactions (parent_transaction_id) WHERE parent_transaction_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_tenant_parent_id;

DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_transfer_transaction_id;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_transactions_transfer_transaction_id
  ON transactions (transfer_transaction_id) WHERE transfer_transaction_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS idx_transactions_tenant_transfer_transaction_id;
