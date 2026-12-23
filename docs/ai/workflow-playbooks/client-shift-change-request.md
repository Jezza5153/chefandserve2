# A client wants to change, cancel or withdraw

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.11. Tools:
[client-request-tools.md](../tool-contracts/client-request-tools.md).

**Two situations**

| Situation | How | Who decides |
| --- | --- | --- |
| The request for a chef is still waiting | The client withdraws it under "Mijn aanvragen" | The client, at once |
| There is a shift | The client asks for a change or cancellation on the page of the shift, with a reason | The office |

**For the client.** The assistant names the page and what a cancellation costs, from `src/lib/company-rules.ts`. It
says clearly that a request is not a cancellation yet. Is the shift about to start, then call the office.

**For the office**

- `clients.shift_requests` shows what waits. The card of `clients.decide_shift_request` shows the reason of the
  client and the chefs who are on the shift.
- Approving a cancellation cancels the shift for everybody on it. The assistant says so before it makes the card.
- Approving a change does not change the shift. Somebody agrees it with the chef. Is a chef confirmed, then the shift is
  cancelled and a new one made.
- A note with the decision is read by the client, and after an approved cancellation by the chefs who had said yes.
- The system does not charge the cancellation costs by itself. The office puts them on an invoice.

**Never**

- Waive costs or promise that. The owner decides.
- Tell a client that the shift is off while the request still waits.
- Cancel one chef (`placements.cancel`) when the client wants the whole shift gone.
