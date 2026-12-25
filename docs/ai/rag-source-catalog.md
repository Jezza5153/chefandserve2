# What the assistant may see, per source

The assistant gets data through its tools only. One of them, `knowledge.search`, looks through everything the office
wrote down. This page says for each kind of data in which form it comes, and for whom.

## Found by `knowledge.search`

The search looks for words, in all their Dutch forms, straight in the tables (`src/lib/domain/note-search.ts`). There is
no index and no copy, and nothing goes to a supplier to search. `redact()` takes contact details and numbers out of what
is found. Names of chefs and clients stay in, because without them a note says nothing.

| Source | Right |
| --- | --- |
| Conversations with a chef (`contact_logs`) | `chefs.read` |
| Notes about a chef, and what came over from the old system (`chefs.notes`, `dossier_notes`) | `chefs.read` and `chefs.write`, as the page of the chef |
| Conversations with a client and notes about a client | `clients.read` |
| How a chef does at a client (`match_intel`) | `chefs.read` and `clients.read` |
| Messages about a placement (`placement_comments`) | `chefs.read`, `clients.read` and `shifts.read` |

Only the assistant of the office has this tool. A source without its right is not searched, and the answer says so.
Somebody who was removed is never found. Not searched: `placements.notes`, the mailbox, CVs, and chats with the
assistant.

## Restricted

Not found by `knowledge.search`. Only a tool with the right of the page gives it, and only in this form:

| Data | What a tool gives |
| --- | --- |
| Phone number and mail address of chefs, clients and their contacts, and of somebody who looks like a double | Whether there is one. The address stands on the approval card and on the page. With chefs who fit a shift the phone number comes along, so the office can call. A note or message in which somebody typed one goes as it is; only the dossiers, the search in notes and CVs are cleaned |
| Hours, rates, margin, invoices, payroll | Amounts for who has the right. A chef sees their own pay, a client their own costs |
| Documents | Kind, name, status and expiry. Never the file, and of an identity paper not the name of the file either |
| Mail that came in | Sender, subject, kind and which chef or client it is from. Never the text |
| Mail we sent | To which address and whether it arrived, only for super_admin. Never the text |
| Log of changes | Who, what and when. Never the values |
| Privacy requests | Who asks, kind, status, term and whether the identity was checked. Never the text |
| Errors and links to other systems | Counts and the message. No content of a payload |
| Chats with the assistant | Nothing. There is no tool to read a chat of somebody else |
| What somebody asked the assistant to remember | Only that person's own list |

## NEVER

Not through a tool, not on a card, not in a log line:

- BSN, IBAN, name of the account holder, and the number of an identity document. A tool may say that it is there or
  missing.
- The content of an identity document, and any scan.
- Passwords, codes for login, links to reset something, sessions, keys and settings with a secret.
- Raw messages from other systems (`webhooks_received`, `payload_json`) and the fields that guard against abuse
  (`rate_limits`).
- `placements.notes` in an answer for a client or chef.

Did something from this list reach the assistant? Close the way it came, and tell the super_admin: it can be a data breach
that has to be reported. Did it stand in a note? Then take it out of the note, and look at the patterns in `redact.ts`.

## Chefs and clients about each other

| Who asks | May see |
| --- | --- |
| A client, about a chef on one of their shifts | Name, level, experience, languages, and the positive reasons for the proposal. A photo or document only when it was checked and marked for clients |
| A client, about messages | Only `placement_comments` with `visibility = 'client_visible'` |
| A chef, about a client | What is needed for the shift: company, place, times, arrival instructions |
| A chef, about messages | Only `visibility = 'chef_visible'` |
| A chef, about ratings | Own average, from `CHEF_AVERAGE_MIN_COUNT` ratings |

## A new source

- [ ] Is a tool of its own enough? That is the default. `knowledge.search` is for what the office writes down in its own words.
- [ ] Who may see it? The same right as the page it stands on.
- [ ] Which personal data is in it, and does `redact.ts` take that out?
- [ ] A row on this page, and in `tests/db/ai-knowledge-rights.test.ts` a note of that kind for each right.
- [ ] Does it disappear when a person is erased? Add it to the check on erasure as well.
