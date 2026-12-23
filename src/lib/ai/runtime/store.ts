/**
 * The chats with the assistant, as Claude has to get them back.
 *
 * Claude refuses a chat in which something earlier was changed. So rows are only added, by the one
 * who holds the turn, and the system prompt, tools and beta headers stay what they were at the start.
 *
 *   const turn = await startTurn(owner, { provider, frozen });   // null: already answering
 *   await ask(turn, { about, text });
 *   for (each step) {
 *     const answer = await brain.step({ frozen: turn.frozen, messages: await wire(turn), … });
 *     const calls = await appendAnswer(turn, answer, prepare);
 *     // stopped with pause_turn or schema_enforcement_failed: the next step right away
 *     // run the calls that do not wait, and report each with finishAction
 *     if (!(await appendResults(turn))) break;                    // nothing called, or a card waits
 *   }
 *   await releaseTurn(turn);                                      // always, in a finally
 *
 * After a card is decided: `continueTurn(owner)`, then `appendResults` and the same steps. It gives
 * a turn to one caller only, and only when every card of the answer is decided.
 */
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { and, asc, desc, eq, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";

import type { Audience } from "@/lib/ai/config";
import type { AiProvider } from "@/lib/ai/prices";
import type { ActionCard } from "@/lib/ai/runtime/action-card";
import { wordsFor, type CardWords, type Draft } from "@/lib/ai/runtime/card-words";
import type { Block, Frozen, StepAnswer, StopReason, WireMessage } from "@/lib/ai/runtime/step";
import type { RiskTier } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import { aiActions, aiThreadMessages, aiThreads, aiThreadSubjects, chefs, clients, shifts } from "@/lib/db/schema";
import { amsterdamDayKey, formatDutchDateTime, formatDutchTime } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";
import type { ShortlistEnvelope } from "@/lib/shortlist-envelope";

/** Whose chat, and which one. From the login, never from the browser. */
export type Owner = { userId: string; surface: Audience };

/** The right to add to a thread. After six minutes somebody else can take it over. */
export type Turn = { threadId: string; turnId: string; frozen: Frozen };
type Hold = Pick<Turn, "threadId" | "turnId">;

/** The thread was cleared, or somebody else took the turn over. Nothing was written: stop. */
export class TurnLostError extends Error {
  constructor() {
    super("This turn is no longer ours");
    this.name = "TurnLostError";
  }
}

/** From here on a new question starts a new thread. */
const FULL = 120_000;

const EMPTY = "Hier heb ik geen antwoord op. Stel je vraag op een andere manier.";
/** What an answer that broke off ends with. */
const BROKEN_OFF: Partial<Record<StopReason, string>> = {
  refusal: "Hier kan ik niet mee helpen. Probeer het anders te formuleren.",
  max_tokens: "Mijn antwoord werd te lang. Zal ik het korter maken?",
  model_context_window_exceeded: "Dit gesprek is te lang geworden. Ik begin een nieuw.",
};

const active = ({ userId, surface }: Owner) =>
  and(eq(aiThreads.userId, userId), eq(aiThreads.surface, surface), eq(aiThreads.status, "active"));
/** Longer than a request can last: whoever started the turn is gone. */
const free = sql`(${aiThreads.turnId} is null or ${aiThreads.turnStartedAt} < now() - interval '6 minutes')`;
const held = (turn: Hold) => and(eq(aiThreads.id, turn.threadId), eq(aiThreads.turnId, turn.turnId));
/** The thread a new one goes on from: the last one in which something was said. */
const before = ({ userId, surface }: Owner) => sql`(select id from ${aiThreads}
  where user_id = ${userId} and surface = ${surface} and next_seq > 0 order by created_at desc limit 1)`;

/** As it stands now: a card has two hours, and after six minutes nobody knows how a run ended. */
const status = sql<ActionView["status"]>`case
  when ${aiActions.status} = 'pending' and ${aiActions.expiresAt} <= now() then 'expired'
  when ${aiActions.status} = 'running' and ${aiActions.startedAt} < now() - interval '6 minutes' then 'unknown'
  else ${aiActions.status} end`;
/** Something that changes data is on its way. */
const writing = sql<boolean>`(${aiActions.risk} <> 'read' and ${status} = 'running')`;
/** A card that waits for the person or is being carried out. */
const undecided = sql<boolean>`(${aiActions.preview} is not null and ${status} in ('pending', 'running'))`;

/** Text that Postgres and Claude both take: no half emoji after a cut, no null character. */
const clean = (text: string) => text.toWellFormed().replaceAll("\0", "");
/** For a jsonb column, which refuses such text anywhere in the value. */
const json = (value: unknown) => JSON.stringify(value ?? null, (_, v) => (typeof v === "string" ? clean(v) : v));
const say = (text: string): Block => ({ type: "text", text });

/* ----- the turn ------------------------------------------------------------ */

export type Handover = {
  subjects: { kind: "chef" | "client" | "shift"; id: string; name: string }[];
  actions: ActionView[];
};

/**
 * The turn for a new question, or null when an answer is still being made. A thread goes on for as
 * long as it is used and fits; otherwise a new one starts. Until something is said in it,
 * `handover` tells what the one before was about.
 */
export async function startTurn(
  owner: Owner,
  { provider, frozen }: { provider: AiProvider; frozen: Frozen },
): Promise<(Turn & { handover: Handover | null }) | null> {
  const turnId = randomUUID();
  const bytes = JSON.stringify(frozen);
  const snapshotId = createHash("sha256").update(bytes).digest("hex");
  const goesOn = sql`(${aiThreads.provider} = ${provider} and ${aiThreads.snapshotId} = ${snapshotId}
    and ${aiThreads.lastUsedAt} > now() - interval '12 hours' and ${aiThreads.tokens} < ${FULL})`;

  const [same] = await db
    .update(aiThreads)
    .set({ turnId, turnStartedAt: sql`now()` })
    .where(and(active(owner), free, goesOn))
    .returning({ id: aiThreads.id, nextSeq: aiThreads.nextSeq });
  if (same) return { threadId: same.id, turnId, frozen, handover: same.nextSeq === 0 ? await handoverTo(owner) : null };

  await db.execute(sql`
    with old as (
      update ${aiThreads} set status = 'archived' where ${active(owner)} and ${free} and not ${goesOn} returning id
    )
    update ${aiActions} set status = 'expired' where thread_id in (select id from old) and status = 'pending'`);
  // Its first question names who the old thread was about, so erasure has to find the new one too.
  const { rows: made } = await db.execute(sql`
    with snapshot as (
      insert into ai_prompt_snapshots (id, frozen) values (${snapshotId}, ${bytes}) on conflict do nothing
    ), made as (
      insert into ai_threads (user_id, surface, provider, snapshot_id, turn_id, turn_started_at)
      values (${owner.userId}, ${owner.surface}, ${provider}, ${snapshotId}, ${turnId}, now())
      on conflict (user_id, surface) where status = 'active' do nothing
      returning id
    ), about as (
      insert into ai_thread_subjects (thread_id, kind, subject_id, handed_over)
      select made.id, s.kind, s.subject_id, true from made, ai_thread_subjects s
      where s.thread_id = ${before(owner)} and not s.handed_over
    )
    select id from made`);
  return made[0] ? { threadId: String(made[0].id), turnId, frozen, handover: await handoverTo(owner) } : null;
}

/**
 * The turn to go on after a card, or null: another card of the same answer still waits, somebody
 * else goes on already, or the results were given before.
 */
export async function continueTurn(owner: Owner): Promise<(Turn & { sawUntrusted: boolean }) | null> {
  const turnId = randomUUID();
  const last = sql`${aiActions.threadId} = ${aiThreads.id} and ${aiActions.assistantSeq} = ${aiThreads.nextSeq} - 1`;
  const { rows } = await db.execute(sql`
    update ${aiThreads} set turn_id = ${turnId}, turn_started_at = now()
    from ai_prompt_snapshots s
    where s.id = ${aiThreads.snapshotId} and ${active(owner)} and ${free}
      and exists (select 1 from ${aiActions} where ${last})
      and not exists (select 1 from ${aiActions} where ${last} and ${undecided})
    returning ${aiThreads.id}, s.frozen, (select bool_or(saw_untrusted) from ${aiActions} where ${last}) as saw_untrusted`);
  const [row] = rows;
  if (!row) return null;
  return { threadId: String(row.id), turnId, frozen: JSON.parse(String(row.frozen)), sawUntrusted: row.saw_untrusted === true };
}

/** With `newThread` the next question starts a new thread, for a chat that Claude does not take back. */
export async function releaseTurn(turn: Hold, { newThread = false } = {}): Promise<void> {
  await db
    .update(aiThreads)
    .set({ turnId: null, ...(newThread ? { tokens: FULL } : {}) })
    .where(held(turn));
}

/** Is this turn still ours? Not after a stop, or when the chat was cleared. */
export async function holdsTurn(turn: Hold): Promise<boolean> {
  return (await db.select({ id: aiThreads.id }).from(aiThreads).where(held(turn))).length > 0;
}

/** How long a stop waits for something that is being written down or sent at that moment. */
const LET_IT_FINISH_MS = 20_000;

/**
 * The person presses stop. This takes the turn over, wherever the answer is being made: from here on
 * nothing of it is stored, and `think` ends its call to the model. What is being carried out is not
 * cut off: the chat says how that ended, and then "Gestopt.". A card that waits stays open.
 */
export async function stopTurn(owner: Owner): Promise<void> {
  const turnId = randomUUID();
  const [taken] = await db
    .update(aiThreads)
    .set({ turnId, turnStartedAt: sql`now()` })
    .where(
      and(
        active(owner),
        sql`(${aiThreads.turnId} is not null or exists (
          select 1 from ${aiActions} where ${aiActions.threadId} = ${aiThreads.id} and ${writing}))`,
      ),
    )
    .returning({ threadId: aiThreads.id });
  if (!taken) return;
  const turn = { ...taken, turnId };
  try {
    const isWriting = () => db.select({ id: aiActions.id }).from(aiActions).where(and(eq(aiActions.threadId, turn.threadId), writing)).limit(1);
    for (const until = Date.now() + LET_IT_FINISH_MS; Date.now() < until && (await isWriting()).length > 0; ) await sleep(200);
    const { role, calls } = await lastSaid(turn);
    const answered = role === "assistant" && calls.length === 0;
    if (!answered && !calls.some((c) => c.undecided)) await endWithoutAnswer(turn, "Gestopt.");
  } catch (err) {
    if (!(err instanceof TurnLostError)) throw err; // cleared in the meantime
  } finally {
    await releaseTurn(turn);
  }
}

/**
 * The person clears the chat, also the part from before a new thread started. An answer that is still
 * being made is lost; of an action only the fact stays.
 */
export async function clearThread({ userId, surface }: Owner): Promise<void> {
  await db.execute(sql`
    with gone as (delete from ${aiThreads} where user_id = ${userId} and surface = ${surface} returning id)
    update ${aiActions}
    set input = null, preview = null, result = null, fingerprint = null,
      status = case when status = 'pending' then 'cancelled' else status end
    where thread_id in (select id from gone)`);
}

/* ----- what is said -------------------------------------------------------- */

type Display = { text: string; shortlist?: ShortlistEnvelope };
type Row = { role: WireMessage["role"]; content: Block[]; display?: Display | null };
const ours = (text: string): Row => ({ role: "assistant", content: [say(text)], display: { text } });

/** The only way into a thread: all of it at the end, or nothing. `also` can use `turn` in the same statement. */
async function append(turn: Hold, rows: Row[], { tokens, also }: { tokens?: number; also?: SQL } = {}): Promise<void> {
  const values = rows.map(({ role, content, display }, i) => {
    return sql`(${i}::int, ${role}, ${JSON.stringify(content)}, ${display ? json(display) : null}::jsonb)`;
  });
  const { rows: written } = await db.execute(sql`
    with turn as (
      update ${aiThreads}
      set next_seq = next_seq + ${rows.length}, last_used_at = now(), tokens = ${tokens ?? sql`tokens`}
      where ${held(turn)}
      returning id, user_id, next_seq - ${rows.length} as first
    ), said as (
      insert into ai_thread_messages (thread_id, seq, role, content, display)
      select turn.id, turn.first + r.i, r.role, r.content, r.display
      from turn, (values ${sql.join(values, sql`, `)}) as r (i, role, content, display)
    )${also ? sql`, also as (${also})` : sql``}
    select id from turn`);
  if (written.length === 0) throw new TurnLostError();
}

/** The whole thread, byte for byte as it was sent and received. */
export async function wire({ threadId }: Turn): Promise<WireMessage[]> {
  const rows = await db
    .select({ role: aiThreadMessages.role, content: aiThreadMessages.content })
    .from(aiThreadMessages)
    .where(eq(aiThreadMessages.threadId, threadId))
    .orderBy(asc(aiThreadMessages.seq));
  return rows.map(({ role, content }) => ({ role, content: JSON.parse(content) as Block[] }));
}

/** What the person typed. `about` is our own line in front of it, which the screen does not show. */
export async function ask(turn: Turn, { about, text }: { about: string; text: string }): Promise<void> {
  const { unanswered, results } = await loose(turn);
  const question = { role: "user" as const, content: [...results, say(clean(about)), say(clean(text))], display: { text } };
  await append(turn, unanswered ? [ours("Niet gelukt."), question] : [question], { also: dropLookups });
}

/** For a turn in which something was already done. */
export const REST_FAILED = "Daarna ging er iets mis. Vraag alleen de rest opnieuw.";

/** The turn stops without an answer. The fixed line makes the next question follow on Claude's side. */
export async function endWithoutAnswer(turn: Hold, why: "Gestopt." | "Niet gelukt." | typeof REST_FAILED): Promise<void> {
  const { results } = await loose(turn);
  await append(turn, results.length ? [{ role: "user", content: results }, ours(why)] : [ours(why)], { also: dropLookups });
}

export type Prepared = {
  tool: string;
  risk: RiskTier;
  input: unknown;
  /** Given: the call waits for approval. */
  card?: ActionCard;
  fingerprint?: string;
  sawUntrusted?: boolean;
  /** Why it cannot run. Comes back with the call, to be reported as failed. */
  refused?: Result;
};
export type Call = { id: string; tool: string; input: unknown; waits: boolean; refused?: Result };

/**
 * Store what Claude answered, and its tool calls in the same statement. Gives back the calls that
 * count, in order; the ones that do not wait have to be run and reported with `finishAction`.
 *
 * An answer is kept as it is, except for what Claude does not take back. After a stop on the schema
 * nothing is kept, and the same step can be done again.
 */
export async function appendAnswer(
  turn: Turn,
  { content, stopReason, usage }: Pick<StepAnswer, "content" | "stopReason" | "usage">,
  prepare: (call: { name: string; input: unknown }) => Promise<Prepared>,
  shortlist?: ShortlistEnvelope | null,
): Promise<Call[]> {
  if (stopReason === "schema_enforcement_failed") return [];
  const { kept, searching } = whatGoesBack(content, stopReason);
  const text = readable(kept);
  const wanted = kept.filter((b) => b.type === "tool_use");
  const calls = await Promise.all(
    wanted.map(async (b) => ({ id: randomUUID(), toolUseId: String(b.id), ...(await prepare({ name: String(b.name), input: b.input })) })),
  );

  const line = BROKEN_OFF[stopReason] ?? (text || calls.length > 0 || stopReason === "pause_turn" ? null : EMPTY);
  const said: Row[] = [
    ...(kept.length ? [{ role: "assistant" as const, content: kept, display: text ? { text, ...(shortlist ? { shortlist } : {}) } : null }] : []),
    ...(line ? [ours(line)] : []),
  ];
  if (said.length === 0) return []; // paused before the first word
  // While a tool of Claude's own runs, nobody can say anything in between. After a refusal the
  // question that was refused has to go, or the next one is refused as well.
  const noMoreQuestions = searching || stopReason === "refusal" || stopReason === "model_context_window_exceeded";
  const last = usage.at(-1);
  const size = last && Object.values(last.tokens).reduce((sum, n) => sum + n, 0);
  await append(turn, said, {
    tokens: noMoreQuestions ? FULL : size,
    also: calls.length
      ? sql`
        insert into ai_actions (id, thread_id, user_id, assistant_seq, position, tool_use_id, tool, risk, input, preview,
          fingerprint, saw_untrusted, status, expires_at, started_at)
        select c.id, turn.id, turn.user_id, turn.first, c.position, c.tool_use_id, c.tool, c.risk, c.input, c.preview,
          c.fingerprint, c.saw_untrusted,
          case when c.preview is null then 'running' else 'pending' end,
          case when c.preview is not null then now() + interval '2 hours' end,
          case when c.preview is null then now() end
        from turn, (values ${sql.join(
          calls.map(
            (c, i) => sql`(${c.id}::uuid, ${i}::int, ${c.toolUseId}, ${c.tool}, ${c.risk}, ${json(c.input)}::jsonb,
              ${c.card ? json(c.card) : null}::jsonb, ${c.fingerprint ?? null}, ${c.sawUntrusted ?? false}::boolean)`,
          ),
          sql`, `,
        )}) as c (id, position, tool_use_id, tool, risk, input, preview, fingerprint, saw_untrusted)`
      : undefined,
  });
  return calls.map(({ id, tool, input, card, refused }) => ({ id, tool, input, waits: card !== undefined, ...(refused && { refused }) }));
}

/**
 * What of an answer is kept.
 * - Refused: nothing, it is not complete.
 * - Broken off: no call, and no thinking that was cut off. Thinking blocks in a row are checked
 *   together, so the ones right before it go too.
 * - Finished by another model: from before the handover no thinking and no call.
 * Text without a character is never accepted back.
 */
function whatGoesBack(content: Block[], stop: StopReason): { kept: Block[]; searching: boolean } {
  if (stop === "refusal") return { kept: [], searching: false };
  const handover = content.findLastIndex((b) => b.type === "fallback");
  const found = new Set(content.map((b) => b.tool_use_id));
  const isSearching = (b: Block) => b.type === "server_tool_use" && !found.has(b.id);
  const isThinking = (b: Block) => b.type === "thinking" || b.type === "redacted_thinking";
  const last = content.at(-1);
  // Only the last block can be cut off. Then it has no signature.
  const end = last?.type === "thinking" && !last.signature ? content.findLastIndex((b) => !isThinking(b)) + 1 : content.length;
  const kept = content.slice(0, end).filter((b, i) => {
    if (b.type === "text") return b.text !== "";
    if (i < handover) return !["tool_use", "connector_text"].includes(b.type) && !isThinking(b) && !isSearching(b);
    if (BROKEN_OFF[stop]) return b.type !== "tool_use" && !isSearching(b);
    return true;
  });
  return { kept, searching: kept.some(isSearching) };
}

/** What the person reads. Another model goes on where the first one stopped, also halfway a word. */
function readable(content: Block[]): string {
  let all = "";
  let goesOn = true;
  for (const { type, text } of content) {
    if (type === "fallback") goesOn = true;
    if (type !== "text") continue;
    all += `${goesOn ? "" : "\n\n"}${text}`;
    goesOn = false;
  }
  return all.trim();
}

/**
 * Give Claude the result of every call of its last answer, in one message and in the order of the
 * answer. False: there was no call, or a card still waits.
 */
export async function appendResults(turn: Turn): Promise<boolean> {
  const { calls } = await lastSaid(turn);
  if (calls.length === 0 || calls.some((c) => c.undecided)) return false;
  await append(turn, [{ role: "user", content: calls.map(resultFor) }], { also: dropLookups });
  return true;
}

/** What was looked up is in the message now. Only what was done stays as a row. */
const dropLookups = sql`delete from ai_actions using turn where thread_id = turn.id and risk = 'read'`;

/** How the thread ends: who spoke last, and what Claude called there. */
async function lastSaid({ threadId }: Hold) {
  const [last] = await db
    .select({ role: aiThreadMessages.role, seq: aiThreadMessages.seq })
    .from(aiThreadMessages)
    .where(eq(aiThreadMessages.threadId, threadId))
    .orderBy(desc(aiThreadMessages.seq))
    .limit(1);
  const { toolUseId, risk, result, finishedAt, preview } = aiActions;
  const calls = await db
    .select({ toolUseId, risk, status, undecided, result, finishedAt, preview })
    .from(aiActions)
    .where(and(eq(aiActions.threadId, threadId), eq(aiActions.assistantSeq, last?.seq ?? -1)))
    .orderBy(asc(aiActions.position));
  return { role: last?.role, calls };
}

/** Close what is still open: a card that waits is off. Gives back what Claude has to hear first. */
async function loose(turn: Hold): Promise<{ unanswered: boolean; results: Block[] }> {
  await db
    .update(aiActions)
    .set({ status: "cancelled", finishedAt: sql`now()` })
    .where(sql`${status} = 'pending' and ${aiActions.threadId} in (select id from ${aiThreads} where ${held(turn)})`);
  const { role, calls } = await lastSaid(turn);
  return { unanswered: role === "user", results: calls.map(resultFor) };
}

function resultFor(call: Awaited<ReturnType<typeof lastSaid>>["calls"][number]): Block {
  const at = call.finishedAt ? ` (${formatDutchDateTime(call.finishedAt)})` : "";
  const content = ((call.result as Result | null)?.content ?? "") + changedBy(call.preview as StoredCard | null);
  const lookup = call.risk === "read";
  const block = (text: string) => ({ type: "tool_result", tool_use_id: call.toolUseId, content: text });
  switch (call.status) {
    case "done":
      return block(lookup ? content : `Uitgevoerd${at}. ${content}`);
    case "failed":
      return { ...block(`Niet gelukt${lookup ? "" : at}. ${content}`), is_error: true };
    case "cancelled":
      return block(`Niet uitgevoerd: geannuleerd door de gebruiker${at}.`);
    case "expired":
      return block("Niet uitgevoerd: verlopen.");
    default:
      return { ...block(lookup ? "Afgebroken." : "Uitkomst onbekend, controleer eerst."), is_error: true };
  }
}

/** Claude wrote a draft, and what went out is something else. */
function changedBy(card: StoredCard | null): string {
  if (!card?.changed) return "";
  const { subject, text } = card.changed;
  return ` De gebruiker had de tekst eerst zelf aangepast. Zo stond hij op de kaart: ${JSON.stringify({ onderwerp: subject, tekst: text })}`;
}

/* ----- the actions --------------------------------------------------------- */

/** `content` is for Claude, `outcome` for the person. */
export type Result = { content: string; outcome?: string };

/** The card as it was shown. `changed` is the text as the person made it. */
type StoredCard = ActionCard & { changed?: Draft };

/** What the screen gets: never the tool, its input or its result. */
export type ActionView = CardWords & {
  id: string;
  /** unknown: it was started and never reported back. */
  status: "pending" | "running" | "done" | "failed" | "cancelled" | "expired" | "unknown";
  card: ActionCard;
  /** The person changed the text on the card. */
  changed: boolean;
  outcome: string | null;
  /** Until when somebody can say yes, in Dutch time. */
  until: string | null;
  /** Of what stands on the card. A yes names it, so it only counts for the card that was on the screen. */
  version: string | null;
};

export const UNSURE = "Het is niet zeker of dit gelukt is. Controleer het eerst voordat je het opnieuw doet.";
const OUTCOME: Partial<Record<ActionView["status"], string>> = {
  running: "Dit wordt nu uitgevoerd.",
  cancelled: "Niet uitgevoerd: geannuleerd.",
  expired: "Niet uitgevoerd: dit stond te lang klaar. Vraag de assistent het opnieuw klaar te zetten.",
  unknown: UNSURE,
};

async function cards(where: SQL | undefined): Promise<(ActionView & { seq: number })[]> {
  const { id, assistantSeq: seq, preview, result, tool, input, expiresAt, fingerprint: version } = aiActions;
  const rows = await db
    .select({ id, seq, status, preview, result, tool, input, expiresAt, version })
    .from(aiActions)
    .where(and(where, isNotNull(aiActions.preview)))
    .orderBy(asc(aiActions.assistantSeq), asc(aiActions.position));
  return rows.map(({ preview, result, tool, input, expiresAt, ...row }) => {
    const { changed, ...card } = preview as StoredCard;
    return {
      ...row,
      card,
      changed: changed !== undefined,
      outcome: (result as Result | null)?.outcome ?? OUTCOME[row.status] ?? null,
      until: expiresAt && shortTime(expiresAt),
      ...wordsFor(tool, input, card),
    };
  });
}

/** "14:32", with the day when that is not today. */
const shortTime = (at: Date) => (amsterdamDayKey(at) === amsterdamDayKey(new Date()) ? formatDutchTime(at) : formatDutchDateTime(at));

/** A card of this person in this chat. While an answer is being made the card cannot be decided yet. */
const mine = (owner: Owner, id: string) =>
  sql`${aiActions.id} = ${id} and ${aiActions.threadId} in (
    select id from ${aiThreads} where ${eq(aiThreads.userId, owner.userId)} and ${eq(aiThreads.surface, owner.surface)})`;
const canDecide = (owner: Owner, id: string) =>
  sql`${aiActions.id} = ${id} and ${status} = 'pending' and ${aiActions.threadId} in (
    select id from ${aiThreads} where ${active(owner)} and ${free})`;
const viewOf = async (owner: Owner, id: string): Promise<ActionView | null> => (await cards(mine(owner, id)))[0] ?? null;

/** With a version: only when that is still what stands on the card. */
const asShown = (id: SQL, version: string | undefined) => (version === undefined ? id : and(id, eq(aiActions.fingerprint, version)));

/**
 * Approve: take the action to carry it out. Only one caller gets it; the others get how it stands.
 * Still `pending` there means that the text was changed since `version`, or that the answer is not
 * finished: then it works a moment later.
 */
export async function claimAction(owner: Owner, id: string, version?: string) {
  const [claimed] = await db
    .update(aiActions)
    .set({ status: "running", startedAt: sql`now()` })
    .where(asShown(canDecide(owner, id), version))
    .returning({
      id: aiActions.id,
      threadId: sql<string>`${aiActions.threadId}`,
      tool: aiActions.tool,
      input: aiActions.input,
      fingerprint: aiActions.fingerprint,
    });
  return claimed ? { claimed } : { claimed: null, view: await viewOf(owner, id) };
}

/** What a new card is made from when the person changes the text. Null: it can no longer be changed. */
export async function openAction(owner: Owner, id: string, version: string) {
  const [row] = await db
    .select({ tool: aiActions.tool, input: aiActions.input, card: aiActions.preview })
    .from(aiActions)
    .where(asShown(canDecide(owner, id), version));
  return row ? { open: { ...row, card: row.card as ActionCard } } : { open: null, view: await viewOf(owner, id) };
}

/** Put the new card in the place of the old one. The time until which it holds stays the same. */
export async function replaceCard(
  owner: Owner,
  id: string,
  version: string,
  { input, card, fingerprint }: { input: unknown; card: ActionCard; fingerprint: string },
  changed: Draft,
) {
  const rows = await db
    .update(aiActions)
    .set({ input: sql`${json(input)}::jsonb`, preview: sql`${json({ ...card, changed } satisfies StoredCard)}::jsonb`, fingerprint })
    .where(asShown(canDecide(owner, id), version))
    .returning({ id: aiActions.id });
  return rows.length > 0 ? { replaced: true as const } : { replaced: false as const, view: await viewOf(owner, id) };
}

/** Cancel one action. `cancelled` is false when it was already decided. */
export async function cancelAction(owner: Owner, id: string): Promise<{ cancelled: boolean; view: ActionView | null }> {
  const rows = await db
    .update(aiActions)
    .set({ status: "cancelled", finishedAt: sql`now()` })
    .where(canDecide(owner, id))
    .returning({ id: aiActions.id });
  return { cancelled: rows.length > 0, view: await viewOf(owner, id) };
}

/**
 * How a call ended. Also after six minutes, when it was read as unknown. When the thread is gone in
 * the meantime only the fact is kept.
 */
export async function finishAction(id: string, ended: "done" | "failed", result: Result): Promise<void> {
  await db
    .update(aiActions)
    .set({ status: ended, finishedAt: sql`now()`, result: sql`case when ${aiActions.threadId} is not null then ${json(result)}::jsonb end` })
    .where(and(eq(aiActions.id, id), eq(aiActions.status, "running")));
}

/** Is there a card that this person can still approve or cancel? */
export async function hasOpenCard(owner: Owner): Promise<boolean> {
  const rows = await db
    .select({ id: aiActions.id })
    .from(aiActions)
    .innerJoin(aiThreads, eq(aiThreads.id, aiActions.threadId))
    .where(and(active(owner), sql`${status} = 'pending'`))
    .limit(1);
  return rows.length > 0;
}

/* ----- the screen, and who it is about ------------------------------------- */

export type ThreadView = {
  threadId: string | null;
  messages: ({ seq: number; role: "user" | "assistant" } & Display)[];
  /** Every card in the chat, also decided ones. `seq` is the message it belongs to. */
  actions: (ActionView & { seq: number })[];
  /** What the person has to know of a call without a card: what it wrote down, or why it could not. */
  notes?: { seq: number; text: string }[];
  /** An answer is being made, or an action is being carried out. */
  answering?: boolean;
  /** When something was last said in the thread before this one, which is no longer shown. */
  earlier?: Date | null;
};

export async function threadView(owner: Owner): Promise<ThreadView> {
  const [thread] = await db
    .select({ id: aiThreads.id, createdAt: aiThreads.createdAt, answering: sql<boolean>`not ${free}` })
    .from(aiThreads)
    .where(active(owner));
  if (!thread) return { threadId: null, messages: [], actions: [] };
  const [rows, actions, notes, [previous]] = await Promise.all([
    db
      .select({ seq: aiThreadMessages.seq, role: aiThreadMessages.role, display: aiThreadMessages.display })
      .from(aiThreadMessages)
      .where(and(eq(aiThreadMessages.threadId, thread.id), isNotNull(aiThreadMessages.display)))
      .orderBy(asc(aiThreadMessages.seq)),
    cards(eq(aiActions.threadId, thread.id)),
    db
      .select({ seq: aiActions.assistantSeq, text: sql<string>`${aiActions.result} ->> 'outcome'` })
      .from(aiActions)
      .where(and(eq(aiActions.threadId, thread.id), isNull(aiActions.preview), sql`${aiActions.result} ->> 'outcome' is not null`))
      .orderBy(asc(aiActions.assistantSeq), asc(aiActions.position)),
    db
      .select({ lastUsedAt: aiThreads.lastUsedAt })
      .from(aiThreads)
      .where(
        and(
          eq(aiThreads.userId, owner.userId),
          eq(aiThreads.surface, owner.surface),
          eq(aiThreads.status, "archived"),
          sql`${aiThreads.nextSeq} > 0`,
          lte(aiThreads.createdAt, thread.createdAt),
        ),
      )
      .orderBy(desc(aiThreads.createdAt))
      .limit(1),
  ]);
  return {
    threadId: thread.id,
    messages: rows.map(({ display, ...row }) => ({ ...row, ...(display as Display) })),
    actions,
    notes,
    answering: thread.answering || actions.some((a) => a.status === "running"),
    earlier: previous?.lastUsedAt ?? null,
  };
}

/**
 * Write down which chefs, clients and shifts a thread is about. Erasure finds the thread with it.
 * Does nothing for a thread that was cleared: an action that did run must not fail on this.
 */
export async function noteSubjects(threadId: string, subjects: { kind: "chef" | "client" | "shift"; id: string }[]): Promise<void> {
  if (subjects.length === 0) return;
  await db.execute(sql`
    insert into ai_thread_subjects (thread_id, kind, subject_id)
    select distinct t.id, s.kind, s.id
    from ai_threads t, jsonb_to_recordset(${JSON.stringify(subjects)}::jsonb) as s (kind text, id text)
    where t.id = ${threadId}
    on conflict (thread_id, kind, subject_id) do update set handed_over = false where ai_thread_subjects.handed_over`);
}

/** What the thread before this one was about, and what came of its actions. */
async function handoverTo(owner: Owner): Promise<Handover | null> {
  const { rows: old } = await db.execute(sql`select ${before(owner)} as id`);
  if (!old[0]?.id) return null;
  const threadId = String(old[0].id);
  const [rows, actions] = await Promise.all([
    db
      .select({
        kind: aiThreadSubjects.kind,
        id: aiThreadSubjects.subjectId,
        chef: chefs.fullName,
        client: clients.companyName,
        role: shifts.roleNeeded,
        startsAt: shifts.startsAt,
      })
      .from(aiThreadSubjects)
      .leftJoin(chefs, and(eq(aiThreadSubjects.kind, "chef"), eq(chefs.id, aiThreadSubjects.subjectId)))
      .leftJoin(shifts, and(eq(aiThreadSubjects.kind, "shift"), eq(shifts.id, aiThreadSubjects.subjectId)))
      .leftJoin(
        clients,
        sql`${clients.id} = case ${aiThreadSubjects.kind} when 'client' then ${aiThreadSubjects.subjectId} else ${shifts.clientId} end`,
      )
      .where(and(eq(aiThreadSubjects.threadId, threadId), eq(aiThreadSubjects.handedOver, false))),
    cards(eq(aiActions.threadId, threadId)),
  ]);
  const subjects = rows.flatMap(({ kind, id, chef, client, role, startsAt }) => {
    const name = role && startsAt ? `${formatShiftRole(role)}, ${formatDutchDateTime(startsAt)}, ${client}` : (chef ?? client);
    return name ? [{ kind, id, name }] : [];
  });
  return { subjects, actions };
}
