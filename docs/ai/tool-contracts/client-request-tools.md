# Tools: a client asks to change or cancel a shift

File: `src/lib/ai/tools/client-requests.ts`. The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.11, and
[client-shift-change-request.md](../workflow-playbooks/client-shift-change-request.md).

A shift with a confirmed chef never changes at once: the chef counts on it. The client makes a request and
the office decides.

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `clients.shift_requests` | Requests that wait: which client, which shift, change or cancel, why, since when | `read` | `shifts.read` |
| `clients.decide_shift_request` | Approves or rejects one request. The client gets a message | `financial` | `shifts.write` |

**What approving does**

- **A cancellation** cancels the shift, also for the chefs who are on it. The card names them. After the
  start of the shift it is no longer possible.
- **A change** changes nothing on the shift yet. The office agrees it with the chef and arranges it by hand.
  `shifts.update` does not work once a chef is confirmed: then the shift is cancelled and a new one made.

A note with the decision is read by the client. With an approved cancellation the chefs who had said yes read it
too, so it holds nothing that is meant for the office only.

**On the card:** client, shift, the reason of the client word for word, the chefs who are on it, and who gets
a message.

The assistant cannot make a request for a client, and it does not tell a client that a cancellation is done
while it is still a request.
