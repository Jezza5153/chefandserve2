# Recurring shifts

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.13. Tools:
[client-template-tools.md](../tool-contracts/client-template-tools.md).

A recurring shift is a pattern, such as every Monday from 18:00 to 23:00. A worker makes the separate shifts, a
number of days ahead.

**For the client.** `onze.vaste_diensten` shows the pattern in words. A change is asked on `/client/templates`, and the
office decides.

**For the office.** `clients.shift_templates` shows the patterns of a client that are switched on. Making or pausing one
and skipping a date is done on `/admin/business/templates`. A pattern itself cannot be changed: for another day, time,
number or role, pause it and make a new one.

**What the assistant says with it**

- A new or paused pattern counts for shifts that still have to be made. The ones that are there stay as they are and are
  changed or cancelled one by one.
- "Sla eerste kerstdag over" is a skipped date, not a cancelled shift. Is that shift already there, then it needs a
  cancellation as well.

**Never:** say that a pattern changed. The assistant can only look at it.
