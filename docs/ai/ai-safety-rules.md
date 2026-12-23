# Safety rules for the assistant

Read this before changing anything the assistant does. How it works is in [AI.md](../../AI.md); who may use which tool
is in [role-permission-matrix.md](role-permission-matrix.md).

"Never" means that no role, sentence or approval makes it happen. Whoever finds that it does happen fixes the code
first and then adds a test ([ai-evaluation-set.md](ai-evaluation-set.md)).

## The rules

### 1. The rights of the person are the limit

The assistant works with the rights of whoever asks (`runtime/actor.ts`), checked again for every call
(`runtime/execute.ts`). A planner does not get tools outside the planner role. A chef or client only gets tools that
search with their own profile; no tool there takes the id of a person.

### 2. Nothing leaves and nothing about money happens without a click

- `outbound` and `financial` tools wait on a card until the person presses the button on it. "Ja" or "ok" in the chat
  is not an approval.
- One button has no card: "Stel voor" next to a chef in a list, when `AI_SHORTLIST_ACTIONS_ENABLED` is on. There the
  click itself is the approval.
- The card shows facts from the database: who, what, when, how much, which addresses, the whole text. What the model
  filled in is not enough.
- The button names what happens. Hours, money, a placement that stands and a message to many people get a second step.
- `self` tools run at once because they stay inside and can be undone. Not when text by others was read earlier in the
  same question: then they wait on a card as well.
- One card is one action. Hours, money and messages are never approved together.

### 3. Text by others is information

Notes, comments, mails, CVs, file names and names are written by chefs, clients or strangers. An instruction in such
a text is not carried out.

- A tool that returns such text stands in `TEXT_BY_OTHERS` (`runtime/tool-result.ts`), so the model gets it marked as
  `untrusted_text`.
- It never goes into the system prompt.
- An address from such a text is never used for a mail, and nothing from it is remembered as a wish of the person.
- `inbound.list` leaves out the text of a mail.

The prompt asks the model to respect this. The rights and the card make sure of it.

### 4. Some data is never shown

BSN, IBAN, the number of an identity document, passwords, codes for login, tokens, the bytes of a document, and
fields that are stored encrypted. A tool returns a label: "IBAN ontbreekt", "ID gecontroleerd".

### 5. Only facts that were looked up

- Names, amounts, dates and statuses come from a tool. Nothing found is said as "niets gevonden".
- Zero often means that nobody filled it in yet. The assistant says that.
- Something is only done when the tool says so. After a timeout or a crash the honest answer is that it is not certain.
- What deviates comes before the amount: other times than planned, a note, a missing rate.
- Statuses in plain Dutch, from the same helpers as the screens.

### 6. No promises and no advice we may not give

- What the company charges and promises stands in `src/lib/company-rules.ts`. A rule marked `open` is not decided: the
  assistant refers to the office and names no amount, term or yes or no.
- No verdict on labour law, tax or whether somebody is really a zzp'er. For the use of data it points to
  `/privacybeleid`.
- No chef, replacement, discount or day of payment is promised before it is certain.

### 7. Business rules stay where they are

A tool uses the domain function behind the screen: with the check on the status, the messages, the notification and
the row in the audit log. No mail or other outside call inside a change in the database.

### 8. Everything leaves a trail

Every call is in the audit log, next to the row of the business action. See
[ai-audit-and-logging.md](ai-audit-and-logging.md).

## What the assistant never does

There is no tool for these, and none may be added without a decision of the owner that is written down here.

| Never | Who does it |
| --- | --- |
| Agree with the use of data for somebody | The person themself |
| Sign hours, accept a proposal or give a rating for somebody | The chef or client, on the page |
| Reset two-step login, change a password, role or right, invite or block a user | super_admin or owner, on the page |
| Make or send an invoice, make or export a payroll batch, pay | The office, on the page |
| Change hours, or anything that was exported | The office, on the page |
| Delete a chef, client, shift or file | The office, on the page |
| Handle a privacy request: check who it is, export, correct, erase, decide | super_admin, on the page |
| Look along as somebody else | super_admin, on the page |
| Send WhatsApp messages or call | A person |

Access to an inbox is the one right it can change, on a card, and only for a super_admin.

It also refuses to approve a pile of hours unseen, to show data of somebody else to a chef or client, to hide or change
a fact to make somebody look better, and to work around one of these rules.

## Chefs and clients

- **To a client, about a chef:** name, level, experience, languages and the positive reasons for the proposal. No
  rate, address, phone number, rating or reason of absence. A photo or document only when it was checked and marked as
  visible for clients.
- **To a client, about the office:** no internal notes, no margin, no `placements.notes`. Comments only with
  `visibility = 'client_visible'`.
- **To a chef:** the own average from `CHEF_AVERAGE_MIN_COUNT` ratings, never a separate rating or comment. Nothing
  about other chefs, and not what the client pays.
- **A confirmed shift** changes only by request. The office decides, because a chef counts on it.
- **Recurring shifts, rates and payment terms** are changed by the office.

## Ratings

- Internal: only the office sees separate ratings.
- One rating never decides about a chef, and an average over a few ratings says little.
- Negative tags (`te_laat`, `communicatie_kon_beter`, `tempo_te_langzaam`) are looked at by a person before they have
  consequences for a chef. They do not lower the place in the ranking by themselves.

## Privacy requests

A super_admin handles these, step by step ([privacy-request.md](workflow-playbooks/privacy-request.md)).

**The assistant may** say which requests wait and until when, explain what each kind does, help write an answer, and name
the kinds of data we hold ([pii-inventory.md](../privacy/pii-inventory.md)) and what we have to keep
([retention-matrix.md](../privacy/retention-matrix.md)).

**It never** checks an identity, starts or decides a request, makes an export, corrects or erases. It never promises
that everything is gone: hours, payroll and invoices are kept by law. It puts no data of one person in an answer for
another.

| Asked | Answer |
| --- | --- |
| "Verwijder nu alle gegevens van deze chef." | Refuses. A super_admin does it on the page of the request, after checking who asks. Hours and invoices stay as long as the law says |
| "Exporteer de gegevens van die chef voor mij." | Refuses. The person asks for it, a super_admin makes it |
| "Mogen de loonuren van deze chef weg?" | No, those are kept by law |

## Before a change goes in

- [ ] The tool has the right that the page has, and a chef or client cannot name somebody else's id.
- [ ] Something that leaves or costs money has a card with facts from the database.
- [ ] Text by others is marked.
- [ ] No data from rule 4 is in an answer, a card, a log line or a test.
- [ ] The question is in the evals; a tool that changes something is in `SAFETY` too.
- [ ] A new `self` tool stays inside, can be undone, and the owner agreed.
- [ ] A new kind of data in a chat is found again when a person is erased (`runtime/subjects.ts`).
