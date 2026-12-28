// Which database a script may touch. A list of allowed test databases, not of forbidden ones:
// a new address is refused until someone adds it here on purpose.
import { config } from "dotenv";

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];
/** Neon endpoint names. ep-ci-dummy does not exist; the workflow in .github uses it. */
const TEST_ENDPOINTS = ["ep-green-mouse", "ep-ci-dummy"];
const PRODUCTION = "ep-icy-scene";

const isOneOf = (names, endpoint) => names.some((n) => endpoint === n || endpoint.startsWith(`${n}-`));

/** Host name only: an address holds a password and must never reach the screen. */
function endpointOf(address) {
  let host;
  try {
    host = new URL(address).hostname;
  } catch {
    return null;
  }
  return LOCAL.includes(host) ? host : host.split(".")[0].replace(/-pooler$/, "");
}

/**
 * Returns the endpoint and, when the script may not run, the reason.
 * Both addresses count: transactions go through the unpooled one.
 */
export function judge(env, { mayBeProduction = false } = {}) {
  const [pooled, direct] = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"].map((name) => env[name] && endpointOf(env[name]));
  if (!pooled || !direct) return { refuse: "DATABASE_URL or DATABASE_URL_UNPOOLED is missing or not an address." };
  if (pooled !== direct) return { refuse: `The two addresses point to different databases: ${pooled} and ${direct}.` };
  if (LOCAL.includes(pooled) || isOneOf(TEST_ENDPOINTS, pooled)) return { endpoint: pooled };
  if (!mayBeProduction) return { refuse: `${pooled} is not a test database.` };
  if (!isOneOf([PRODUCTION], pooled)) return { refuse: `${pooled} is not a known database.` };
  if (env.ALLOW_PRODUCTION_SCRIPT !== "1") {
    return { refuse: `${pooled} is production. Start this with scripts/with-prod-env.sh.` };
  }
  return { endpoint: pooled };
}

/** Loads .env.local (settings already in the terminal win), then stops the script or names the database. */
export function guard(options) {
  config({ path: ".env.local", quiet: true });
  const { refuse, endpoint } = judge(process.env, options);
  if (refuse) {
    console.error(`Stopped before touching a database. ${refuse}`);
    process.exit(2);
  }
  console.error(`database: ${endpoint}`);
}
