-- What the office wants remembered, notes per chef and client, personal reminders, and the columns that keep
-- how something stood before, so it can be put back.
--
-- Only adds. Safe to run twice, also after it stopped halfway: every step looks first whether it is already there.
--
-- Run this BEFORE the release that belongs to it is live: the new code reads these columns with every placement
-- and every row of hours. (0088 is the other way round and waits for its release. Do they go live together, then
-- run this file by hand first and 0088 afterwards.)
-- The old lists of the assistant can still change until then. Run the last four steps, from "THE MOVE" on, once
-- more right after the release: they add what is new and change nothing that was moved before.
--
-- RUN THESE CHECKS FIRST. The first must return no rows, the second one row.
--
--   -- a table with one of these names, made earlier for something else; it would be left as it is
--   SELECT table_name FROM information_schema.tables
--   WHERE table_schema = 'public' AND table_name IN ('ai_facts', 'dossier_notes', 'office_reminders');
--
--   -- the Dutch word forms the search needs; every Postgres has them
--   SELECT cfgname FROM pg_ts_config WHERE cfgname = 'dutch';
--
-- Rows found by the first one? This file ran before: fine. If it did not, rename that table before you go on.
--
-- Good to know; the migration does not stop on these, and the old lists stay as they are.
--
--   -- lists that cannot be read; nothing comes over from them
--   SELECT key, left(value::text, 200) AS value FROM business_settings
--   WHERE (key IN ('owner_memory', 'owner_reminders') OR key LIKE 'owner\_memory:%')
--     AND jsonb_typeof(value -> 'items') IS DISTINCT FROM 'array';
--
--   -- lines of somebody who has no login any more or was erased; they stay behind in the old list
--   SELECT s.key, i ->> 'userId' AS person, count(*)
--   FROM business_settings s, jsonb_array_elements(CASE WHEN jsonb_typeof(s.value -> 'items') = 'array' THEN s.value -> 'items' ELSE '[]' END) i
--   WHERE s.key IN ('owner_memory', 'owner_reminders') AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = i ->> 'userId' AND u.email NOT LIKE '%@erased.invalid')
--   GROUP BY 1, 2;
--
--   -- reminders with a day that is not a date ("maandag"); they come over without a day, with that word behind the text
--   SELECT i ->> 'id' AS id, i ->> 'dueAt' AS due_at
--   FROM business_settings s, jsonb_array_elements(CASE WHEN jsonb_typeof(s.value -> 'items') = 'array' THEN s.value -> 'items' ELSE '[]' END) i
--   WHERE s.key = 'owner_reminders' AND i ->> 'dueAt' !~ '^\d{4}-\d{2}-\d{2}';
--
-- Afterwards look whether the tables and columns are really there: `drizzle-kit migrate` can report "applied"
-- without doing it.
ALTER TABLE "agenda_events" ADD COLUMN IF NOT EXISTS "reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_actions" ADD COLUMN IF NOT EXISTS "undo" jsonb;--> statement-breakpoint
ALTER TABLE "ai_actions" ADD COLUMN IF NOT EXISTS "undo_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_actions" ADD COLUMN IF NOT EXISTS "undone_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "before_draft" jsonb;--> statement-breakpoint
ALTER TABLE "shift_hours" ADD COLUMN IF NOT EXISTS "unsigned_reason" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"statement" text NOT NULL,
	"statement_norm" text NOT NULL,
	"chef_id" text,
	"client_id" text,
	"personal_to" text,
	"effect" text,
	"source" text NOT NULL,
	"said_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"review_at" timestamp with time zone,
	"valid_until" date,
	"replaced_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_facts_kind_check" CHECK ("ai_facts"."kind" in ('rule', 'fact', 'preference')),
	CONSTRAINT "ai_facts_status_check" CHECK ("ai_facts"."status" in ('proposed', 'active', 'dismissed', 'replaced', 'withdrawn')),
	CONSTRAINT "ai_facts_effect_check" CHECK ("ai_facts"."effect" in ('block', 'penalty', 'boost')),
	CONSTRAINT "ai_facts_source_check" CHECK ("ai_facts"."source" in ('office', 'chat', 'mining', 'old_memory')),
	CONSTRAINT "ai_facts_statement_length" CHECK (char_length("ai_facts"."statement") <= 300 or "ai_facts"."source" in ('mining', 'old_memory')),
	CONSTRAINT "ai_facts_rule_complete" CHECK ("ai_facts"."kind" <> 'rule' or ("ai_facts"."chef_id" is not null and "ai_facts"."client_id" is not null and "ai_facts"."effect" is not null)),
	CONSTRAINT "ai_facts_preference_of_somebody" CHECK ("ai_facts"."kind" <> 'preference' or "ai_facts"."personal_to" is not null),
	CONSTRAINT "ai_facts_active_is_decided" CHECK ("ai_facts"."status" <> 'active' or "ai_facts"."decided_at" is not null),
	CONSTRAINT "ai_facts_chef_id_chefs_id_fk" FOREIGN KEY ("chef_id") REFERENCES "public"."chefs"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "ai_facts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "ai_facts_personal_to_users_id_fk" FOREIGN KEY ("personal_to") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "ai_facts_said_by_users_id_fk" FOREIGN KEY ("said_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "ai_facts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "ai_facts_replaced_by_ai_facts_id_fk" FOREIGN KEY ("replaced_by") REFERENCES "public"."ai_facts"("id") ON DELETE set null ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dossier_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chef_id" text,
	"client_id" text,
	"noted_on" date,
	"body" text NOT NULL,
	"author_id" text,
	"author_name" text,
	"source" text DEFAULT 'office' NOT NULL,
	"source_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dossier_notes_source_check" CHECK ("dossier_notes"."source" in ('old_system', 'office')),
	CONSTRAINT "dossier_notes_about_one" CHECK (num_nonnulls("dossier_notes"."chef_id", "dossier_notes"."client_id") = 1),
	CONSTRAINT "dossier_notes_chef_id_chefs_id_fk" FOREIGN KEY ("chef_id") REFERENCES "public"."chefs"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "dossier_notes_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "dossier_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "office_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"body" text NOT NULL,
	"due_at" timestamp with time zone,
	"whole_day" boolean DEFAULT false NOT NULL,
	"done_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "office_reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_facts_one_rule" ON "ai_facts" USING btree ("chef_id","client_id") WHERE "ai_facts"."kind" = 'rule' and "ai_facts"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_facts_one_statement" ON "ai_facts" USING btree ("statement_norm",coalesce("chef_id", ''),coalesce("client_id", ''),coalesce("personal_to", '')) WHERE "ai_facts"."status" in ('proposed', 'active', 'dismissed');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_facts_chef_idx" ON "ai_facts" USING btree ("chef_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_facts_client_idx" ON "ai_facts" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_facts_personal_idx" ON "ai_facts" USING btree ("personal_to");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dossier_notes_source_unique" ON "dossier_notes" USING btree ("source","source_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dossier_notes_chef_idx" ON "dossier_notes" USING btree ("chef_id","noted_on");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dossier_notes_client_idx" ON "dossier_notes" USING btree ("client_id","noted_on");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dossier_notes_body_words" ON "dossier_notes" USING gin (to_tsvector('dutch', "body"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_reminders_user_idx" ON "office_reminders" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_reminders_due_idx" ON "office_reminders" USING btree ("due_at") WHERE "office_reminders"."done_at" is null and "office_reminders"."reminded_at" is null;--> statement-breakpoint
-- THE MOVE. The four steps from here on go once more, right after the release.
--
-- What somebody told the assistant to remember becomes a preference of that person that counts: he asked for it
-- himself. Who has a list of his own has everything in it; only without one the old shared list counts.
-- Nothing comes back of somebody who was erased.
-- Run again: what is new comes along. What he took off his list in the meantime is withdrawn. What was changed,
-- refused or withdrawn in the new table stays that way, unless he said it to the old list after that.
DO $$
DECLARE
  list record;
  item jsonb;
  words text;
  norm text;
  said_on timestamptz;
  fact_id uuid;
  known record;
  still_there text[];
BEGIN
  FOR list IN
    SELECT u.id AS person, own.key IS NOT NULL AS is_own,
      CASE WHEN own.key IS NOT NULL THEN own.value -> 'items' ELSE shared.value -> 'items' END AS items
    FROM users u
    LEFT JOIN business_settings own ON own.key = 'owner_memory:' || u.id
    LEFT JOIN business_settings shared ON shared.key = 'owner_memory'
    WHERE u.email NOT LIKE '%@erased.invalid'
  LOOP
    CONTINUE WHEN jsonb_typeof(list.items) IS DISTINCT FROM 'array';
    still_there := '{}';
    FOR item IN SELECT e.value FROM jsonb_array_elements(list.items) e LOOP
      CONTINUE WHEN jsonb_typeof(item) <> 'object';
      CONTINUE WHEN coalesce(item ->> 'userId', CASE WHEN list.is_own THEN list.person END) IS DISTINCT FROM list.person;
      words := btrim(item ->> 'text', E' \t\r\n');
      CONTINUE WHEN coalesce(words, '') = '';
      norm := btrim(regexp_replace(regexp_replace(lower(words), '[\s\u00a0]+', ' ', 'g'), '[.!?\s]+$', ''));
      -- An index takes no more than 2700 bytes: a longer line is told apart by how it starts and a number.
      IF octet_length(norm) > 2000 THEN norm := left(norm, 400) || ' ' || md5(norm); END IF;
      still_there := still_there || norm;

      said_on := NULL;
      BEGIN
        IF item ->> 'createdAt' ~ '^\d{4}-\d{2}-\d{2}T' THEN said_on := (item ->> 'createdAt')::timestamptz; END IF;
      EXCEPTION WHEN OTHERS THEN said_on := NULL;
      END;
      BEGIN
        fact_id := (item ->> 'id')::uuid;
      EXCEPTION WHEN OTHERS THEN fact_id := NULL;
      END;
      IF fact_id IS NULL OR EXISTS (SELECT 1 FROM ai_facts f WHERE f.id = fact_id) THEN fact_id := gen_random_uuid(); END IF;

      SELECT f.id, f.status, f.updated_at INTO known FROM ai_facts f
      WHERE f.statement_norm = norm AND f.personal_to = list.person AND f.chef_id IS NULL AND f.client_id IS NULL
      ORDER BY f.status = 'active' DESC, f.status = 'proposed' DESC, f.updated_at DESC LIMIT 1;

      IF NOT FOUND OR (known.status = 'withdrawn' AND known.updated_at < said_on) THEN
        INSERT INTO ai_facts (id, kind, status, statement, statement_norm, personal_to, source, said_by, decided_by, decided_at, created_at)
        VALUES (fact_id, 'preference', 'active', words, norm, list.person, 'old_memory', list.person, list.person,
          coalesce(said_on, now()), coalesce(said_on, now()));
      ELSIF known.status = 'proposed' OR (known.status = 'dismissed' AND known.updated_at < said_on) THEN
        UPDATE ai_facts SET status = 'active', statement = words, source = 'old_memory', decided_by = list.person,
          decided_at = coalesce(said_on, now()), updated_at = now()
        WHERE id = known.id;
      END IF;
    END LOOP;

    IF list.is_own THEN
      UPDATE ai_facts SET status = 'withdrawn', updated_at = now()
      WHERE personal_to = list.person AND source = 'old_memory' AND status = 'active' AND statement_norm <> ALL (still_there);
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
-- What still waits for a yes or no goes along as a question. Known already, whatever became of it: not asked again.
INSERT INTO "ai_facts" ("id", "kind", "status", "statement", "statement_norm", "personal_to", "source", "said_by", "created_at")
SELECT p.id, 'preference', 'proposed', p.fact, p.norm, p.user_id, 'mining', p.user_id, p.created_at
FROM (
  SELECT *, CASE WHEN octet_length(fact_norm) > 2000 THEN left(fact_norm, 400) || ' ' || md5(fact_norm) ELSE fact_norm END AS norm
  FROM "ai_memory_proposals"
) p
WHERE p.status = 'pending' AND NOT EXISTS (
  SELECT 1 FROM "ai_facts" f
  WHERE f.statement_norm = p.norm AND f.personal_to = p.user_id AND f.chef_id IS NULL AND f.client_id IS NULL
)
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Answered in the old list after it was moved. A yes that still stands was made active above.
UPDATE "ai_facts" f SET "status" = CASE WHEN p.status = 'dismissed' THEN 'dismissed' ELSE 'withdrawn' END,
  "decided_by" = p.user_id, "decided_at" = coalesce(p.decided_at, now()), "updated_at" = now()
FROM "ai_memory_proposals" p
WHERE p.id = f.id AND f.status = 'proposed' AND p.status <> 'pending';--> statement-breakpoint
-- Personal reminders. The day has three shapes: a day, a day with a time in Dutch time, and a moment with its zone.
-- Anything else becomes no day, and what stood there goes behind the text.
-- Run again: what is new comes along, and what was ticked off in the old list since the last time. Not what was
-- ticked off before that: it may have been opened again in the new list.
DO $$
DECLARE
  item jsonb;
  words text;
  day text;
  due timestamptz;
  is_day boolean;
  made timestamptz;
  finished timestamptz;
  reminder_id uuid;
  last_move timestamptz;
  changed integer;
  moved integer := 0;
BEGIN
  SELECT max(created_at) INTO last_move FROM audit_log WHERE action = 'office_reminders.moved';
  FOR item IN
    SELECT e.value FROM business_settings s,
      jsonb_array_elements(CASE WHEN jsonb_typeof(s.value -> 'items') = 'array' THEN s.value -> 'items' ELSE '[]' END) e
    WHERE s.key = 'owner_reminders'
  LOOP
    CONTINUE WHEN jsonb_typeof(item) <> 'object' OR NOT EXISTS (
      SELECT 1 FROM users u WHERE u.id = item ->> 'userId' AND u.email NOT LIKE '%@erased.invalid'
    );
    words := btrim(coalesce(item ->> 'body', ''), E' \t\r\n');
    day := btrim(coalesce(item ->> 'dueAt', ''), E' \t\r\n');

    due := NULL;
    BEGIN
      IF day ~ '^\d{4}-\d{2}-\d{2}$' THEN
        due := day::date::timestamp AT TIME ZONE 'Europe/Amsterdam';
      ELSIF day ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$' THEN
        due := day::timestamp AT TIME ZONE 'Europe/Amsterdam';
      ELSIF day ~* '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}(:?\d{2})?)$' THEN
        due := day::timestamptz;
      END IF;
    EXCEPTION WHEN OTHERS THEN due := NULL;
    END;
    is_day := due IS NOT NULL AND length(day) = 10;
    IF due IS NULL AND day <> '' THEN words := btrim(words || ' (' || day || ')'); END IF;
    CONTINUE WHEN words = '';

    made := NULL;
    finished := NULL;
    BEGIN
      IF item ->> 'createdAt' ~ '^\d{4}-\d{2}-\d{2}T' THEN made := (item ->> 'createdAt')::timestamptz; END IF;
    EXCEPTION WHEN OTHERS THEN made := NULL;
    END;
    BEGIN
      IF item ->> 'completedAt' ~ '^\d{4}-\d{2}-\d{2}T' THEN finished := (item ->> 'completedAt')::timestamptz; END IF;
    EXCEPTION WHEN OTHERS THEN finished := NULL;
    END;
    BEGIN
      reminder_id := (item ->> 'id')::uuid;
    EXCEPTION WHEN OTHERS THEN reminder_id := NULL;
    END;
    -- Without a usable id: one made of the line itself, so it is the same the next time.
    IF reminder_id IS NULL THEN
      reminder_id := md5(concat_ws('|', item ->> 'id', item ->> 'userId', item ->> 'body', day, item ->> 'createdAt'))::uuid;
    END IF;

    INSERT INTO office_reminders AS r (id, user_id, body, due_at, whole_day, done_at, created_at)
    VALUES (reminder_id, item ->> 'userId', words, due, is_day,
      CASE WHEN item ->> 'done' = 'true' THEN coalesce(finished, made, now()) END, coalesce(made, now()))
    ON CONFLICT (id) DO UPDATE SET done_at = excluded.done_at
    WHERE r.done_at IS NULL AND excluded.done_at IS NOT NULL AND finished > last_move;
    GET DIAGNOSTICS changed = ROW_COUNT;
    moved := moved + changed;
  END LOOP;

  IF moved > 0 THEN
    INSERT INTO audit_log (action, resource, resource_id, after)
    VALUES ('office_reminders.moved', 'business_settings', 'owner_reminders', jsonb_build_object('count', moved));
  END IF;
END $$;
