-- Invoices that are final from the moment they are issued, credit notes and payments, corrections of hours,
-- what a zzp chef was paid for, what a client agreed to, and indexes for the lists that are read most.
--
-- Safe to run twice, also after it stopped halfway: every step looks first whether it is already there.
-- What can stop on rows that exist stands at the end. RUN THESE FOUR CHECKS FIRST; each must return no rows.
--
--   -- payroll lines that pay for nothing, or for two things at once
--   SELECT id, batch_id, status, amount_cents, shift_hours_id, expense_claim_id
--   FROM payroll_batch_lines
--   WHERE num_nonnulls(shift_hours_id, expense_claim_id) <> 1;
--
--   -- a claim in more than one payroll batch
--   SELECT expense_claim_id, array_agg(batch_id) AS batches
--   FROM payroll_batch_lines
--   WHERE expense_claim_id IS NOT NULL AND status <> 'void'
--   GROUP BY expense_claim_id HAVING count(*) > 1;
--
--   -- two drafts for one client and one period
--   SELECT client_id, period_start, period_end, array_agg(number) AS invoices
--   FROM invoices
--   WHERE status = 'draft'
--   GROUP BY client_id, period_start, period_end HAVING count(*) > 1;
--
--   -- corrections of hours; no screen writes them before this release
--   SELECT id, original_shift_hours_id, correction_type, status, delta_chef_amount_cents, delta_client_amount_cents
--   FROM shift_hour_corrections;
--
-- Rows found? A person decides, because money may already have moved:
--   - payroll line: find out what was really paid. The batch was not sent yet: cancel it in the app and make it
--     again. It was sent: put the line on the hours or the claim it paid, and empty the other one.
--   - claim: find out which file was really sent to payroll, and set the line in the other batch aside:
--     UPDATE payroll_batch_lines SET status = 'void' WHERE id = '...';
--   - drafts: cancel the wrong one in the app.
--   - corrections: these do not stop the migration, but from this release on an approved correction is paid and
--     billed. Is it not meant to be: UPDATE shift_hour_corrections SET status = 'rejected' WHERE id = '...';
--
-- Good to know; the migration does not stop on these.
--
--   -- claims on an invoice line that no longer exists; they can be billed again after this
--   SELECT c.id, c.client_id, c.sell_amount_cents, c.status
--   FROM chef_expense_claims c
--   WHERE c.invoice_line_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.id = c.invoice_line_id);
--
--   -- two chefs or two clients on one login
--   SELECT 'chef' AS kind, user_id, array_agg(id) AS ids FROM chefs WHERE user_id IS NOT NULL GROUP BY user_id HAVING count(*) > 1
--   UNION ALL
--   SELECT 'client', user_id, array_agg(id) FROM clients WHERE user_id IS NOT NULL GROUP BY user_id HAVING count(*) > 1;
--
-- Afterwards look whether the columns are really there: `drizzle-kit migrate` can report "applied" without doing it.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "issued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "seller" jsonb;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "send_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "credits_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "credit_frees_work" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "client_reference" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "disputed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "disputed_by" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "dispute_reason" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "reminders_paused_until" date;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "correction_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "credits_line_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "vat_note" text;--> statement-breakpoint
ALTER TABLE "payroll_batch_lines" ADD COLUMN IF NOT EXISTS "correction_id" uuid;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_break_minutes" integer;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_worked_minutes" integer;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_chef_rate_cents" integer;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_client_rate_cents" integer;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_chef_surcharge_cents" integer;--> statement-breakpoint
ALTER TABLE "shift_hour_corrections" ADD COLUMN IF NOT EXISTS "new_client_surcharge_cents" integer;--> statement-breakpoint
ALTER TABLE "chef_expense_claims" ADD COLUMN IF NOT EXISTS "settled_outside_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "chef_expense_claims" ADD COLUMN IF NOT EXISTS "settled_outside_by" text;--> statement-breakpoint
ALTER TABLE "chef_invoices" ADD COLUMN IF NOT EXISTS "vat_cents" integer;--> statement-breakpoint
ALTER TABLE "chef_invoices" ADD COLUMN IF NOT EXISTS "expected_cents" integer;--> statement-breakpoint
ALTER TABLE "chef_invoices" ADD COLUMN IF NOT EXISTS "approval_reason" text;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "agreed_client_rate_cents" integer;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "terms_version" text;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "client_confirmation_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "lending_notice_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "changed_from" jsonb;--> statement-breakpoint
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "client_reference" text;--> statement-breakpoint
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "onsite_contact_name" text;--> statement-breakpoint
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "onsite_contact_phone" text;--> statement-breakpoint
ALTER TABLE "client_shift_change_requests" ADD COLUMN IF NOT EXISTS "shown_cost_percent" integer;--> statement-breakpoint
ALTER TABLE "client_shift_change_requests" ADD COLUMN IF NOT EXISTS "shown_cost_cents" integer;--> statement-breakpoint
ALTER TABLE "chef_availability" ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'chef' NOT NULL;--> statement-breakpoint
ALTER TABLE "chef_submissions" ADD COLUMN IF NOT EXISTS "origin" jsonb;--> statement-breakpoint
ALTER TABLE "client_submissions" ADD COLUMN IF NOT EXISTS "client_reference" text;--> statement-breakpoint
ALTER TABLE "client_submissions" ADD COLUMN IF NOT EXISTS "origin" jsonb;--> statement-breakpoint
ALTER TABLE "chefs" ADD COLUMN IF NOT EXISTS "origin" jsonb;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "origin" jsonb;--> statement-breakpoint
-- Its link to a login is emptied when that login goes, which a column that must be filled refuses.
ALTER TABLE "shift_hour_corrections" ALTER COLUMN "created_by" DROP NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"received_on" date NOT NULL,
	"note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone,
	"reversed_by" text,
	CONSTRAINT "invoice_payments_not_zero" CHECK ("invoice_payments"."amount_cents" <> 0),
	CONSTRAINT "invoice_payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE restrict ON UPDATE no action,
	CONSTRAINT "invoice_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "invoice_payments_reversed_by_users_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "chef_invoice_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chef_invoice_id" uuid NOT NULL,
	"shift_hours_id" uuid,
	"expense_claim_id" uuid,
	"correction_id" uuid,
	"amount_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chef_invoice_items_one_source" CHECK (num_nonnulls("chef_invoice_items"."shift_hours_id", "chef_invoice_items"."expense_claim_id", "chef_invoice_items"."correction_id") = 1),
	CONSTRAINT "chef_invoice_items_chef_invoice_id_chef_invoices_id_fk" FOREIGN KEY ("chef_invoice_id") REFERENCES "public"."chef_invoices"("id") ON DELETE restrict ON UPDATE no action,
	CONSTRAINT "chef_invoice_items_shift_hours_id_shift_hours_id_fk" FOREIGN KEY ("shift_hours_id") REFERENCES "public"."shift_hours"("id") ON DELETE restrict ON UPDATE no action,
	CONSTRAINT "chef_invoice_items_expense_claim_id_chef_expense_claims_id_fk" FOREIGN KEY ("expense_claim_id") REFERENCES "public"."chef_expense_claims"("id") ON DELETE restrict ON UPDATE no action,
	CONSTRAINT "chef_invoice_items_correction_id_shift_hour_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."shift_hour_corrections"("id") ON DELETE restrict ON UPDATE no action
);--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."invoices"'::regclass AND conname = 'invoices_credits_invoice_id_invoices_id_fk') THEN
  ALTER TABLE "invoices" ADD CONSTRAINT "invoices_credits_invoice_id_invoices_id_fk" FOREIGN KEY ("credits_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE restrict ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."invoices"'::regclass AND conname = 'invoices_disputed_by_users_id_fk') THEN
  ALTER TABLE "invoices" ADD CONSTRAINT "invoices_disputed_by_users_id_fk" FOREIGN KEY ("disputed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."invoice_lines"'::regclass AND conname = 'invoice_lines_correction_id_shift_hour_corrections_id_fk') THEN
  ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_correction_id_shift_hour_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."shift_hour_corrections"("id") ON DELETE restrict ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."invoice_lines"'::regclass AND conname = 'invoice_lines_credits_line_id_invoice_lines_id_fk') THEN
  ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_credits_line_id_invoice_lines_id_fk" FOREIGN KEY ("credits_line_id") REFERENCES "public"."invoice_lines"("id") ON DELETE restrict ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."payroll_batch_lines"'::regclass AND conname = 'payroll_batch_lines_correction_id_shift_hour_corrections_id_fk') THEN
  ALTER TABLE "payroll_batch_lines" ADD CONSTRAINT "payroll_batch_lines_correction_id_shift_hour_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."shift_hour_corrections"("id") ON DELETE restrict ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."chef_expense_claims"'::regclass AND conname = 'chef_expense_claims_settled_outside_by_users_id_fk') THEN
  ALTER TABLE "chef_expense_claims" ADD CONSTRAINT "chef_expense_claims_settled_outside_by_users_id_fk" FOREIGN KEY ("settled_outside_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
-- A claim lets go of an invoice line that no longer exists. The only change to rows that are already there.
UPDATE "chef_expense_claims" c SET "invoice_line_id" = NULL WHERE c."invoice_line_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "invoice_lines" l WHERE l."id" = c."invoice_line_id");--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."chef_expense_claims"'::regclass AND conname = 'chef_expense_claims_invoice_line_id_invoice_lines_id_fk') THEN
  ALTER TABLE "chef_expense_claims" ADD CONSTRAINT "chef_expense_claims_invoice_line_id_invoice_lines_id_fk" FOREIGN KEY ("invoice_line_id") REFERENCES "public"."invoice_lines"("id") ON DELETE set null ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
-- Books are kept for seven years, so a chef who has them cannot be deleted.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."chef_expense_claims"'::regclass AND conname = 'chef_expense_claims_chef_id_chefs_id_fk' AND confdeltype = 'r') THEN
  ALTER TABLE "chef_expense_claims" DROP CONSTRAINT IF EXISTS "chef_expense_claims_chef_id_chefs_id_fk";
  ALTER TABLE "chef_expense_claims" ADD CONSTRAINT "chef_expense_claims_chef_id_chefs_id_fk" FOREIGN KEY ("chef_id") REFERENCES "public"."chefs"("id") ON DELETE restrict ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."chef_invoices"'::regclass AND conname = 'chef_invoices_chef_id_chefs_id_fk' AND confdeltype = 'r') THEN
  ALTER TABLE "chef_invoices" DROP CONSTRAINT IF EXISTS "chef_invoices_chef_id_chefs_id_fk";
  ALTER TABLE "chef_invoices" ADD CONSTRAINT "chef_invoices_chef_id_chefs_id_fk" FOREIGN KEY ("chef_id") REFERENCES "public"."chefs"("id") ON DELETE restrict ON UPDATE no action;
 END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_client_idx" ON "invoices" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoices_credits_idx" ON "invoices" USING btree ("credits_invoice_id") WHERE "invoices"."credits_invoice_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoice_lines_invoice_idx" ON "invoice_lines" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoice_payments_invoice_idx" ON "invoice_payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payroll_batch_lines_batch_idx" ON "payroll_batch_lines" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shift_hour_corrections_hours_idx" ON "shift_hour_corrections" USING btree ("original_shift_hours_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chef_invoice_items_invoice_idx" ON "chef_invoice_items" USING btree ("chef_invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shifts_starts_idx" ON "shifts" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shifts_client_starts_idx" ON "shifts" USING btree ("client_id","starts_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shifts_status_starts_idx" ON "shifts" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "placements_shift_status_idx" ON "placements" USING btree ("shift_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shift_hours_admin_approved_idx" ON "shift_hours" USING btree ("admin_approved_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chef_documents_chef_type_idx" ON "chef_documents" USING btree ("chef_id","type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_logs_target_idx" ON "contact_logs" USING btree ("target_type","target_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ratings_client_idx" ON "ratings" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chefs_user_idx" ON "chefs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clients_user_idx" ON "clients" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_entity_idx" ON "email_messages" USING btree ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_events_message_idx" ON "email_events" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_action_idx" ON "audit_log" USING btree ("action","resource_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_created_idx" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_type_entity_idx" ON "notifications" USING btree ("type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "error_log_created_idx" ON "error_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhooks_received_created_idx" ON "webhooks_received" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "integration_runs_created_idx" ON "integration_runs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_requests_status_due_idx" ON "privacy_requests" USING btree ("status","due_date");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "chef_invoice_items_hours_unique" ON "chef_invoice_items" USING btree ("shift_hours_id") WHERE "chef_invoice_items"."shift_hours_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "chef_invoice_items_claim_unique" ON "chef_invoice_items" USING btree ("expense_claim_id") WHERE "chef_invoice_items"."expense_claim_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "chef_invoice_items_correction_unique" ON "chef_invoice_items" USING btree ("correction_id") WHERE "chef_invoice_items"."correction_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_lines_live_correction_unique" ON "invoice_lines" USING btree ("correction_id") WHERE "invoice_lines"."released_at" is null and "invoice_lines"."credits_line_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_lines_live_credit_unique" ON "invoice_lines" USING btree ("credits_line_id") WHERE "invoice_lines"."released_at" is null and "invoice_lines"."credits_line_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_batch_lines_live_correction_unique" ON "payroll_batch_lines" USING btree ("correction_id") WHERE "payroll_batch_lines"."status" <> 'void';--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."chef_availability"'::regclass AND conname = 'chef_availability_source_check') THEN
  ALTER TABLE "chef_availability" ADD CONSTRAINT "chef_availability_source_check" CHECK ("chef_availability"."source" in ('chef', 'office', 'time_off'));
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."invoice_lines"'::regclass AND conname = 'invoice_lines_vat_note_check') THEN
  ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_vat_note_check" CHECK ("invoice_lines"."vat_note" in ('reverse_charged', 'exempt'));
 END IF;
END $$;--> statement-breakpoint
-- These three stop on the rows that the first three checks at the top find.
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_open_draft_unique" ON "invoices" USING btree ("client_id","period_start","period_end") WHERE "invoices"."status" = 'draft' and "invoices"."issued_at" is null and "invoices"."credits_invoice_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_batch_lines_live_claim_unique" ON "payroll_batch_lines" USING btree ("expense_claim_id") WHERE "payroll_batch_lines"."status" <> 'void';--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."payroll_batch_lines"'::regclass AND conname = 'payroll_batch_lines_one_source') THEN
  ALTER TABLE "payroll_batch_lines" ADD CONSTRAINT "payroll_batch_lines_one_source" CHECK (num_nonnulls("payroll_batch_lines"."shift_hours_id", "payroll_batch_lines"."expense_claim_id", "payroll_batch_lines"."correction_id") = 1);
 END IF;
END $$;
