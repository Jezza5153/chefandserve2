# Tools: a client asks to change or cancel a shift

File: `src/lib/ai/tools/client-requests.ts`. The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.11, and
[client-shift-change-request.md](../workflow-playbooks/client-shift-change-request.md).

A shift with a confirmed chef never changes at once: the chef counts on it. The client makes a request and
the office decides.

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `clients.shift_requests` | Requests that wait: which client, which shift, change or cancel, why, since when. With a cancellation also the costs the client saw | `read` | `shifts.read` |
| `clients.decide_shift_request` | Approves a cancellation, or refuses a request of either kind. The client gets a message | `financial` | `shifts.write` |

**What it does**

- **Approving a cancellation** cancels the shift, also for the chefs who are on it. The card names them. After the
  start of the shift it is no longer possible.
- **Approving a change** is not done here. Somebody at the office opens the request from the inbox and changes the shift
  itself on "Dienst wijzigen" (`/admin/business/shifts/<id>/bewerken`). Saving it approves the request, and the client
  reads what changed.
- **`shifts.update` is no answer to a request.** It can change the shift while no chef counts on it, but the request
  stays open and the client gets no answer.

The answer says who got a message.

A note with the decision is read by the client. With an approved cancellation the chefs who had said yes read it
too, so it holds nothing that is meant for the office only.

**On the card:** client, shift, the reason of the client word for word, the chefs who are on it, and who gets
a message.

The assistant cannot make a request for a client, and it does not tell a client that a cancellation is done
while it is still a request.
