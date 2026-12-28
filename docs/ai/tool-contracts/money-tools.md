# Tools: invoices and what chefs ask

Files: `src/lib/ai/tools/money.ts` (looking up) and `src/lib/ai/tools/acting/money.ts`, `invoice-change.ts`, `payouts.ts`
(doing). The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.25 and §1.31.

| Tool | For | Right |
| --- | --- | --- |
| `invoicing.unbilled` | What still has to go on an invoice: approved hours with their surcharges, costs to pass on, and corrections of hours | `invoices.read` |
| `invoicing.open` | Invoices that were sent and not paid in full, and how late. With a number or id: that one invoice with its lines and payments, also when it is paid | `invoices.read` |
| `chefs.uitbetalingen` | Invoices of zzp chefs, holiday pay and expenses that wait | `payroll.read` |

**With `money` in `AI_ACTS`** there is more. All of it is `financial`, so it asks twice:

| Tool | What it does | Right |
| --- | --- | --- |
| `invoices.prepare` | Makes the concepts of a period, for some clients or for everybody with something to bill. One line per client with the total. Nothing goes out | `invoices.write` |
| `invoices.send` | Makes concepts final and mails them, with the client, the total and the address of each. Also mails one invoice again | `invoices.write` |
| `invoices.change` | One thing on one invoice: a line on or off a concept, a payment or taking one back, not agreed, a pause of the reminders, or throwing a concept away | `invoices.write` |
| `payouts.decide` | Approves or refuses an invoice of a zzp chef, a claim or holiday pay. It pays nothing | `payroll.write` |

**On the card**

- Making invoices: the totals come from the functions that make the invoice, so the concept has the same amount. A client whose
  work adds up to nothing, or below zero, stays behind with the reason. What is missing to send it later stands there too.
- Sending: an invoice without an address, or that cannot be sent for another reason, stays behind with the reason. When a mail does not
  get through, the invoice is final all the same. The assistant says so and does not try the rest.
- A payment: what was open and what is open after it. Without an amount it is everything that is open.
- An invoice of a chef: what they ask next to the approved work that nobody paid yet, the VAT that a person read on the
  invoice, another invoice about the same days, and hours that still wait for approval.
- When an amount changed since the card was made, nothing happens and there is a new card.

**Undo:** the concepts that were made (as long as nobody worked on them), a line, a payment, "not agreed" and a pause. An
invoice that was sent does not go back, and neither does a decision about a chef.

**Never**

- Pay a chef, make a bank file, or make or export a payroll batch. A person does that on the pages for it.
- Make a credit invoice, or write down money that went back to a client. That is done on the page of the invoice.
- Approve more for a chef than the work that was approved. That asks for a reason, on the page of that invoice.
- Repeat what a chef typed with a cost. The lookup leaves it out.
- As long as `money` is not in `AI_ACTS`: any of the four tools above.
