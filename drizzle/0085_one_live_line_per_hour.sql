-- An hours row is billed on at most one live invoice line and sits in at most one live
-- payroll batch. Both indexes fail when such a double already exists, and then the whole
-- migration does nothing. RUN THESE TWO CHECKS FIRST; both must return no rows.
--
--   -- hours on more than one live invoice
--   SELECT il.shift_hours_id, array_agg(i.number || ' (' || i.status || ')') AS invoices
--   FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
--   WHERE il.shift_hours_id IS NOT NULL AND il.kind = 'hours' AND i.status <> 'void'
--   GROUP BY il.shift_hours_id HAVING count(*) > 1;
--
--   -- hours in more than one payroll batch
--   SELECT l.shift_hours_id, array_agg(b.id || ' (' || b.status || ')') AS batches
--   FROM payroll_batch_lines l JOIN payroll_batches b ON b.id = l.batch_id
--   WHERE l.shift_hours_id IS NOT NULL AND b.status <> 'void' AND l.status <> 'void'
--   GROUP BY l.shift_hours_id HAVING count(*) > 1;
--
-- Rows found? A person decides, because money may already have moved:
--   - invoices: cancel the wrong one in the app. Is it paid? Settle with the client first,
--     then clear the double link: UPDATE invoice_lines SET shift_hours_id = NULL WHERE id = '...';
--   - payroll: find out which file was really sent to payroll, and set the other batch aside:
--     UPDATE payroll_batches SET status = 'void' WHERE id = '...';
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "released_at" timestamp with time zone;--> statement-breakpoint
-- What was cancelled before today must not hold on to its hours.
UPDATE "invoice_lines" il SET "released_at" = i."updated_at" FROM "invoices" i WHERE i."id" = il."invoice_id" AND i."status" = 'void' AND il."released_at" IS NULL;--> statement-breakpoint
UPDATE "payroll_batch_lines" l SET "status" = 'void' FROM "payroll_batches" b WHERE b."id" = l."batch_id" AND b."status" = 'void' AND l."status" <> 'void';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_lines_live_hours_unique" ON "invoice_lines" USING btree ("shift_hours_id") WHERE "invoice_lines"."kind" = 'hours' and "invoice_lines"."released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_batch_lines_live_hours_unique" ON "payroll_batch_lines" USING btree ("shift_hours_id") WHERE "payroll_batch_lines"."status" <> 'void';
