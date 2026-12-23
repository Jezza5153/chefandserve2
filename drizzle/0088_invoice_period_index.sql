-- A client can get more than one invoice for the same period: work that is approved after the first one was
-- issued goes on a next one. Two open drafts for one period stay impossible: "invoices_open_draft_unique".
--
-- Run this only after the release that belongs to it is live. The version before it names this index when it
-- makes an invoice, and without the index every attempt fails. Safe to run twice.
DROP INDEX IF EXISTS "invoices_client_period_unique";
