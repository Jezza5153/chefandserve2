# Tools: clients

Files in `src/lib/ai/tools/`: `clients.ts`, `client-*.ts`, `acting/client-update.ts`, `acting/portal-invite.ts`, `add-people.ts`, `directory.ts`, `dossier.ts` and `money.ts`.

## Looking up

All of these read and need `clients.read`, unless the row says otherwise. The planner role does not have
that right.

| Tool | For |
| --- | --- |
| `clients.find` | By company name, contact or city |
| `clients.dossier` | Everything the office wrote down: agreements, briefings, favourite and blocked chefs with the reason. Says how many notes there are, how many of them it shows and how old the newest is. A long text ends with "(ingekort)"; the rest stands on the page of the client |
| `clients.contacts` | Who the contacts are, what each is for (planning, work floor, hours, invoices, emergency) and which mail each gets. For one client also where every kind of mail goes now |
| `clients.intel_snapshot` | The owner's own verdict and measured patterns |
| `clients.history` | Shifts, hours, revenue and margin of one client |
| `clients.health` | A short verdict on one client, with the reasons |
| `clients.reachability` | Which ways lead to a client, yes or no; which mails do not go there and why; what came back in the last 90 days |
| `clients.shift_templates` | Recurring shifts, see [client-template-tools.md](client-template-tools.md) |
| `client_onboarding.missing` | Which company data is missing. Names of fields only |
| `clients.signoff_backlog` | Who still has to sign hours, and since when |
| `clients.loss_making` | Clients that cost more than they pay |
| `clients.overpromise` | Clients where the work often differs from what was agreed |
| `clients.stil` | Clients who stopped booking |

Invoices: [money-tools.md](money-tools.md). An invoice the client does not agree with stands apart there as "in overleg" and does not
count as late. A credit invoice is marked as one, and an invoice that has its number but was not sent yet is called that.

`clients.contacts` and `clients.reachability` give no mail address or phone number. Those stand on the page of the
client.

## Doing

| Tool | What it does | Kind | Right |
| --- | --- | --- | --- |
| `clients.create` | Adds a client who called, with status prospect | `outbound` | `clients.write` |
| `clients.save_contact` | Adds or changes a contact, one per role. That person gets the mail of the role from then on | `outbound` | `clients.write` |

**With `clients` in `AI_ACTS`** there is more:

| Tool | What it does | Kind | Right |
| --- | --- | --- | --- |
| `clients.update` | The company details except the notes, type and tags, the judgement of the office, and what chefs read about the place | `self`; mail address, status and what chefs read `outbound`; what stands on an invoice `financial` | `clients.write` |
| `portal.invite` | A login for one chef or client, with the welcome mail | `outbound` | `chefs.write` or `clients.write`, by who is invited |

`intake.convert` can then also link an application to a chef or client we have: [office-tools.md](office-tools.md).

- `clients.update` saves with the same function as the page (`changeClient`). "Ongedaan maken" puts each field back by
  itself; a field that somebody changed after it stays.
- What chefs read stands on the card in full. That the client changed their own text for arriving keeps standing on the
  page: only somebody who saves the briefing there has seen it.
- An invoice that was sent does not change with the details of the client. The card says so, and where invoices go when a
  contact is set for them.
- `portal.invite` refuses a blocked account, an address that is somebody else's login and somebody who can log in already.
  When the mail does not go out, the login works all the same and the answer says that nobody was told.

**Worth knowing**

- `clients.create` sends nothing and makes no login: inviting is the next step, on the page of the client. When a client
  looks like one we have, nothing is added and the answer says which one. Adding it all the same is done on
  `/admin/business/clients/new`, with the two next to each other.
- The card of `clients.save_contact` shows the old and the new address, where that mail goes now, and other clients with
  the same address. The address comes from the person who asks, never from a mail that came in.

**Never:** taking a contact away, a new password, giving back a blocked account, and favourites and blocks: that is done on
the page of the client. As long as `clients` is not in `AI_ACTS`, company data as well.

Deciding about a request: [client-request-tools.md](client-request-tools.md). Writing to a client:
[message-tools.md](message-tools.md).

## The client portal

A client gets these and nothing else. They only read, and only the data of that company.

| Tool | For |
| --- | --- |
| `onze.diensten` | Coming shifts, with the chefs who said yes, whether each shift is full, and the id for the detail |
| `onze.dienst_detail` | One shift with its status, how many places are filled and the chefs who said yes. Also the agreed rate, the version of the terms and what cancelling costs now, when the client may see those on the page |
| `onze.uren` | Hours that wait for a signature, and what was spent in the last 30 days, surcharges included |
| `onze.vaste_diensten` | Recurring shifts |
| `onze.aanvragen` | Requests that wait for planning, and chefs who wait for feedback |

A chef who is only proposed is not in these answers. The client sees that chef on the page of the shift.

**Never shown to a client:** what a chef earns, our margin, notes of the office, `placements.notes`, ratings
by other clients, the contact details or the address of a chef, or anything about another client.

Asking for a chef, signing hours, a rating or a change is done on the page. The assistant names it.
