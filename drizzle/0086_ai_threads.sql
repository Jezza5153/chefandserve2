-- The chats with the assistant, as Claude has to get them back: rows are only added, never changed.
-- `frozen` and `content` are text and not jsonb, because jsonb changes the order of the keys and a
-- chat has to go back in the same bytes every time. Only adds tables, so it can run at any moment.
CREATE TABLE IF NOT EXISTS "ai_prompt_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"frozen" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"surface" text NOT NULL,
	"provider" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"turn_id" uuid,
	"turn_started_at" timestamp with time zone,
	"next_seq" integer DEFAULT 0 NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_threads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "ai_threads_snapshot_id_ai_prompt_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."ai_prompt_snapshots"("id") ON DELETE no action ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_threads_one_active" ON "ai_threads" USING btree ("user_id","surface") WHERE "ai_threads"."status" = 'active';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_thread_messages" (
	"thread_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"display" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_thread_messages_thread_id_seq_pk" PRIMARY KEY("thread_id","seq"),
	CONSTRAINT "ai_thread_messages_thread_id_ai_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."ai_threads"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid,
	"user_id" text,
	"assistant_seq" integer NOT NULL,
	"position" integer NOT NULL,
	"tool_use_id" text NOT NULL,
	"tool" text NOT NULL,
	"risk" text NOT NULL,
	"input" jsonb,
	"preview" jsonb,
	"fingerprint" text,
	"saw_untrusted" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL,
	"result" jsonb,
	"expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "ai_actions_thread_id_ai_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."ai_threads"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "ai_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_actions_place_unique" ON "ai_actions" USING btree ("thread_id","assistant_seq","position");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_thread_subjects" (
	"thread_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"handed_over" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ai_thread_subjects_thread_id_kind_subject_id_pk" PRIMARY KEY("thread_id","kind","subject_id"),
	CONSTRAINT "ai_thread_subjects_thread_id_ai_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."ai_threads"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_thread_subjects_by_subject" ON "ai_thread_subjects" USING btree ("kind","subject_id");
