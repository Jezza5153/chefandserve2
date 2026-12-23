# Tools: clients

Files in `src/lib/ai/tools/`: `clients.ts`, `client-*.ts`, `directory.ts`, `dossier.ts` and `money.ts`.

## The office

All of these read and need `clients.read`, unless the row says otherwise. The planner role does not have
that right.

| Tool | For |
| --- | --- |
| `clients.find` | By company name, contact or city |
| `clients.semantic_search` | By the meaning of a description. Needs the search index |
| `clients.dossier` | Everything the office wrote down: agreements, briefings, favourite and blocked chefs with the reason |
| `clients.intel_snapshot` | The owner's own verdict and measured patterns |
| `clients.history` | Shifts, hours, revenue and margin of one client |
| `clients.health` | A short verdict on one client, with the reasons |
| `clients.reachability` | Which ways lead to a client, yes or no. No addresses |
| `clients.shift_templates` | Recurring shifts, see [client-template-tools.md](client-template-tools.md) |
| `client_onboarding.missing` | Which company data is missing. Names of fields only |
| `clients.signoff_backlog` | Who still has to sign hours, and since when |
| `clients.loss_making` | Clients that cost more than they pay |
| `clients.overpromise` | Clients where the work often differs from what was agreed |
| `clients.stil` | Clients who stopped booking |
| `invoicing.unbilled`, `invoicing.open` | Hours without an invoice, invoices without payment. Need `invoices.read` |

The assistant changes nothing on a client. Company data, favourites, blocks and rates are changed on the
page of the client. Deciding about a request: [client-request-tools.md](client-request-tools.md). Writing to a
client: [message-tools.md](message-tools.md).

## The client portal

A client gets these and nothing else. They only read, and only the data of that company.

| Tool | For |
| --- | --- |
| `onze.diensten` | Coming shifts, with the chefs who said yes and the id for the detail |
| `onze.dienst_detail` | One shift with its status, how many places are filled and the chefs who said yes |
| `onze.uren` | Hours that wait for a signature, and what was spent in the last 30 days |
| `onze.vaste_diensten` | Recurring shifts |
| `onze.aanvragen` | Requests that wait for planning, and chefs who wait for feedback |

A chef who is only proposed is not in these answers. The client sees that chef on the page of the shift.

**Never shown to a client:** what a chef earns, our margin, notes of the office, `placements.notes`, ratings
by other clients, the contact details or the address of a chef, or anything about another client.

Asking for a chef, signing hours, a rating or a change is done on the page. The assistant names it.
