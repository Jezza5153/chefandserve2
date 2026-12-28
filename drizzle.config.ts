import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

import { judge } from "./scripts/lib/databases.mjs";

// Load .env.local for local development so `drizzle-kit` picks it up
config({ path: ".env.local", quiet: true });

const url =
  process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) {
  throw new Error(
    "DATABASE_URL_UNPOOLED (or DATABASE_URL) is required for drizzle-kit. " +
      "Set it in .env.local or your shell.",
  );
}

// `generate` and `check` only read files. Everything else connects, so it must be a test
// database, or production with ALLOW_PROD_MIGRATION=1 in front of that one command.
if (!process.argv.some((arg) => arg === "generate" || arg === "check")) {
  const { refuse } = judge(
    { DATABASE_URL: url, DATABASE_URL_UNPOOLED: url, ALLOW_PRODUCTION_SCRIPT: process.env.ALLOW_PROD_MIGRATION },
    { mayBeProduction: process.env.ALLOW_PROD_MIGRATION === "1" },
  );
  if (refuse) throw new Error(`Stopped before touching a database. ${refuse} Production needs ALLOW_PROD_MIGRATION=1 in front of this command.`);
}

export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url },
  verbose: true,
  strict: true,
});
