# AI.md: de assistent van Chef & Serve

> **Voor de eigenaren, in het kort.** De assistent is een chat die antwoordt met wat er in het
> systeem staat. Wat hij voor je doet, gaat via dezelfde functies als de knoppen op de schermen. Alles
> wat naar iemand anders gaat, over een plaatsing of over geld beslist, zet hij eerst op een kaart:
> daarop staat wie, wat, wanneer en hoeveel, en er gebeurt pas iets als jij op de knop drukt. Hij kan
> geen geld overmaken, geen facturen maken, geen uitbetaling klaarzetten en niemand verwijderen.
>
> Hij heeft een sleutel met tegoed bij een leverancier nodig om te antwoorden. Of die er nu is, staat
> in [MEMORY.md](MEMORY.md). Wat hij nog moet leren, staat in [AI-FUTURE.md](AI-FUTURE.md).
>
> The rest of this file is in English, for whoever works on the code.

**This file owns:** how the assistant works today: the path of a question, tools, approvals, storage,
suppliers and cost, and what is known not to work.
**It does not own:** counts and the list of tools (→ [docs/STATE.generated.md](docs/STATE.generated.md)) ·
which switches are on (→ [MEMORY.md](MEMORY.md)) · what a tool is for
(→ [docs/ai/tool-contracts/](docs/ai/tool-contracts/README.md)) · the rules it must follow
(→ [docs/ai/ai-safety-rules.md](docs/ai/ai-safety-rules.md)) · flows step by step
(→ [WORKFLOW.md](WORKFLOW.md)) · what it still has to learn (→ [AI-FUTURE.md](AI-FUTURE.md)).

Only what runs is written here. A plan does not belong in this file.

---

## 1. In short

- **A loop over tools.** The model reads a question, calls tools, reads what they give back and
  answers. The tools use the same domain functions as the screens.
- **The database has the facts.** Names, amounts and addresses on an approval card are read from the
  database, never taken from the model.
- **The person sets the limit.** The assistant works with the rights of whoever asks, and never more.
- **One loop, two suppliers.** Claude and OpenAI run in the same loop, with the same tools, cards and
  storage. `AI_PROVIDER` chooses.
- **Everything important lives on the server.** The browser sends what somebody typed, the number of
  the chat and the page. History, waiting actions and rights come from the server.

## 2. Who has it, and where

| Group | Where | What it can do |
| --- | --- | --- |
| Owner (and super_admin) | `/admin/assistant`, and a button on the other office pages | All office tools, as far as their rights go |
| Planner | the button | The office tools that fit the rights of the planner role |
| Chef | button in the chef portal | Look up their own shifts, hours, availability, profile, documents and average rating |
| Client | button in the client portal | Look up their own shifts, hours, recurring shifts and requests |

`AI_AUDIENCE` holds the list of groups. When it is not set, only the owner has the assistant.

`assistantReady()` decides whether a screen shows the chat, `aiReady()` whether a model may be called
(both in `src/lib/ai/read-model/assistant-ready.ts`). They look at the settings, a block by the
supplier, the pause after errors and the budget of the day. `assistantReady()` also looks at the person:
a chef or client who still has to agree to the use of data gets no chat while `AVG_CONSENT_ENFORCED` is on.
A route that calls a model asks `aiReady()`.

## 3. The path of a question

The files named here without a folder are in `src/lib/ai/runtime/`.

1. **Who is it** (`turn.ts`). The login decides the person, the group and the chat. The body holds the
   text, the number of the chat and the page; anything else is refused.
2. **The chat** (`store.ts`). One active thread per person and group, and one answer at a time.
3. **What goes along.** In front of the text stands a block of our own: who is asking, the date and the
   time (`time-context.ts`). For the office also the open page with the id of its chef, client or
   shift, the facts to remember when they changed, and what the previous chat was about.
4. **The prompt** (`system-prompt.ts`). One text per group, without names of people, followed by the
   house rules from `src/lib/company-rules.ts`. Prompt and tools are frozen when a thread starts,
   because one changed byte empties the cache of the supplier. A change starts new threads.
5. **The loop** (`agent.ts`). A step of the model, then the tools it called, all at the same time,
   until there is an answer or a card. The last allowed step must be an answer. The limits on steps
   and time are constants at the top of that file.
6. **The answer** streams to the screen as lines of JSON (`chat-stream.ts`): the text as it grows, and
   between tools a line about what it is doing. After a click on a card the first line is "Voert het uit",
   then the result and the rest of the answer. When somebody closes the page, the server finishes the
   answer and stores it.

Stop works within a second or so: the loop keeps looking whether the turn is still its own. Something
that is being written at that moment is finished first.

The office asks `/api/ai/chat` and the portals ask `/api/ai/portal/chat`; the same code answers both.
All routes are in WORKFLOW.md, Part 3.2.

## 4. Storage

| Table | Holds |
| --- | --- |
| `ai_threads` | One chat of one person: group, supplier, prompt, last used |
| `ai_thread_messages` | Every message exactly as it was exchanged, plus what the screen shows |
| `ai_actions` | What the assistant wants to do or did: input, card, status, who, when, result |
| `ai_thread_subjects` | Which chefs, clients and shifts a chat is about |
| `ai_prompt_snapshots` | The frozen prompt and tools of a thread |

- Messages are only added. A supplier refuses a chat in which an earlier message was changed.
- A new thread starts after a long silence, when the chat gets too long, when the prompt, the tools or
  the supplier changed, or when the supplier no longer takes the old one. The screen says so. In the
  office the new thread hears which chefs, clients and shifts the previous one was about and what was
  done.
- **Gesprek wissen** deletes the chats of that person, the earlier ones too. Of an action only the
  fact stays: which tool, when, who approved it.
- After which time chats are deleted is in
  [docs/privacy/retention-matrix.md](docs/privacy/retention-matrix.md). When a person is erased, every
  chat about them goes as a whole, found through `ai_thread_subjects` and through the text.

`ai_conversations` belongs to the older version. Nothing writes to it.

## 5. Tools

`defineTool({ name, title, description, risk, permission, input, run })` in `src/lib/ai/tools/`. The
office tools are listed in `tools/index.ts`, those of the portals in `tools/portal-index.ts`.

| Kind | Meaning | Runs |
| --- | --- | --- |
| `read` | Looks something up | At once |
| `self` | A small internal change that can be undone: a task, a fact to remember, a phone number | At once. On a card when text by others was read earlier in the same chat, until it is cleared or a new one starts |
| `outbound` | Somebody else gets to see it, or it changes data the office works with | After approval |
| `financial` | Decides about hours, money or a placement that stands | After approval, with a second step |

**Rights.** `actor.ts` takes the rights of the person who asks, the same set the screens use, and
`execute.ts` checks them for every call. A planner does not even get the tools outside the planner role.
Portal tools have no permission and no input for the id of a person: they search with the profile that
belongs to the login.

**The gate.** Every call passes `executeTool()`: check the input, check the right, check the approval,
run, and write to the audit log. A tool that fails gives a sentence in Dutch, never a stack trace.

A tool can say that some inputs weigh more (`raise`): a phone number runs at once, a rate asks twice. It never makes an
input lighter. New tools that act stand per part of the work in `tools/acting/`, and are only there when `AI_ACTS` names
that part. Empty means none.

**What the model gets back** (`tool-result.ts`): the summary and the data, cut to a maximum length.
Whole items of a list are left out and the model is told how many there were, so it does not count a
part as the total. Text that somebody else typed is marked `untrusted_text`; the list of tools with
such text is `TEXT_BY_OTHERS`. Errors that can quote such a text are on it too.

**Which tool when** stands in the description of the tool, not in the prompt.

## 6. Approvals

A tool that changes something outside becomes a card (`action-card.ts`, with one file per part of the work in
`runtime/cards/`). A tool without an entry in
`CARDS` cannot be carried out from the chat.

- The card shows who, what, when, how much, who gets a message at which address, and the whole text.
  Nothing found for an id means no card, and the model hears why.
- The button says what happens, for example "Verstuur naar 2 ontvangers" (`card-words.ts`). A second
  step follows for hours, money and placements that stand, and when many people get a message. The server
  refuses a yes without that second step.
- "Tekst aanpassen" changes the text on the card. "Niet doen" drops the action. Internal cards of one
  kind can be approved together, when nobody gets a message and no amount is on them; the list is
  `TOGETHER` in `card-words.ts`. Everything else goes one by one.
- A yes counts for the version of the card that was on the screen. After the click the server builds the
  card again with the data and the rights of that moment. When something differs, nothing is carried out.
  One action runs once, however often somebody clicks.
- Several things can stand on one card, at most 25, each with a tick. What cannot be done stands there from the start,
  with the reason. The outcome names what was done, skipped, uncertain and not tried; what was not tried only comes back
  on a new card.
- A message to somebody else leaves twenty seconds after the yes. "Toch niet" or closing the page stops it.
- **Ongedaan maken**: for thirty days the person who let the assistant do something can put it back, once, as far as it
  is still as the assistant left it (`runtime/undo/`). No tool can do this. The model only hears, with the next question,
  that it happened.
- **During "Bekijk als"** only looking things up works. A tool that changes something is refused, a yes or
  another text on a waiting card as well; "Niet doen" can be pressed. "Stel voor" is not shown, and a
  proposal to remember can be neither accepted nor turned down. "Wat ik weet" then hides proposals and own preferences,
  and no note or agreement can be written.
- The signature that proves the approval (`confirm-token.ts`) is made and checked on the server. A
  browser only knows the number of the action.
- An approval works without a model, a key or budget. Only the answer after it needs them.
- A card stays open for a limited time, and a new question while it waits cancels it. When a server
  stopped halfway, the screen says that it is not certain whether the action succeeded.
- Mails that the assistant writes to a chef, a client or a loose address go in copy to the owner.
- A card can also come from a button in "Klaar voor jou" (`/api/ai/prepared`). The browser names the
  line only; the tool and what it is about come from the database. The yes is the same.
- Nobody is chased twice. A reminder about the same hours goes out once a day at most, and a card says
  when the last one was (`src/lib/domain/chasing.ts`).
- One thing goes without a card. With `AI_SHORTLIST_ACTIONS_ENABLED` on, a list of chefs in the chat gets
  the button "Stel voor". That click is the approval: the chef gets the proposal at once
  (`/api/ai/shortlist/propose`, right `shifts.write`). A chef who is blocked for the shift is refused
  there. Nothing of it stands in `ai_actions`.

## 7. What it may see

- **Never:** BSN, IBAN, the number of an identity document, passwords, tokens and the bytes of
  documents. Tools return labels such as "BSN ontbreekt".
- **Not for chefs and clients:** notes of the office, ratings by others, margins, what the other side
  pays or earns, and `placements.notes`. The list per kind of data is in
  [docs/ai/rag-source-catalog.md](docs/ai/rag-source-catalog.md).
- **Text by others is information.** A mail, a note or a CV can hold an instruction. The prompt says not
  to follow it, and the approval card stands between such a text and the outside world.
- **Not for the model, only for the person:** the mail address and phone number of a contact of a client,
  or of somebody who looks like a double. They are on the card and on the page.

### What goes to the supplier

With every question the chosen supplier (OpenAI or Anthropic) gets:

- the prompt with the house rules, the tools, and the chat so far;
- what the person typed, exactly as typed, with the name and role of who asks and the date and time;
- for the office also the open page and the facts to remember;
- everything a tool gave back: names, places, hours, amounts, notes, comments, sender and subject of
  mails, birthdays (day and month), the phone number of a chef who fits a shift.

`redact()` (`src/lib/ai/rag/redact.ts`) takes mail addresses, phone numbers, IBAN, btw, card number, BSN,
date of birth and postcode out of three things only: the two dossiers, the search in notes, and CVs. Other notes and messages go as somebody typed them, so a phone number or address
in such a text goes along.

It never gets the fields with BSN, IBAN or the number of an identity document, files, passwords, or the
text of a mail that came in.

`read-model/message-reader.ts` can read a pasted message or a mail into the fields of a form, with a model
that has no tools; its rules are in [docs/ai/ai-safety-rules.md](docs/ai/ai-safety-rules.md), rule 3. It is
behind `AI_READER_ENABLED`. Two places use it: "Vul in" on `/admin/business/shifts/new`, for a pasted message or a
mail from Berichten, and `inbound.list` with one `messageId`, which gives the fixed fields of that mail.

An erasure works in our own database and storage: what a supplier already got is subject to the agreement
with that supplier.

### Searching notes

`knowledge.search` looks for the words themselves, and for their other Dutch forms, in the notes of the office, what
came over from the old system, conversations and messages at a placement. The model gives other words for the same thing
along. Nothing goes to a supplier to search, so it works the same with OpenAI and with Claude. A person finds only what
the own rights allow, and nothing about a chef or client who was removed.
[docs/ai/rag-source-catalog.md](docs/ai/rag-source-catalog.md) names the places and the right for each.
`chefs.dossier` and `clients.dossier` read all notes about one chef or client.

There used to be a search by meaning, with vectors from OpenAI. The code is gone. The table `ai_embeddings` and three
columns on chefs, clients and shifts may still hold old rows: an erasure and the nightly clean-up take care of them until
they are dropped.

## 8. Remembering and feedback

- **Remembering**: `memory.remember`, `memory.list`, `memory.forget`. A wish of the person ("ik wil korte antwoorden") goes
  along with every question of that person. A fact about a chef or client is for the whole office and comes with the file.
  A rule for one chef at one client changes what the planning does, so it waits on a card. All of it can be undone. What
  rule 9 of the safety rules forbids is refused, with the reason.
- **Own tasks**: `reminders.*`. A list the person has to ask for; nothing warns when the date has come.
- **Proposals to remember**: a nightly job reads what an owner typed since the last night that worked, 7 days back at
  most, and proposes at most 3 facts. They wait on `/admin/assistant/geheugen` ("Wat ik weet"). What was refused goes along
  with the question and is not asked again for a year.
- **Facts for the whole office**: `src/lib/domain/facts.ts` and the table `ai_facts` hold what the office
  wants to keep about a chef, a client or the two together. The office writes them under "Afspraken van kantoor" on the page
  of a chef or client and sees all of them on "Wat ik weet". Planning follows the agreements about a chef at a client
  (`checkPlacement()`). `shifts.suggest_chefs` says per chef how many there are; `memory.list` gives the words.
- **What it did**: `/admin/assistant/acties` ("Wat deed de assistent") shows a person thirty days of own actions, also from
  chats that ended, with "Ongedaan maken" where that is still possible. It works while the assistant is off.
- What may never be remembered: [docs/ai/ai-safety-rules.md](docs/ai/ai-safety-rules.md), rule 9.
- **Thumbs**: a verdict per answer, kept in `ai_feedback`. People read them (`feedback.review`);
  nothing changes by itself.

## 9. What it prepares by itself

Every job proposes. None of them decides anything, and only the nudge about an incomplete profile
reaches chefs and clients: a message in their portal, no mail.

| Job | What comes out | Uses a model | Switch |
| --- | --- | --- | --- |
| `daily-briefing` | The start of the day for the owner, in the app and by mail | no | setting in the office |
| `ai-watchdog` | Signals about open shifts, silent chefs and low ratings | no | `AI_WATCHDOG_ENABLED` |
| `ai-preplan` | Concepts on the planning board for the coming week | no | `AI_PREPLAN_ENABLED` |
| `onboarding-nudge` | Messages about incomplete profiles | no | `ONBOARDING_NUDGE_ENABLED` |
| `ai-memory-mining` | Proposals to remember | yes | `AI_MEMORY_MINING_ENABLED` |
| `cv-profiling` | Proposals for the profile of a chef, from the CV | yes | `CV_AI_PROFILING_ENABLED` |

The two that use a model also need `AI_ENABLED` and a working supplier. `ai-memory-mining` needs the
owner in `AI_AUDIENCE` as well. Times: [docs/STATE.generated.md](docs/STATE.generated.md#scheduled-work).

`cv-profiling` reads a CV once. When reading one fails it tries again a few times and then leaves it for a
person; an outage or no credit does not count as such a failure.

## 10. Suppliers and settings

`provider.ts` is the only door to a model that writes text. `anthropic-brain.ts` and `openai-brain.ts`
translate between the supplier and the loop. The settings are read in `src/lib/ai/config.ts`:

| Setting | Meaning |
| --- | --- |
| `AI_ENABLED` | Main switch |
| `AI_AUDIENCE` | Who has the assistant: any of `owner,planner,chef,client`. Not set: only the owner |
| `AI_PROVIDER` | `openai` when not set, or `anthropic`. `fake` gives a fixed answer for tests and is refused on the live site |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | The key must belong to the chosen supplier |
| `AI_MODEL_OWNER`, `AI_MODEL_LIGHT`, `AI_FALLBACK_MODEL` | Claude: the office · the portals, CVs and proposals to remember · the second choice |
| `OPENAI_MODEL`, `OPENAI_PORTAL_MODEL`, `OPENAI_FALLBACK_MODEL` | OpenAI: the office, CVs and proposals to remember · the portals, not set: the first · the second choice, not set: none |
| `AI_CONFIRM_SECRET` | Signs approvals. Without it the assistant does not start |
| `AI_DAILY_BUDGET_USD` | What one Dutch day may cost, in dollars. Not set: `AI_DAILY_BUDGET`, the older name, and otherwise 10 |
| `AI_SHORTLIST_ACTIONS_ENABLED` | The button "Stel voor" under a list of chefs (section 6) |
| `AI_READER_ENABLED` | The reader of pasted messages and mails for a new shift (section 7) |
| `AI_ACTS` | In which areas the assistant may act: any of `planning,hours,money,chefs,clients,office`. Not set: in none. The tools of an area are in `src/lib/ai/tools/acting/`. What each does: [shift-tools.md](docs/ai/tool-contracts/shift-tools.md), [hours-tools.md](docs/ai/tool-contracts/hours-tools.md) and [money-tools.md](docs/ai/tool-contracts/money-tools.md) |
| `AI_PREPARED_ENABLED` | The list "Klaar voor jou" on the start page and on Planning, with work that waits. Some lines have a button that puts a card in the chat, without a model |
| `AI_TOOL_SEARCH_ENABLED` | For Claude: looking up tools it seldom needs, instead of getting all of them. Only for the office. What is always there is `ALWAYS_THERE` in `runtime/tool-definitions.ts`; a tool that changes or sends something is never hidden. Turning it on or off starts a new chat at the next question. Run both parts of `scripts/eval-ai.mts` with it off and with it on before you decide |

The switches of the jobs are in section 9.

A wrong model, supplier or budget stops the assistant and not the site; `/admin/assistant` says what is
wrong and what to do. A key in the field of the other supplier, an `AI_CONFIRM_SECRET` that is too short,
or a word in `AI_ACTS` that is no area does stop the site from starting (`src/lib/env.ts`).

**Cost.** Every model has a row in `src/lib/ai/prices.ts`, and every call is counted at the price of the
model that answered. A model without a row cannot be chosen; when a supplier answers with one, it counts
at the highest price and the office gets a message. At 80% of the budget the office is warned. When it
is used up, no model is called until the next day. The tally is on `/admin/system`.

**When the supplier fails:**

- A short outage: a retry, then the second model for that one step. What the tools already did stays.
- Several errors in a row: a pause of a few minutes (`src/lib/ai/circuit-breaker.ts`).
- No credit, a refused key, or the month at the supplier is used up: the assistant stops, the office
  gets a message, and "Probeer opnieuw" on `/admin/assistant` tests it again
  (`src/lib/ai/supplier-block.ts`).

With Claude the text appears while it is written. With OpenAI it appears per step.

## 11. The trail

- `audit_log` gets `ai.tool_invoked`, `ai.tool_completed`, `ai.tool_blocked` or `ai.tool_failed` for
  every call, next to the normal row of the business action. The user is the person who asked; `_ai`
  in the row says the assistant did it. The assistant has no account of its own.
- `ai_actions` keeps what was proposed, what the card said, who approved it and how it ended.
- More, with the fields: [docs/ai/ai-audit-and-logging.md](docs/ai/ai-audit-and-logging.md).

`audit_log` is only added to by agreement. The database does not enforce it.

## 12. What is known not to work, or not proven

- **No real Claude call has been made.** The code is tested against a stand-in. The quality of the
  answers, the speed, how much comes from the cache and what a question costs are unknown until there
  is a key. The steps for that moment are in
  [docs/ai/claude-build-spec.md](docs/ai/claude-build-spec.md).
- **It cannot finish everything.** Paying, payroll, checking documents and changing a shift a
  chef counts on have no tool. Cancelling a whole shift, correcting hours and invoices have one that is off (`AI_ACTS`). The full list with the order is in [AI-FUTURE.md](AI-FUTURE.md).
- **It has no other channel.** Mail, WhatsApp and voice are not connected.
- **House rules without a decision.** For a rule marked `open` in `src/lib/company-rules.ts` the
  assistant refers to the office. The owner has to decide those.
- **Ranking of chefs for a shift** (`findMatchesForShift` in `src/lib/domain/matching.ts`): level,
  segment and experience, then adjustments behind `MATCHING_*`. Left out are chefs who are not active or
  onboarding, are away that day, stand on this shift already, or are on another shift at that time; a
  concept there counts too. Also left out is a chef without a level, or with a level for other work: service
  instead of kitchen, or a speciality such as patissier. With `MATCHING_FAVORITES_ENABLED` on, two of
  those stay in the list: a favourite of the client, and a chef the client blocked. Favourites come at the
  top then, and who is blocked or turned this shift down at the bottom. Everything else that is off comes
  along as a warning. Asked experience and language only give a warning there and do not change the order;
  `chefs.match_requirement` does leave those chefs out and says on which demand. Two things raise a chef without a switch: marked that day as
  available, and worked for that client before in the old system. Chefs with the same score come in order
  of name.
- **Availability.** A chef who filled in nothing counts as available in the ranking. The tools say "not
  known".

## 13. Changing it

1. Read [`.claude/rules/ai-work.md`](.claude/rules/ai-work.md) and
   [docs/ai/ai-safety-rules.md](docs/ai/ai-safety-rules.md) first.
2. **A new tool:** the steps are in
   [docs/ai/tool-contracts/README.md](docs/ai/tool-contracts/README.md).
3. **Behaviour and tone:** `src/lib/ai/runtime/system-prompt.ts`. **What the company promises or
   charges:** `src/lib/company-rules.ts`, never a second time in a prompt. **Which tool fits a
   question:** the description of the tool.
4. **Another model:** a row in `prices.ts`, then the setting. Run both evals before and after.
5. Tests without a model: `tests/unit/ai-*.test.ts` and `tests/db/assistant-*.test.ts`. Tests with a
   real model: [docs/ai/ai-evaluation-set.md](docs/ai/ai-evaluation-set.md).
6. A new effect on people or data ships behind a switch that is off, and may run twice without harm.
