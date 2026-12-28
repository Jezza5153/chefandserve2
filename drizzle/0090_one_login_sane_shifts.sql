-- Four rules the code already keeps, now kept by the database too: one chef and one client for a login, a shift
-- ends after it starts, and somebody is asked for.
--
-- Only adds. Safe to run twice. Run it AFTER the release that belongs to it is live: the version before it can
-- still give one login to two records, and that would then end in an error.
--
-- RUN THESE CHECKS FIRST. Each must return no rows. It stops, with nothing changed, on the first rule that a row breaks.
--
--   SELECT 'chef' AS kind, user_id, array_agg(id) AS ids FROM chefs
--   WHERE user_id IS NOT NULL AND deleted_at IS NULL GROUP BY user_id HAVING count(*) > 1
--   UNION ALL
--   SELECT 'client', user_id, array_agg(id) FROM clients
--   WHERE user_id IS NOT NULL AND deleted_at IS NULL GROUP BY user_id HAVING count(*) > 1;
--
--   SELECT id, starts_at, ends_at, headcount, status FROM shifts WHERE ends_at <= starts_at OR headcount < 1;
--
-- Two records for one login: look with the office which one is used, and take the login off the other one.
CREATE UNIQUE INDEX IF NOT EXISTS "chefs_one_login_unique" ON "chefs" USING btree ("user_id") WHERE "chefs"."user_id" IS NOT NULL AND "chefs"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clients_one_login_unique" ON "clients" USING btree ("user_id") WHERE "clients"."user_id" IS NOT NULL AND "clients"."deleted_at" IS NULL;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."shifts"'::regclass AND conname = 'shifts_end_after_start') THEN
  ALTER TABLE "shifts" ADD CONSTRAINT "shifts_end_after_start" CHECK ("shifts"."ends_at" > "shifts"."starts_at");
 END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"public"."shifts"'::regclass AND conname = 'shifts_headcount_positive') THEN
  ALTER TABLE "shifts" ADD CONSTRAINT "shifts_headcount_positive" CHECK ("shifts"."headcount" > 0);
 END IF;
END $$;
