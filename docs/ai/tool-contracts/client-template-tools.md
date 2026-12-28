# Tools: recurring shifts

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.13, and
[recurring-shift-template-change.md](../workflow-playbooks/recurring-shift-template-change.md).

| Tool | For | Who | Right |
| --- | --- | --- | --- |
| `clients.shift_templates` | The recurring shifts of one client: role, number, day and times | office | `clients.read` |
| `onze.vaste_diensten` | The same, for the client's own company | client | none |

Both only read, and show only patterns that are switched on. The office makes or pauses a pattern and skips a date on
`/admin/business/templates`. A client asks for a change on `/client/templates`; the office decides and does it by hand.

- A pattern itself cannot be changed. For another day, time, number or role the office pauses it and makes a new one.
- A worker makes separate shifts out of the pattern. Pausing does not touch shifts that are already
  there, so say that when somebody asks.
- For a shift on a date use `shifts.find` (office) or `onze.diensten` (client).
