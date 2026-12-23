# What the assistant may see, per source

The assistant gets data in two ways: a tool looks something up, or `knowledge.search` finds a piece of text in the
search index. This page says for each kind of data which way is allowed, and for whom. The index itself is described in
[rag-ingestion-contract.md](rag-ingestion-contract.md).

`src/lib/ai/rag/sources.ts` decides what goes into the index. A source that is not in that file does not get in.

## In the index

Personal data is taken out before anything is stored or sent (§Redaction of the contract). Names of chefs and clients
stay in, because without them a note says nothing.

| Source | Belongs to | Visibility |
| --- | --- | --- |
| Notes of the office about a chef (`chefs.notes`) | the chef | `admin_only` |
| Specialities, languages, segments and city of a chef | the chef | `chef_own_and_admin` |
| Text of a CV that the chef uploaded, not rejected, a PDF with text | the chef | `chef_own_and_admin` |
| Notes of the office about a client (`clients.notes`) | the client | `admin_only` |
| Notes and description of a shift | the client | `admin_only` |
| Notes of a conversation (`contact_logs`) | the chef or client | `admin_only` |
| How a finished placement went, with the rating | the client | `admin_only` |
| Messages about a placement | the client | `admin_only` |
| Our own documents about the system | nobody | `admin_only`, and only put in by hand (`scripts/rag-ingest.mts`) |

Only the assistant of the office searches the index. The chef and client portal have no tool for it. A colleague finds
only what fits their rights: notes and CVs of chefs with `chefs.read`, notes of clients, conversations and shifts with
`clients.read`, and placements and what was said about them with both.

## Restricted

Never in the index. Only a tool with the right of the page gives it, and only in this form:

| Data | What a tool gives |
| --- | --- |
| Phone number and mail address of chefs, clients and their contacts, and of somebody who looks like a double | Whether there is one. The address stands on the approval card and on the page. With chefs who fit a shift the phone number comes along, so the office can call. A note or message in which somebody typed one goes as it is; only the index, the dossiers, the search for literal words and CVs are cleaned |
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

Not in the index, not through a tool, not on a card, not in a log line:

- BSN, IBAN, name of the account holder, and the number of an identity document. A tool may say that it is there or
  missing.
- The content of an identity document, and any scan.
- Passwords, codes for login, links to reset something, sessions, keys and settings with a secret.
- Raw messages from other systems (`webhooks_received`, `payload_json`) and the fields that guard against abuse
  (`rate_limits`).
- `placements.notes` in an answer for a client or chef.

Did something from this list get into the index? Delete the rows, change the rule in `redact.ts` or `sources.ts`, raise
`REDACTION_VERSION`, and tell the super_admin: it can be a data breach that has to be reported.

## Chefs and clients about each other

| Who asks | May see |
| --- | --- |
| A client, about a chef on one of their shifts | Name, level, experience, languages, and the positive reasons for the proposal. A photo or document only when it was checked and marked for clients |
| A client, about messages | Only `placement_comments` with `visibility = 'client_visible'` |
| A chef, about a client | What is needed for the shift: company, place, times, arrival instructions |
| A chef, about messages | Only `visibility = 'chef_visible'` |
| A chef, about ratings | Own average, from `CHEF_AVERAGE_MIN_COUNT` ratings |

## Visibility enum

`src/lib/ai/rag/access.ts` checks three things before a piece of text reaches the model: does it belong to somebody the
asker may see, does the visibility allow it, and does a colleague have the rights for that source. A source that is not
in its list is shown to nobody.

| Value | Who |
| --- | --- |
| `public` | Everybody who is logged in |
| `chef_own_and_admin` | That chef and the office |
| `klant_own_and_admin` | That client and the office |
| `placement_bridge` | Both sides of a placement and the office |
| `admin_only` | The office |
| `super_admin_only` | super_admin |

## Broad index

A source that everybody may find would get `public`. Nothing has that now. Our own documents are `admin_only`: they
describe how the system works, and `docs/history/` is not in the index at all.

## A new source

- [ ] Is a tool enough? That is the default. An index is for searching long text by meaning.
- [ ] Who may see it? Choose the visibility, and the chef or client it belongs to.
- [ ] Which personal data is in it, and does `redact.ts` take that out?
- [ ] A row in `sources.ts` and on this page, and in `access.ts` which rights it takes. `scripts/smoke-ai-rag-retrieval.mts`
      checks that nothing else gets in.
- [ ] Does it disappear when a person is erased? Add it to the check on erasure as well.
