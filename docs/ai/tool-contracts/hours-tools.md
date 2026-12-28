# Tools: hours

File: `src/lib/ai/tools/hours.ts`. The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.26, and
[hours-trust-chain.md](../workflow-playbooks/hours-trust-chain.md).

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `hours.list_awaiting_approval` | Hours that the client signed and that wait for the office | `read` | `hours.read` |
| `hours.detail` | One line in full: planned and worked, break, money, what stands out, and whether it can be approved. After a correction it shows the hours as they are now | `read` | `hours.read` |
| `hours.approve` | Approves one line: "Goedgekeurd voor uitbetaling" | `financial` | `hours.approve` |
| `hours.reject` | Sends one signed line back to the chef, with a reason | `financial` | `hours.approve` |
| `hours.send_reminder` | Reminds whoever has to act: the chef who still has to submit, or the client who still has to sign. The answer gives the number of receivers; the addresses stand on the card only | `outbound` | `reminders.write` |

**With `hours` in `AI_ACTS`** there is more. All of it needs `hours.approve`, and asks twice:

| Tool | What it does | In place of |
| --- | --- | --- |
| `hours.finalize` | Approves one line, or a list with a tick per line and the total of what the chefs get. In a list a line with something that stands out stays behind, with what it is. One line can go without the signature of the client, with the reason that a person gave | `hours.approve` |
| `hours.correct` | Other times or another break, before or after the approval, through the functions of the page. The card shows old and new, in money too. No rates | |
| `hours.void` | Sets one line aside with a reason. Refused, with what to do first, while the hours are billed or paid | |

Hours that still wait for a signature, per client: `clients.signoff_backlog` ([client-tools.md](client-tools.md)).

**What stands out:** a start or end more than half an hour off the plan, a break longer than an hour, a note of the chef
or the client, or a rate that is missing. A line without a rate cannot be approved.

**On the card**

- Approving: chef, client, day, worked time, break, what the chef costs and what the client pays, and a
  line that starts with "Let op" for everything that stands out.
- Correcting: when the client signed already, that the client signs again. Did the client agree with the new times, then a
  person does it on the page and writes down who and when: the assistant never says that for a client.
- Sending back: the reason word for word, because chef and client both get it by mail.
- Reminding: who gets it at which address, and when this chef or client was last reminded. When
  the line waits for the office or is finished, there is no card, and neither when a reminder about the same line
  went out today. The tool looks that up once more just before it sends.

**Never**

- Sign for a client.
- As long as `hours` is not in `AI_ACTS`: approve several lines at once or without a signature, correct hours or set them
  aside. A person does that on `/admin/business/hours/[id]`. Hours that are not approved yet are changed there. Approved hours stay as they were
  written down: a correction is stored next to them, and the difference goes along with the next payroll batch and the
  next invoice. Setting aside is possible until they were exported, and not while they are on an invoice, on an approved
  invoice of the chef or in a payroll batch.
- Show the technical status. The words come from `humanStatus()`.
