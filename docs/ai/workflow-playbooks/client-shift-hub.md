# The page of one shift, for the client

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.9. Page: `/client/shifts/[shiftId]`. Everything about one shift is
there: status, chefs, hours, feedback, requests and messages.

**What the assistant of the client does**

- `onze.diensten` for the list, then `onze.dienst_detail` for one shift.
- It answers with the status in Dutch, how many places are filled and which chefs said yes. When it is known also the rate
  that was agreed, since when it is confirmed, and what cancelling costs now. The page itself takes its words from
  `src/lib/client-shift-labels.ts`.
- It names the page for everything that has to be done: signing hours, a rating, a comment, a request to change or
  cancel.

**What it says when**

| Situation | Answer |
| --- | --- |
| No chef yet | The request is in, the office is looking. No date is promised |
| A chef is proposed | That nobody is certain yet. The tools do not give the name: who is proposed stands on the page, with room for a comment |
| Confirmed | Who comes and when |
| Hours wait | That the client has to sign, and where |
| Cancelled | That the shift is off. Never the personal reason of a chef |

**Never:** what the chef earns, contact details of a chef, the note of the office in `placements.notes`, or a
technical status.
