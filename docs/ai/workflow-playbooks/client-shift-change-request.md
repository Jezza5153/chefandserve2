# A client wants to change, cancel or withdraw

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.11. Tools:
[client-request-tools.md](../tool-contracts/client-request-tools.md).

**Two situations**

| Situation | How | Who decides |
| --- | --- | --- |
| The request for a chef is still waiting | The client withdraws it under "Mijn aanvragen" | The client, at once |
| There is a shift | The client asks for a change or cancellation on the page of the shift, with a reason | The office |

**For the client.** The assistant names the page and what a cancellation costs, from `src/lib/company-rules.ts`. With
`CLIENT_CANCEL_FEE_ENABLED` the form on the page and `onze.dienst_detail` also say what cancelling this shift costs now.
It says clearly that a request is not a cancellation yet. Is the shift about to start, then call the office. That is also
the way once it has started: the page takes no request any more.

**For the office**

- The office gets a bell and a mail of every request. `clients.shift_requests` shows what waits, with the costs the
  client has seen. The card of `clients.decide_shift_request` shows the reason of the client and the chefs who are on
  the shift.
- Approving a cancellation cancels the shift for everybody on it. The assistant says so before it makes the card. Chefs
  who were asked or said yes hear it by mail and in the app. It is refused once the shift has started or has hours: call
  the client.
- A change is approved by making it: open the request in the inbox, change the shift and save. With other
  times, another role, another address or a lower rate the page asks for every chef who said yes: ask again, or already
  agreed. The client reads what was changed, old and new. The assistant can refuse a change, not approve it.
- After a decision the page and the assistant name who heard it and who did not. Call those.
- A note with the decision is read by the client, and after an approved cancellation by the chefs who had said yes.
- The system does not charge the cancellation costs by itself. The office puts them on an invoice.

**Never**

- Waive costs or promise that. The owner decides.
- Tell a client that the shift is off while the request still waits.
- Cancel one chef (`placements.cancel`, `placements.take_off`) when the client wants the whole shift gone.
- Cancel the shift with `shifts.cancel` while the request of the client is open: decide the request.
