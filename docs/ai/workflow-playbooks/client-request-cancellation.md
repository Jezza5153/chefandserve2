# A client withdraws a request that still waits

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.11. Code: `cancelClientSubmission()` in
`src/lib/domain/shift-change-requests.tsx`. Is there a shift already, then it goes by
[client-shift-change-request.md](client-shift-change-request.md).

**For the client.** The assistant cannot withdraw anything. It names the page "Mijn aanvragen", "Aanvraag intrekken":

- This works as long as the office did not make a shift of the request. A reason is not needed.
- It counts at once. Nobody has to approve it, and no chef was asked yet.

**For the office.** The office gets a mail with the role, the date and the reason, and a bell that opens the request. There
is no tool to withdraw a request for a client.

**Never:** say that a request was withdrawn when the client only said so in the chat.
