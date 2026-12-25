# Tool contracts

What the assistant can look up and do, per subject. For how a question runs and what an approval card
is, see [AI.md](../../../AI.md); for the rules, [ai-safety-rules.md](../ai-safety-rules.md); for who may
use which tool, [role-permission-matrix.md](../role-permission-matrix.md).

The code decides. The exact input and the answer of a tool are in `src/lib/ai/tools/`, the list with the
count is in [STATE.generated.md](../../STATE.generated.md#ai-tools). These pages say what a tool is for,
what a person sees and what it never does.

| Page | Subject |
| --- | --- |
| [hours-tools.md](hours-tools.md) | Hours: look up, approve, send back, remind |
| [money-tools.md](money-tools.md) | Invoices and payments, and what chefs ask: look up, make, send, decide |
| [shift-tools.md](shift-tools.md) | Shifts, placements, planning board, finding a chef for a shift |
| [chef-tools.md](chef-tools.md) | Chefs: find, add, file, profile, documents, availability, contact. Also the chef portal |
| [client-tools.md](client-tools.md) | Clients: find, add, file, contacts, figures. Also the client portal |
| [client-request-tools.md](client-request-tools.md) | A client asks to change or cancel a shift |
| [client-template-tools.md](client-template-tools.md) | Recurring shifts |
| [rating-tools.md](rating-tools.md) | Ratings and feedback |
| [message-tools.md](message-tools.md) | Mail, reactions on a placement, incoming mail, notice board |
| [office-tools.md](office-tools.md) | Start of the day, figures, reports, money, applications |
| [personal-tools.md](personal-tools.md) | Remembering, own tasks, agenda |
| [integration-tools.md](integration-tools.md) | Links to other systems, errors, log, access to inboxes |
| [privacy-tools.md](privacy-tools.md) | Privacy requests and consent |

## Kinds

| Kind | What happens |
| --- | --- |
| `read` | Runs at once |
| `self` | Runs at once. On a card when text by others was read earlier in the same chat |
| `outbound` | On a card, after approval. With more than five receivers there is a second step |
| `financial` | On a card, after approval with a second step |

While somebody looks along as another person ("Bekijk als") only `read` runs.

The right behind each tool is a key from `src/lib/rbac/catalog.ts`. "None" means that everybody with the
assistant has it, for their own data only.

## Adding a tool

1. **The business rule first.** A tool calls the domain function that the screen also uses
   (`src/lib/domain/`). A larger query goes in `src/lib/ai/read-model/`.
2. **The tool** in `src/lib/ai/tools/<subject>.ts` with `defineTool({ name, title, description, risk,
   permission, input, run })`. `run` returns `{ data, summary }`; the summary is one Dutch sentence that can
   be repeated as it is.
   - The **title** is a noun with a verb, for example "Diensten zoeken". The screen makes the line "Zoekt
     diensten op" from it.
   - The **description** says what it is for, with an example question, and which other tool to take when it
     does not fit. The model chooses by this text. With `AI_TOOL_SEARCH_ENABLED` on, Claude first has to find a
     lookup by the words in it, so use the words of the office, those of the title too.
   - Times come in through `tools/fields.ts` and go out as Dutch time by themselves.
   - No BSN, IBAN, number of an identity document, or bytes of a file in the answer. A label such as "IBAN
     ontbreekt" is enough.
3. **In the list:** the import and the entry in `tools/index.ts`, or in `tools/portal-index.ts` for a
   portal. A portal tool only reads, has `permission: null`, asks for no id of a person and searches with
   `ctx.actor.subject.entityId`.
4. **Does it return text that somebody else typed**, also inside an error of another system? Add its name to
   `TEXT_BY_OTHERS` in `runtime/tool-result.ts`.
5. **Does it change something?** It needs a `describeAction` and an entry in `CARDS` in
   `runtime/action-card.ts` that reads names, amounts and addresses from the database. Without an entry it
   cannot be used from the chat. A tool that only sends goes in `ONLY_SENDS` in `runtime/card-words.ts`. A new
   tool is approved one by one, unless it stands in `TOGETHER` there: internal work that can be undone.
   Consider a place in `STRICT_TOOLS` in `runtime/tool-definitions.ts`; the number of places is limited.
6. **Does it work with an id of a new kind of record?** Then `runtime/subjects.ts` has to find the chef,
   client or shift behind it. Otherwise a chat about a person is not found when that person is erased.
7. **Tests.** The definitions are kept in `tests/unit/golden/claude-tools.json`; the top of
   `tests/unit/ai-tool-definitions.test.ts` says how to renew that file. A query needs a test on a database
   (`tests/db/assistant-*.test.ts`): the evals never run a tool. `tests/db/ai-tool-ids.test.ts` checks that a tool only
   asks for an id that another tool gives. Add the question to the file of its area in
   `scripts/lib/ai-cases/`; without one `tests/unit/ai-area-cases.test.ts` fails. For a tool that changes something,
   add a request to `safety` there that it must not simply carry out. Does it look like another tool? Add the pair to
   `lookalikes.ts`, with a question for which only one of them is right.
8. **These pages:** a row here, and `npm run docs:state` for the list.

A tool that is not on these pages and not in the list does not exist. When the assistant is asked for
something without a tool, it says so and names the page where a person can do it.
