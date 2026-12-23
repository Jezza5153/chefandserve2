/** The chat as somebody sees it: the browser's side of it, on the real routes. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { ActionCardView } from "@/components/ai/ActionCardView";
import { ChatScreen } from "@/components/ai/AssistantChat";
import { createChatSession, isBusy, waiting, type Screen } from "@/components/ai/chat-session";
import type { ActionCard } from "@/lib/ai/runtime/action-card";
import { wordsFor } from "@/lib/ai/runtime/card-words";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";
import { db } from "@/lib/db/client";
import { aiActions, aiThreads, chefs, clients, rolePermissions, shiftHours } from "@/lib/db/schema";
import { formatDutchTime } from "@/lib/dutch-time";

import { breaksOff, calls, fails, fallsSilent, says, thinks } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, signIn } from "../_support/factories";
import { login, mails, onFetch } from "../_support/preload";
import { app, assistantOn, greets, open, openAiOn, settings, wishes } from "./_assistant";
import { show, words } from "./_chef-portal";

useDatabase();

type Test = Parameters<typeof assistantOn>[0];
type Send = (url: string, init?: RequestInit) => Promise<Response>;

/** The app, and Auth.js, which says who is logged in. */
const site: Send = async (url, init) => (url === "/api/auth/session" ? Response.json(login.session) : app(url, init));

/** Open the chat in a browser. `seen` holds everything that was on the screen, in order. */
async function browser(
  t: Test,
  { send = site, endpoint = "/api/ai/chat", silentMs, holdMs = 0 }: { send?: Send; endpoint?: string; silentMs?: number; holdMs?: number } = {},
) {
  const session = createChatSession({ endpoint, path: () => "/admin/business", send, lookEvery: 20, silentMs, holdMs });
  const seen: Screen[] = [];
  session.subscribe(() => seen.push(session.get()));
  const close = session.start();
  t.after(close);
  /** Wait until the screen looks like this. */
  const until = async (is: (screen: Screen) => boolean) => {
    for (const end = Date.now() + 15_000; !is(session.get()); ) {
      assert.ok(Date.now() < end, `it stays ${JSON.stringify(session.get())}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return session.get();
  };
  const ready = () => until((screen) => !isBusy(screen));
  const ask = async (text: string) => {
    session.type(text);
    await session.ask();
    return ready();
  };
  await ready();
  return { session, seen, close, until, ready, ask };
}
type Browser = Awaited<ReturnType<typeof browser>>;
const said = ({ chat }: Screen) => chat.messages.map((m) => m.content);
/** What somebody reads, with everything that is on the screen. */
const html = (session: Browser["session"], portal = false) => show(<ChatScreen portal={portal} screen={session.get()} session={session} />);

/** The connection falls away at the first event of an answer, or before anything came back. */
function dropping(what: "the answer" | "the question"): Send {
  let dropped = false;
  return async (url, init) => {
    if (dropped || init?.method !== "POST") return site(url, init);
    dropped = true;
    if (what === "the answer") await app(url, init);
    throw new TypeError("network error");
  };
}
const quiet = (t: { mock: { method: typeof test.mock.method } }) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
};

const find = (query: string) => calls("clients__find", { query });
const remember = (text: string) => calls("memory__remember", { text });
const mail = (chef: { id: string }, body = "Morgen om tien uur.") => calls("email__send_to_chef", { chefId: chef.id, subject: "Rooster", body });
const heard = (claude: ReturnType<typeof assistantOn>, request: number) => JSON.stringify(claude.requests[request]!.body.messages.at(-1)!.content);

/* ----- an answer while it is written ----------------------------------------- */

test("the text appears while it is written, and between two texts stands what the assistant does", async (t) => {
  assistantOn(t, [[thinks(), says("Ik kijk even voor je."), find("Noord")], says("Er is één hotel.")]);
  await makeClient({ companyName: "Hotel Noord" });
  await signIn({ role: "owner" });
  const { seen, ask } = await browser(t);
  const end = await ask("Ken je Hotel Noord?");

  const live = seen.flatMap((screen) => screen.live ?? []);
  const half = live.findIndex(({ writing }) => writing !== "" && writing.length < "Ik kijk even voor je.".length);
  const looks = live.findIndex(({ doing }) => /^(Zoekt|Leest) .*klant/i.test(doing));
  const second = live.findIndex(({ writing }) => writing.startsWith("Er"));
  assert.ok(half >= 0 && half < looks && looks < second, JSON.stringify([half, looks, second]));
  assert.deepEqual(live[looks]!.finished, ["Ik kijk even voor je."]);
  // What it does, not what for.
  assert.ok(!live.some(({ doing }) => doing.includes("Noord") || doing.includes("_")));
  assert.deepEqual(said(end), ["Ken je Hotel Noord?", "Ik kijk even voor je.", "Er is één hotel."]);
  // Who hears the screen gets the answer once, and whole.
  assert.deepEqual([...new Set(seen.map((screen) => screen.said))], ["", "Ik kijk even voor je.\nEr is één hotel."]);
});

test("when a part starts again only that part goes, and the end has it once", async (t) => {
  quiet(t);
  assistantOn(t, [[says("Eerst dit."), find("Noord")], breaksOff(says("Half een antw")), says("Heel.")]);
  await signIn({ role: "owner" });
  const { seen, ask } = await browser(t);
  const end = await ask("Vraag");
  const again = seen.find((screen) => screen.live?.doing.startsWith("Begint opnieuw"))!;
  assert.deepEqual([again.live!.finished, again.live!.writing], [["Eerst dit."], ""]);
  assert.deepEqual(said(end), ["Vraag", "Eerst dit.", "Heel."]);
});

test("nothing goes to the browser that is not for the person", async (t) => {
  const { hours } = await signedHours();
  assistantOn(t, [
    [thinks("Dit is een gedachte."), says("Ik kijk."), find("Geheim hotel")],
    calls("hours__approve", { hoursId: hours.id }),
    says("Klaar."),
  ]);
  await signIn({ role: "owner" });
  let network = "";
  const { session, ask } = await browser(t, {
    send: async (url, init) => {
      const res = await app(url, init);
      const [here, there] = res.body!.tee();
      void new Response(here).text().then((text) => (network += text));
      return new Response(there, res);
    },
  });
  await ask("Keur de uren goed");
  await session.decide("approve", waiting(session.get().chat), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(network, /Uren goedkeuren|uren/i);
  const hidden = ["gedachte", "Geheim hotel", "clients__find", "clients.find", "hours__approve", "hours.approve", "hoursId", "toolu_", "tokens", "usd", "claude-", hours.id];
  assert.deepEqual(hidden.filter((word) => network.includes(word)), []);
});

/* ----- stopping, closing, losing the connection ------------------------------- */

test("the stop button ends the answer on the server, says what was done, and the chat goes on at once", async (t) => {
  const claude = assistantOn(t, [[says("Ik schrijf het op."), remember("Hotel Noord wil twee koks")], fallsSilent(says("Een heel lang verhaal")), says("Dag.")]);
  const owner = await signIn({ role: "owner" });
  const { session, until, ask } = await browser(t);
  session.type("Onthoud dat, en vertel een lang verhaal");
  const asked = session.ask();
  await until((screen) => screen.live?.writing.startsWith("Een") === true);
  assert.match(await html(session), /Schrijft het antwoord….*<button[^>]*>Stop<\/button>/);

  const from = Date.now();
  await session.stop();
  await asked;
  assert.ok(Date.now() - from < 5_000);
  const stopped = session.get();
  assert.equal(isBusy(stopped), false);
  assert.deepEqual(said(stopped).slice(1), ["Ik schrijf het op.", 'Onthouden: "Hotel Noord wil twee koks".', "Gestopt."]);
  assert.equal((await wishes(owner.id)).length, 1);

  assert.equal(said(await ask("Dag")).at(-1), "Dag.");
  assert.equal(claude.requests.length, 3);
  assert.ok(!/>Stop</.test(await html(session)));
});

test("an older look at the chat does not take the place of an answer that is arriving", async (t) => {
  assistantOn(t, [says("Twee chefs.")]);
  await signIn({ role: "owner" });
  let slow = false;
  let late = () => {};
  const { session, seen, ready } = await browser(t, {
    send: async (url, init) => {
      const res = await app(url, init);
      if (slow && init?.method !== "POST") await new Promise<void>((resolve) => (late = resolve));
      return res;
    },
  });
  slow = true;
  session.look();
  session.type("Wie werkt er morgen?");
  const asked = session.ask();
  // Arrives halfway the answer.
  const stop = session.subscribe(() => session.get().live?.writing && late());
  await asked;
  await ready();
  stop();
  const from = seen.findIndex(({ live }) => live !== null);
  const to = seen.findLastIndex(({ live }) => live !== null);
  assert.ok(seen.slice(from, to).every(({ live, note }) => live !== null && note === null));
  assert.deepEqual(said(session.get()), ["Wie werkt er morgen?", "Twee chefs."]);
});

test("stopping after a yes leaves what was sent, and it is sent once", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  assistantOn(t, [mail(chef), fallsSilent(says("De mail is"))]);
  await signIn({ role: "owner" });
  const { session, until, ask } = await browser(t);
  await ask("Mail de chef");
  const decided = session.decide("approve", waiting(session.get().chat));
  await until((screen) => screen.live?.writing !== "" && screen.live !== null);
  assert.equal(mails.length, 1);
  await session.stop();
  await decided;
  assert.equal(mails.length, 1);
  assert.match(said(session.get()).at(-2)!, /Chef Een/);
  assert.equal(said(session.get()).at(-1), "Gestopt.");
});

test("a stop while a mail is on its way waits for that mail, and the chat says that it went", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  const claude = assistantOn(t, [mail(chef)]);
  let sending = 0;
  const slow = onFetch((url) => {
    if (!url.startsWith("https://api.resend.com/emails")) return undefined;
    sending++;
    return new Promise((resolve) => setTimeout(() => resolve(Response.json({ id: "mail" })), 400));
  });
  t.after(slow);
  await signIn({ role: "owner" });
  const { session, ready, ask } = await browser(t);
  await ask("Mail de chef");
  const decided = session.decide("approve", waiting(session.get().chat));
  while (sending === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  const { messages } = (await (await app("/api/ai/stop", { method: "POST" })).json()) as Screen["chat"];
  assert.match(messages.at(-2)!.content, /Chef Een/);
  assert.equal(messages.at(-1)!.content, "Gestopt.");
  await decided;
  assert.deepEqual(said(await ready()), messages.map((m) => m.content));
  assert.deepEqual([sending, claude.requests.length], [1, 1]);
});

test("a stop while one mail is on its way leaves the other card open", async (t) => {
  const [a, b] = [await makeChef(), await makeChef()];
  const claude = assistantOn(t, [[mail(a), mail(b)], says("Beide verstuurd.")]);
  t.after(
    onFetch((url) =>
      url.startsWith("https://api.resend.com/emails") && mails.length === 0
        ? (mails.push({ to: [a.email!], subject: "", html: "" }), new Promise((resolve) => setTimeout(() => resolve(Response.json({ id: "mail" })), 300)))
        : undefined,
    ),
  );
  await signIn({ role: "owner" });
  const { session, ready, ask } = await browser(t);
  await ask("Mail beide chefs");
  const [first] = waiting(session.get().chat);
  const decided = session.decide("approve", [first!]);
  while (mails.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  await session.stop();
  await decided;
  await ready();
  const left = waiting(session.get().chat);
  assert.deepEqual([mails.length, left.length, claude.requests.length], [1, 1, 1]);
  await session.decide("approve", left);
  assert.deepEqual(mails.map(({ to }) => to[0]), [a.email, b.email]);
  assert.equal(said(session.get()).at(-1), "Beide verstuurd.");
});

test("a yes is answered at once, and who clicks on another screen sees how it ended", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  assistantOn(t, [mail(chef), says("De mail is weg.")]);
  let sent = () => {};
  const arrives = new Promise<void>((resolve) => (sent = resolve));
  t.after(
    onFetch((url) =>
      url.startsWith("https://api.resend.com/emails") ? arrives.then(() => Response.json({ id: "mail" })) : undefined,
    ),
  );
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail de chef");
  const other = await browser(t);
  const cards = waiting(session.get().chat);
  const res = await app(`/api/ai/actions/${cards[0]!.id}`, {
    method: "POST",
    body: JSON.stringify({ decision: "approve", version: cards[0]!.version }),
  });
  assert.equal(res.status, 200);

  await other.session.decide("approve", cards);
  assert.match(other.session.get().note!.text, /wordt nu uitgevoerd/);
  sent();
  await res.text();
  const end = await other.ready();
  assert.deepEqual([said(end).at(-1), end.note], ["De mail is weg.", null]);
});

test("clearing the chat on another screen ends the answer here too, without a trace", async (t) => {
  assistantOn(t, [fallsSilent(says("Een heel lang verhaal"))]);
  await signIn({ role: "owner" });
  const { session, until, ready } = await browser(t);
  session.type("Vertel");
  const asked = session.ask();
  await until((screen) => screen.live?.writing !== "" && screen.live !== null);
  await app("/api/ai/conversation", { method: "DELETE" });
  await asked;
  const end = await ready();
  assert.deepEqual([said(end), end.input], [[], "Vertel"]);
  assert.match(end.note!.text, /bestaat niet meer/);
});

test("the chat is cleared only after a second yes, and the question says what goes along", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [says("Dag."), mail(chef)]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Dag");
  const page = async () => words(await html(session));
  assert.match(await page(), /Gesprek wissen/);

  session.askToClear(true);
  assert.match(await page(), /Het hele gesprek wissen\? Dat kun je niet terugdraaien\. Ja, wis het gesprek Niet wissen/);
  session.askToClear(false);
  assert.ok(!/Ja, wis het gesprek/.test(await page()));
  assert.equal(said((await browser(t)).session.get()).length, 2);

  session.askToClear(true);
  // Going on with the chat is a no.
  await ask("Mail de chef");
  assert.ok(!/Ja, wis het gesprek/.test(await page()));
  session.askToClear(true);
  assert.match(await page(), /Wat nog op je antwoord wacht, vervalt\./);
  await session.clear();
  assert.deepEqual([said(session.get()), session.get().clearing], [[], false]);
  assert.deepEqual(said((await browser(t)).session.get()), []);
});

test("an answer can be stopped from another screen than the one that asked", async (t) => {
  assistantOn(t, [fallsSilent(says("Een heel lang verhaal"))]);
  await signIn({ role: "owner" });
  const first = await browser(t);
  first.session.type("Vertel");
  const asked = first.session.ask();
  await first.until((screen) => screen.live?.writing !== "" && screen.live !== null);

  const second = createChatSession({ endpoint: "/api/ai/chat", path: () => "/admin", send: app, lookEvery: 20, holdMs: 0 });
  t.after(second.start());
  while (!second.get().loaded) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(isBusy(second.get()), true);
  await second.stop();
  await asked;
  await first.ready();
  for (const session of [first.session, second]) assert.deepEqual(said(session.get()), ["Vertel", "Gestopt."]);
});

test("closing the page does not end the work, and opening it again shows how it ended", async (t) => {
  assistantOn(t, [[says("Ik schrijf het op."), remember("Hotel Noord wil twee koks")], says("Dat staat genoteerd, en verder is er niets.")]);
  const owner = await signIn({ role: "owner" });
  const first = await browser(t);
  first.session.type("Onthoud dat Hotel Noord twee koks wil");
  // At the first letters.
  first.session.subscribe(() => first.session.get().live?.writing && first.close());
  await first.session.ask();

  const second = await browser(t);
  assert.deepEqual(said(second.session.get()), [
    "Onthoud dat Hotel Noord twee koks wil",
    "Ik schrijf het op.",
    'Onthouden: "Hotel Noord wil twee koks".',
    "Dat staat genoteerd, en verder is er niets.",
  ]);
  assert.equal((await wishes(owner.id)).length, 1);
});

test("a yes whose answer never came back is not sent again, and the screen shows what came of it", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  assistantOn(t, [mail(chef), says("De mail is weg.")]);
  await signIn({ role: "owner" });
  const first = await browser(t);
  await first.ask("Mail de chef");
  const { session, seen, ready } = await browser(t, { send: dropping("the answer") });
  await session.decide("approve", waiting(session.get().chat));
  const end = await ready();
  assert.ok(seen.some(({ note }) => /verbinding viel weg/.test(note?.text ?? "")));
  assert.equal(mails.length, 1);
  assert.deepEqual([end.chat.actions, said(end).at(-1), end.note], [[], "De mail is weg.", null]);
});

test("a question that never arrived comes back into the field, next to what was typed since", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  const { session, ready } = await browser(t, { send: dropping("the question") });
  session.type("Wie werkt er morgen?");
  const asked = session.ask();
  session.type("En vrijdag?");
  await asked;
  const end = await ready();
  assert.equal(end.input, "Wie werkt er morgen?\n\nEn vrijdag?");
  assert.match(end.note!.text, /niet aangekomen/);
  assert.deepEqual(end.chat.messages, []);
});

test("a question that was still on its way when the connection fell away is not given back", async (t) => {
  const claude = assistantOn(t, [says("Twee chefs.")]);
  await signIn({ role: "owner" });
  let first = true;
  const { session, ready } = await browser(t, {
    send: async (url, init) => {
      if (!first || init?.method !== "POST") return app(url, init);
      first = false;
      setTimeout(() => void app(url, init), 10);
      throw new TypeError("network error");
    },
  });
  session.type("Wie werkt er morgen?");
  await session.ask();
  const end = await ready();
  assert.deepEqual([said(end), end.input, end.note], [["Wie werkt er morgen?", "Twee chefs."], "", null]);
  assert.equal(claude.requests.length, 1);
});

for (const [when, answers] of [["before", false], ["during", true]] as const) {
  test(`a connection on which nothing comes any more ${when} an answer is given up, and the answer shows`, async (t) => {
    assistantOn(t, [says("Twee chefs.")]);
    await signIn({ role: "owner" });
    let first = true;
    const { session, seen, ready } = await browser(t, {
      silentMs: 200,
      send: async (url, init) => {
        if (!first || init?.method !== "POST") return app(url, init);
        first = false;
        const { signal, ...rest } = init;
        const res = await app(url, rest);
        const end = new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
        if (!answers) return end;
        return new Response(new ReadableStream({ start: (stream) => void end.catch((err) => stream.error(err)) }), res);
      },
    });
    session.type("Wie werkt er morgen?");
    await session.ask();
    assert.equal(said(await ready()).at(-1), "Twee chefs.");
    assert.ok(seen.some(({ note }) => /verbinding viel weg/.test(note?.text ?? "")));
  });
}

test("logged out while the connection was away: the question waits for whoever asked it", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  const { session, until } = await browser(t, { send: dropping("the question") });
  const owner = login.session;
  login.session = null;
  session.type("Wie werkt er morgen?");
  await session.ask();
  assert.deepEqual([session.get().input, session.get().asked, session.get().note!.login], ["", null, true]);
  login.session = owner;
  session.look();
  await until(({ input }) => input === "Wie werkt er morgen?");
});

test("a question whose answer got lost is not asked twice", async (t) => {
  const claude = assistantOn(t, [says("Twee chefs.")]);
  await signIn({ role: "owner" });
  const { session, ready } = await browser(t, { send: dropping("the answer") });
  session.type("Wie werkt er morgen?");
  await session.ask();
  const end = await ready();
  assert.deepEqual([said(end), end.input, end.note], [["Wie werkt er morgen?", "Twee chefs."], "", null]);
  assert.equal(claude.requests.length, 1);
});

/* ----- the chat belongs to the login ------------------------------------------ */

test("a reload brings back the chat and the open card, and somebody else sees neither", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  assistantOn(t, [[says("Kijk dit na."), mail(chef)]], { AI_AUDIENCE: "owner,planner" });
  await signIn({ role: "owner" });
  const first = await browser(t);
  const before = await first.ask("Mail de chef");
  const reloaded = await browser(t);
  assert.deepEqual(reloaded.session.get().chat, before.chat);
  assert.match(await html(reloaded.session), /Morgen om tien uur\./);

  await signIn({ role: "planner", grants: [] });
  // The same open page, when somebody comes back to it.
  reloaded.session.look();
  await reloaded.until(({ chat }) => chat.messages.length === 0);
  assert.ok(!/Chef Een|Morgen om tien uur/.test(await html(reloaded.session)));
});

test("after logging out nothing of the chat or the field stays on the page, and it comes back for the same person", async (t) => {
  assistantOn(t, [says("De marge is 12 procent.")]);
  await signIn({ role: "owner" });
  const { session, until, ask } = await browser(t);
  await ask("Wat is de marge?");
  const owner = login.session;
  login.session = null;
  session.type("En vorige maand?");
  await session.ask();
  const page = await html(session);
  assert.ok(!page.includes("12 procent"));
  assert.match(page, /uitgelogd/);
  assert.match(page, /href="\/login"/);
  assert.match(page, /Wat je had getypt, staat hier weer zodra je zelf bent ingelogd/);
  assert.ok(!page.includes("vorige maand"));

  login.session = owner;
  session.look();
  const back = await until(({ chat }) => chat.messages.length > 0);
  assert.deepEqual([said(back).at(-1), back.input, back.note], ["De marge is 12 procent.", "En vorige maand?", null]);
});

test("a login that ended while somebody was typing: the page says that the question comes back, and it does", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  const { session, until } = await browser(t);
  const owner = login.session;
  session.type("Wie werkt er morgen?");
  login.session = null;
  session.look();
  await until(({ note }) => note?.login === true);
  const page = await html(session);
  assert.match(page, /Wat je had getypt, staat hier weer zodra je zelf bent ingelogd/);
  assert.ok(!page.includes("Wie werkt er morgen"));
  login.session = owner;
  session.look();
  await until(({ input, note }) => input === "Wie werkt er morgen?" && note === null);
});

test("a question that is sent while nobody is logged in stays in the field", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  const { session } = await browser(t);
  login.session = null;
  for (const question of ["Wie werkt er morgen?", "En overmorgen?"]) {
    session.type(question);
    await session.ask();
  }
  const { input, asked, note } = session.get();
  assert.deepEqual([input, asked, note!.login], ["En overmorgen?", null, true]);
});

test("a page that opened without a connection still keeps what somebody typed from the next person", async (t) => {
  assistantOn(t, [], { AI_AUDIENCE: "owner,planner" });
  await signIn({ role: "owner" });
  let tries = 0;
  const { session, until } = await browser(t, {
    send: async (url, init) => {
      if (tries++ < 2) throw new TypeError("network error");
      return site(url, init);
    },
  });
  session.type("Is Chef Een nog te vertrouwen?");
  await new Promise((resolve) => setTimeout(resolve, 50));
  await signIn({ role: "planner", grants: [] });
  session.look();
  await until(({ input, loaded }) => input === "" && loaded);
});

test("who logs in on a page of somebody else finds an empty field, also when neither has a chat", async (t) => {
  assistantOn(t, [], { AI_AUDIENCE: "owner,planner" });
  await signIn({ role: "owner" });
  const { session, until } = await browser(t);
  const owner = login.session;
  await until(() => session.get().loaded);
  session.look();
  await new Promise((resolve) => setTimeout(resolve, 50));
  session.type("Is Chef Een nog te vertrouwen?");
  session.look();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(session.get().input, "Is Chef Een nog te vertrouwen?");

  await signIn({ role: "planner", grants: [] });
  const planner = login.session;
  session.look();
  await until(({ input, loaded }) => input === "" && loaded);
  session.type("Wie is er vrij?");
  for (const [who, typed] of [[owner, "Is Chef Een nog te vertrouwen?"], [planner, "Wie is er vrij?"]] as const) {
    login.session = who;
    session.look();
    await until(({ input }) => input === typed);
  }
});

test("an answer that arrives for somebody else leaves the page when another person logs in", async (t) => {
  assistantOn(t, [fallsSilent(says("De marge is 12 procent, en dat"))], { AI_AUDIENCE: "owner,planner" });
  await signIn({ role: "owner" });
  const { session, until } = await browser(t);
  const owner = login.session;
  session.type("Wat is de marge?");
  const asked = session.ask();
  await until((screen) => screen.live?.writing.includes("De marge") === true);
  await signIn({ role: "planner", grants: [] });
  session.look();
  const end = await until(({ live, loaded }) => live === null && loaded);
  await asked;
  assert.deepEqual([said(end), end.input], [[], ""]);
  assert.ok(!(await html(session)).includes("De marge"));
  login.session = owner;
  await app("/api/ai/stop", { method: "POST" });
});

test("when an older chat is no longer shown one line says so", async (t) => {
  assistantOn(t, greets(2));
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Dag");
  assert.ok(!/nieuw gesprek/.test(await html(session)));
  await db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '13 hours'` });
  const end = await ask("Ben je er nog?");
  assert.deepEqual(said(end), ["Ben je er nog?", "Dag."]);
  assert.match(words(await html(session)), /Dit is een nieuw gesprek\. Het gesprek van \w+ \d+ \w+ zie je hier niet meer\./);
});

/* ----- the cards --------------------------------------------------------------- */

test("the text of a mail can be changed on the card: that goes out, and Claude hears it", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een" });
  const claude = assistantOn(t, [mail(chef, "Morgen om tien uur."), says("Goed.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail de chef");
  const [card] = waiting(session.get().chat);
  assert.deepEqual(card!.draft, { subject: "Rooster", text: "Morgen om tien uur." });

  assert.equal(await session.change(card!, { subject: "Rooster van morgen", text: "Morgen om elf uur." }), null);
  const [changed] = waiting(session.get().chat);
  assert.equal(changed!.id, card!.id);
  assert.equal(changed!.until, card!.until);
  assert.equal(mails.length, 0);
  assert.match(words(await html(session)), /Rooster van morgen .*Morgen om elf uur\. .*zelf aangepast/);

  // A yes to the card as it was does not count for the text that stands there now.
  await session.decide("approve", [card!]);
  assert.equal(mails.length, 0);
  assert.match(session.get().note!.text, /intussen aangepast/);

  await session.decide("approve", waiting(session.get().chat));
  assert.equal(mails[0]!.subject, "Rooster van morgen");
  assert.ok(mails[0]!.html.includes("Morgen om elf uur.") && !mails[0]!.html.includes("tien uur"));
  const result = heard(claude, 1);
  assert.match(result, /zelf aangepast/);
  assert.match(result, /Morgen om elf uur\./);
});

test("when something else on the card is different too the person hears that, and only then", async (t) => {
  const client = await makeClient({ email: "oud@noord.test.invalid" });
  assistantOn(t, [calls("email__send_to_client", { clientId: client.id, subject: "Morgen", body: "Dag" })]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail de klant");
  const card = () => waiting(session.get().chat)[0]!;
  for (const text of ["Goedemorgen", "Goedemiddag"]) {
    assert.equal(await session.change(card(), { subject: `Over ${text}`, text }), null);
    assert.equal(session.get().note, null);
  }
  await db.update(clients).set({ email: "nieuw@noord.test.invalid" }).where(eq(clients.id, client.id));
  assert.equal(await session.change(card(), { subject: "Morgen", text: "Goedenavond" }), null);
  assert.match(session.get().note!.text, /meer veranderd dan je tekst/);
  assert.match(card().card.recipients[0]!, /<nieuw@noord\.test\.invalid>/);
});

test("a changed text is checked like the first one", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [mail(chef)]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail de chef");
  const card = () => waiting(session.get().chat)[0]!;
  const before = card();
  for (const draft of [{ text: "  " }, { text: "Goed", subject: "Rooster\r\nBcc: iemand" }, { text: "a".repeat(20_001) }]) {
    assert.match((await session.change(before, draft))!, /onderwerp en een tekst/);
  }
  await db.delete(rolePermissions);
  assert.match((await session.change(before, { text: "Goed" }))!, /geen rechten/);
  await db.update(chefs).set({ email: null }).where(eq(chefs.id, chef.id));
  const other = await browser(t);
  assert.deepEqual(waiting(other.session.get().chat)[0], before);
  // Too late.
  await db.update(aiActions).set({ expiresAt: new Date(0) });
  assert.equal(await session.change(before, { text: "Goed" }), null);
  assert.match(session.get().note!.text, /te lang klaar/);
  assert.equal(mails.length, 0);
});

test("somebody else cannot change a card", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [mail(chef)], { AI_AUDIENCE: "owner,planner" });
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail de chef");
  const [card] = waiting(session.get().chat);
  const owner = login.session;
  await signIn({ role: "planner", grants: [] });
  const other = await browser(t);
  assert.match((await other.session.change(card!, { text: "Iets anders" }))!, /bestaat niet/);
  login.session = owner;
  session.look();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(waiting(session.get().chat)[0]!.card.text, "Morgen om tien uur.");
});

test("the button says what happens, and the card until when it holds", async (t) => {
  const client = await makeClient({ email: "planning@noord.test.invalid" });
  assistantOn(t, [calls("email__send_to_client", { clientId: client.id, subject: "Morgen", body: "Dag" })]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail de klant");
  const [row] = await db.select().from(aiActions);
  const page = words(await html(session));
  // The copy to the office does not count.
  assert.match(page, /Verstuur naar 1 ontvanger /);
  assert.ok(page.includes(formatDutchTime(row!.expiresAt!)));
});

test("two actions in one answer each have their own yes and no", async (t) => {
  const [a, b] = [await makeChef({ fullName: "Chef Een" }), await makeChef({ fullName: "Chef Twee" })];
  const claude = assistantOn(t, [[mail(a), mail(b)], says("Eén verstuurd.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Mail beide chefs");
  const [first, second] = waiting(session.get().chat);
  // Mails are not approved together.
  assert.ok(!/Keur alle/.test(words(await html(session))));
  await session.decide("cancel", [first!]);
  assert.equal(claude.requests.length, 1);
  await session.decide("approve", [second!]);
  assert.deepEqual(mails.map((sent) => sent.to).flat(), [b.email]);
  assert.equal(said(session.get()).at(-1), "Eén verstuurd.");
});

const log = (chef: { id: string }) => calls("contacts__log", { targetType: "chef", targetId: chef.id, channel: "phone", note: "Gebeld" });

test("one yes for several actions stops at the first one of which nobody knows whether it arrived", async (t) => {
  const [a, b] = [await makeChef(), await makeChef()];
  assistantOn(t, [[log(a), log(b)]]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Leg vast dat ik beide chefs belde");
  const again = await browser(t, { send: dropping("the question") });
  await again.session.decide("approve", waiting(again.session.get().chat));
  const end = await again.ready();
  assert.equal(waiting(end.chat).length, 2);
});

test("a double click is one yes, and the answer keeps arriving", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [mail(chef), says("De mail is weg.")]);
  await signIn({ role: "owner" });
  const { session, seen, ready, ask } = await browser(t);
  await ask("Mail de chef");
  const cards = waiting(session.get().chat);
  await Promise.all([session.decide("approve", cards), session.decide("approve", cards)]);
  await ready();
  assert.equal(mails.length, 1);
  assert.ok(seen.some(({ live }) => live?.writing.startsWith("De")));
  assert.ok(seen.every(({ note }) => note === null));
});

test("actions of the same kind without money or a message go with one button", async (t) => {
  const [a, b] = [await makeChef({ fullName: "Chef Een" }), await makeChef({ fullName: "Chef Twee" })];
  const claude = assistantOn(t, [[log(a), log(b), mail(a)], says("Klaar.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Leg vast dat ik beide chefs belde, en mail Chef Een");
  assert.match(words(await html(session)), /3 acties wachten op je antwoord\. .*Keur alle 2 goed: contact vastleggen/);
  const same = waiting(session.get().chat).filter(({ together }) => together !== null);
  await session.decide("approve", same);
  assert.deepEqual(waiting(session.get().chat).map(({ card }) => card.title), ["Mail naar Chef Een"]);
  assert.equal(claude.requests.length, 1);
  await session.decide("cancel", waiting(session.get().chat));
  assert.equal(claude.requests.length, 2);
  assert.equal((heard(claude, 1).match(/Uitgevoerd/g) ?? []).length, 2);
});

async function signedHours() {
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: new Date("2026-10-12T08:00:00Z") } });
  const hours = await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "client_signed" });
  return { chef, hours };
}

const savedHours = async (id: string) => (await db.select().from(shiftHours).where(eq(shiftHours.id, id)))[0]!;

test("money asks a second time, with who and how much", async (t) => {
  const { chef, hours } = await signedHours();
  assistantOn(t, [calls("hours__approve", { hoursId: hours.id }), says("Goedgekeurd.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  await ask("Keur de uren goed");
  const [card] = waiting(session.get().chat);
  assert.ok(card!.sure!.question.includes(chef.fullName));
  assert.match(card!.sure!.question, /€\s?360,00.*Weet je het zeker\?$/);
  assert.match(card!.sure!.yes, /^Ja, /);
  assert.equal(card!.together, null);

  // The server counts too: one yes is not enough.
  const { status } = await savedHours(hours.id);
  await session.decide("approve", [card!]);
  assert.match(session.get().note!.text, /niets uitgevoerd: .*tweede bevestiging/);
  assert.equal((await savedHours(hours.id)).status, status);
  assert.equal(waiting(session.get().chat).length, 1);
  await session.decide("approve", [card!], true);
  assert.notEqual((await savedHours(hours.id)).status, status);
});

/* ----- when it does not work ---------------------------------------------------- */

test("an outage is told in Dutch, with the question back in the field", async (t) => {
  quiet(t);
  assistantOn(t, [fails.badKey]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  const end = await ask("Wie werkt er morgen?");
  assert.equal(end.input, "Wie werkt er morgen?");
  assert.deepEqual(said(end), ["Wie werkt er morgen?", "Niet gelukt."]);
  assert.ok(!/invalid|api|key|req_/i.test(end.note?.text ?? end.chat.notice!));
  assert.match(words(await html(session)), /Rooster, uren en berichten werken gewoon/);
  assert.match(words(await html(session, true)), /bel dan kantoor/);
});

test("switched off while a card waits: the screen offers only what the server still does", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [mail(chef)]);
  await signIn({ role: "owner" });
  const { session, until, ask } = await browser(t);
  await ask("Mail de chef");
  settings(t, { AI_ENABLED: "false" });
  session.look();
  await until(({ chat }) => chat.notice !== null);
  const page = async () => words(await html(session));
  assert.match(await page(), /De assistent staat uit\. Rooster, uren en berichten werken gewoon\. Wat hierboven klaarstaat kun je nog annuleren\. Goedkeuren kan pas weer/);
  await session.decide("approve", waiting(session.get().chat));
  assert.match(await page(), /Er is niets uitgevoerd/);
  assert.ok(!/nog goedkeuren/.test(await page()));
  assert.equal(mails.length, 0);
  await session.decide("cancel", waiting(session.get().chat));
  assert.deepEqual(waiting(session.get().chat), []);
});

test("without credit a card that waits can still be approved, and the screen says so", async (t) => {
  quiet(t);
  const chef = await makeChef();
  assistantOn(t, [mail(chef)]);
  await signIn({ role: "owner" });
  const { session, until, ask } = await browser(t);
  await ask("Mail de chef");
  await rememberSupplierBlock("no_credit");
  session.look();
  await until(({ chat }) => chat.notice !== null);
  assert.match(words(await html(session)), /wat hierboven klaarstaat kun je nog goedkeuren of annuleren/);
  await session.decide("approve", waiting(session.get().chat));
  assert.equal(mails.length, 1);
});

test("when one question fails the screen also says what does work", async (t) => {
  quiet(t);
  openAiOn(t, [{ status: 400, error: { message: "no such model for org-123" } }]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  const end = await ask("Wie werkt er morgen?");
  assert.deepEqual([end.input, end.chat.notice], ["Wie werkt er morgen?", null]);
  const page = words(await html(session));
  assert.match(page, /Er ging iets mis\. .*Rooster, uren en berichten werken gewoon\./);
  assert.ok(!page.includes("org-123"));
});

test("a question from elsewhere on the page is sent at once, unless a card still waits", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [says("Twee chefs."), mail(chef)]);
  await signIn({ role: "owner" });
  // The chat opens with the question, so it is not loaded yet.
  const session = createChatSession({ endpoint: "/api/ai/chat", path: () => "/admin/business", send: app, lookEvery: 20, holdMs: 0 });
  t.after(session.start());
  await session.arrive({ prompt: "Wie is er vrij?", send: true });
  assert.deepEqual(said(session.get()), ["Wie is er vrij?", "Twee chefs."]);

  await session.arrive({ prompt: "Hoe laat begint Hotel Noord?", send: false });
  assert.equal(session.get().input, "Hoe laat begint Hotel Noord?");
  session.type("Mail de chef");
  await session.ask();
  await session.arrive({ prompt: "En morgen?", send: true });
  assert.equal(session.get().input, "En morgen?");
  assert.equal(waiting(session.get().chat).length, 1);
  assert.match(words(await html(session)), /vervalt wat hierboven nog op je antwoord wacht/);
});

test("a line of 'Klaar voor jou' opens the chat with its card; a second one waits for the answer to the first", async (t) => {
  const claude = assistantOn(t, [], { AI_PREPARED_ENABLED: "true" });
  await signIn({ role: "owner" });
  const { client, chef, shift, placement } = await makeJob();
  const since = new Date(Date.now() - 7 * 86_400_000);
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "submitted", submittedAt: since });
  const { session } = await browser(t);
  const line = { prompt: "", send: true, prepared: `hours_unsigned:${client.id}` };
  await session.arrive(line);
  assert.equal(waiting(session.get().chat).length, 1);
  assert.match(words(await html(session)), /Herinnering over uren/);
  await session.arrive({ ...line });
  assert.match(session.get().note!.text, /wacht in het gesprek nog een actie op je antwoord/);
  assert.equal(waiting(session.get().chat).length, 1);
  assert.equal(claude.requests.length, 0);
});

test("a question from a button does not push out what somebody was typing", async (t) => {
  assistantOn(t);
  await signIn({ role: "owner" });
  const { session } = await browser(t);
  await session.arrive({ prompt: "Wie is er vrij?", send: false });
  await session.arrive({ prompt: "Wat mist er nog?", send: false });
  assert.equal(session.get().input, "Wat mist er nog?");
  session.type("Mail Hotel Noord");
  await session.arrive({ prompt: "Wie is er vrij?", send: false });
  await session.arrive({ prompt: "Wat mist er nog?", send: false });
  assert.match(session.get().input, /^Mail Hotel Noord\n\nWie is er vrij\?/);
});

test("a chef gets the same screen in the portal", async (t) => {
  assistantOn(t, [says("Je hebt morgen vrij.")], { AI_AUDIENCE: "owner,chef" });
  const user = await signIn({ user: { kind: "chef" } });
  await makeChef({ userId: user.id });
  const { seen, ask } = await browser(t, { endpoint: "/api/ai/portal/chat" });
  assert.equal(said(await ask("Werk ik morgen?")).at(-1), "Je hebt morgen vrij.");
  assert.ok(seen.some(({ live }) => live !== null && live.writing !== "" && live.writing !== "Je hebt morgen vrij."));
});

/* ----- a message waits a moment before it goes -------------------------------- */

const HOLD = 60;
const TWENTY = 20_000;
/** A mail to a chef that is ready, on a screen that waits before it sends. */
async function readyToSend(t: Parameters<typeof browser>[0], holdMs: number, ...next: string[]) {
  const chef = await makeChef({ fullName: "Chef Een" });
  assistantOn(t, [mail(chef), ...next.map((text) => says(text))]);
  await signIn({ role: "owner" });
  const view = await browser(t, { holdMs });
  const card = waiting((await view.ask("Mail de chef")).chat)[0]!;
  assert.equal(card.later, true);
  return { ...view, card };
}

test("after a yes a message leaves by itself, but not at once", async (t) => {
  const { session, seen, card } = await readyToSend(t, HOLD, "De mail is weg.");
  const decided = session.decide("approve", [card]);
  assert.equal(mails.length, 0);
  await decided;
  assert.equal(mails.length, 1);
  assert.equal(session.get().leaving, null);
  assert.ok(seen.some(({ leaving }) => leaving !== null));
});

test("with \"Toch niet\" nothing is sent and the card waits again", async (t) => {
  const { session, card } = await readyToSend(t, TWENTY);
  const decided = session.decide("approve", [card]);
  assert.match(words(await html(session)), /Wordt over 20 seconden verstuurd\. Toch niet/);
  // Nothing else can be asked or decided in that time.
  await session.decide("approve", [card]);
  session.keep();
  await decided;
  assert.deepEqual([mails.length, session.get().leaving, isBusy(session.get())], [0, null, false]);
  assert.equal(session.get().note!.text, "Er is niets verstuurd. De kaart wacht nog.");
  assert.deepEqual(waiting(session.get().chat).map(({ id }) => id), [card.id]);
  assert.deepEqual((await open()).actions!.map((a) => a.status), ["pending"]);
});

test("closing the page in that time sends nothing", async (t) => {
  const { session, close, card } = await readyToSend(t, TWENTY);
  const decided = session.decide("approve", [card]);
  close();
  await decided;
  assert.equal(mails.length, 0);
  assert.deepEqual((await open()).actions!.map((a) => a.status), ["pending"]);
});

test("a computer that slept in that time sends nothing when it wakes up", async (t) => {
  const { session, card } = await readyToSend(t, HOLD);
  const now = Date.now;
  t.after(() => void (Date.now = now));
  const decided = session.decide("approve", [card]);
  Date.now = () => now() + 60_000;
  await decided;
  Date.now = now;
  assert.equal(mails.length, 0);
  assert.match(session.get().note!.text, /^Er is niets verstuurd: deze pagina stond een tijd stil\./);
  assert.deepEqual(waiting(session.get().chat).map(({ id }) => id), [card.id]);
});

test("money does not wait: it has its second question", async (t) => {
  const { hours } = await signedHours();
  assistantOn(t, [calls("hours__approve", { hoursId: hours.id }), says("Klaar.")]);
  await signIn({ role: "owner" });
  const { session, seen, ask } = await browser(t, { holdMs: TWENTY });
  const card = waiting((await ask("Keur ze goed")).chat)[0]!;
  assert.equal(card.later, false);
  await session.decide("approve", [card], true);
  assert.ok(seen.every(({ leaving }) => leaving === null));
  assert.equal(said(session.get()).at(-1), "Klaar.");
});

/* ----- putting something back ------------------------------------------------- */

test("under what was done stands a button that puts it back, and after it that this happened", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een", phone: "06 11 11 11 11" });
  assistantOn(t, [calls("chefs__update_contact", { chefId: chef.id, phone: "06 22 22 22 22" }), says("Aangepast.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  const { chat } = await ask("Pas het nummer aan");
  assert.match(words(await html(session)), /Ongedaan maken/);

  await session.undo(chat!.messages.find((m) => m.undo)!.undo!.id);
  const page = words(await html(session));
  assert.match(page, /Ongedaan gemaakt om \d\d:\d\d\./);
  assert.ok(!page.includes("Ongedaan maken"));
  assert.equal((await db.select({ phone: chefs.phone }).from(chefs))[0]!.phone, "06 11 11 11 11");
});

test("when it cannot go back the screen says why, and nothing is lost", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een", phone: "06 11 11 11 11" });
  assistantOn(t, [calls("chefs__update_contact", { chefId: chef.id, phone: "06 22 22 22 22" }), says("Aangepast.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  const { chat } = await ask("Pas het nummer aan");
  await db.update(chefs).set({ phone: "06 33 33 33 33" });
  session.type("Nog iets");
  await session.undo(chat!.messages.find((m) => m.undo)!.undo!.id);
  assert.match(session.get().note!.text, /^Er is niets teruggezet\./);
  assert.deepEqual([session.get().input, isBusy(session.get())], ["Nog iets", false]);
});

test("the question before clearing says that things cannot be undone after it, when there are any", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een", phone: "06 11 11 11 11" });
  assistantOn(t, [says("Dag."), calls("chefs__update_contact", { chefId: chef.id, phone: "06 22 22 22 22" }), says("Aangepast.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  const question = async () => {
    session.askToClear(true);
    const page = words(await html(session));
    session.askToClear(false);
    return page;
  };
  await ask("Dag");
  assert.ok(!(await question()).includes("niet meer ongedaan maken"));
  await ask("Pas het nummer aan");
  assert.match(await question(), /Daarna kun je acties uit dit gesprek niet meer ongedaan maken\./);
});

test("a list has a tick on every line that can be done, and the reason at every line that cannot", async () => {
  const items = [{ label: "Chef Een", amountCents: 10_000 }, { label: "Chef Twee", amountCents: 5_000 }, { label: "Chef Drie", leftOut: "geen tarief" }];
  const card: ActionCard = { title: "Uren goedkeuren", risk: "financial", lines: [], recipients: [], items, undo: { can: false } };
  const waits = { id: "1", status: "pending", card, changed: false, outcome: null, until: null, version: "1", undo: null, rest: null } as const;
  const action = { ...waits, ...wordsFor("hours.approve", {}, card) };
  const page = await show(<ActionCardView action={action} busy={false} onDecide={() => {}} onChange={async () => null} />);
  assert.equal(page.match(/type="checkbox"/g)!.length, 2);
  assert.equal(page.match(/checked=""/g)!.length, 2);
  assert.match(words(page), /Chef Een € 100,00 Chef Twee € 50,00 Samen: € 150,00 Dit kan nu niet, en gebeurt ook niet: Chef Drie: geen tarief/);
  assert.match(words(page), /Dit kan niet ongedaan worden gemaakt\. Uren goedkeuren \(2\) Niet doen/);
});

test("what was done in an earlier chat has its button above the chat, and what was not tried has one that asks for it", async (t) => {
  assistantOn(t, [says("Dag.")]);
  await signIn({ role: "owner" });
  const { session, ask } = await browser(t);
  const screen = await ask("Dag");
  const page = (chat: Partial<Screen["chat"]>) => show(<ChatScreen portal={false} screen={{ ...screen, chat: { ...screen.chat, ...chat } }} session={session} />);
  const plain = words(await page({}));
  assert.ok(!plain.includes("Ongedaan maken") && !plain.includes("Eerder gedaan") && !plain.includes("Zet de rest klaar"));

  const before = [{ text: "Belofte vastleggen: staat erin.", undo: { id: "1", said: null } }];
  assert.match(words(await page({ before })), /Eerder gedaan, en nog ongedaan te maken \(1\) Belofte vastleggen: staat erin\. Ongedaan maken/);
  const clearing = await show(<ChatScreen portal={false} screen={{ ...screen, clearing: true, chat: { ...screen.chat, before } }} session={session} />);
  assert.match(words(clearing), /acties uit dit gesprek en eerdere gesprekken niet meer ongedaan maken\./);
  const messages = [...screen.chat.messages, { role: "assistant" as const, content: "Uren goedkeuren: 1 van 2 gedaan.", rest: "Zet de rest klaar van ..." }];
  assert.match(words(await page({ messages })), /1 van 2 gedaan\..* Zet de rest klaar/);
});

/* ----- the last moment, and the lines without a tick --------------------------- */

test("\"Toch niet\" when the time is just up takes nothing back: the message goes, once", async (t) => {
  const { session, card } = await readyToSend(t, HOLD, "De mail is weg.");
  session.subscribe(() => session.get().leaving === null && session.keep());
  await session.decide("approve", [card]);
  assert.equal(mails.length, 1);
  assert.deepEqual([said(session.get()).at(-1), session.get().note], ["De mail is weg.", null]);
});

test("a yes says which lines have no tick, and a card without lines says nothing of them", async (t) => {
  const chef = await makeChef();
  assistantOn(t, [mail(chef)]);
  await signIn({ role: "owner" });
  const sent: Record<string, unknown>[] = [];
  const send: Send = (url, init) => {
    if (!url.startsWith("/api/ai/actions/")) return site(url, init);
    sent.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({ error: "Niet nu." }, { status: 409 }));
  };
  const { session, ask } = await browser(t, { send });
  const card = waiting((await ask("Mail de chef")).chat)[0]!;
  await session.decide("approve", [card], false, [1, 3]);
  await session.decide("approve", [card]);
  assert.deepEqual(sent.map(({ leaveOut }) => leaveOut), [[1, 3], undefined]);
});

test("when somebody else logs in during that time nothing is sent", async (t) => {
  const { session, until, card } = await readyToSend(t, TWENTY);
  const decided = session.decide("approve", [card]);
  await signIn({ role: "planner", grants: [] });
  session.look();
  await until(({ leaving }) => leaving === null);
  await decided;
  assert.equal(mails.length, 0);
});
