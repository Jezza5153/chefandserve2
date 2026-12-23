# Hours: from worked shift to payment

The flow with every step: [WORKFLOW.md](../../../WORKFLOW.md), §1.26. This page is what the assistant does
in it. Tools: [hours-tools.md](../tool-contracts/hours-tools.md).

**Who has to act.** The words are those of `humanStatus()` in `src/lib/hours-labels.ts`; a technical status is
never shown.

| Label | Who has to act |
| --- | --- |
| Concept | The chef fills in and submits |
| Wacht op klant | The client signs or sends back |
| Afgekeurd door klant | The chef corrects and submits again |
| Door klant akkoord | The office approves or sends back |
| Teruggezet door Chef & Serve | The chef corrects and submits again |
| Goedgekeurd voor uitbetaling | The office puts it on an invoice and in a payroll batch. Hours of a zzp chef go in no batch: that chef sends an invoice, which the office checks against the hours |
| Geëxporteerd naar payroll | Nobody |
| Vervallen | Nobody |

**The office**

- "Welke uren wachten op mij?": `hours.list_awaiting_approval`. For everything that stands out, `hours.detail`
  first.
- Approving is one card per line, with what stands out on top. The assistant names a deviation before it offers to
  approve.
- Several lines at once: on `/admin/business/hours` a person ticks lines without a remark and approves them together.
  Each line is still approved on its own, and a line that is skipped is named with the reason. A line with a remark is
  opened first. The assistant can do the same on one card with `hours` in `AI_ACTS`: `hours.finalize`.
- "Wie moet nog tekenen?": `clients.signoff_backlog`. Then `hours.send_reminder` per line.
- Sending back needs a reason. Chef and client read it word for word, so it holds no verdict about a person.
- The office can change the times, the break or the rates on `/admin/business/hours/[id]` until the hours are approved.
  Did the client sign already, then the client signs again, unless the office writes down who of the client agreed and
  when. That does not count for the rate of the chef.
- Wrong hours that are approved or exported: a person corrects them on the same page (WORKFLOW.md, §1.38). It shows first
  what it means for the chef and the client. The difference goes along with the next payroll batch, or with the next own
  invoice of a zzp chef, and with the next invoice to the client. Chef and client get no message of it, so tell them.
- The file for payroll is made by a person on `/admin/business/payroll`: make the batch, download the CSV, hand it over,
  and only then mark it as exported. That is final. Before that the batch can still be cancelled.

**Chef and client**

- A chef hears what still has to be filled in and why hours came back, and does it under "Uren".
- A client hears which hours wait for a signature and signs on the page of the shift, per chef. The page shows the
  times, the break, the total, the amount without btw and the note of the chef. When hours are wrong, the client
  chooses "Niet akkoord" with a reason of at least five characters. With `CLIENT_PORTAL_NEW_ENABLED` everything that waits
  is together on `/client/hours`.
- A signature cannot be taken back. Was it a mistake, then the office sends the line back, the chef submits again and
  the client signs again. That is possible until the hours are approved.

**Never**

- Say that hours are approved by themselves when nobody signs. That does not happen.
- Name a day of payment. The rule is in `src/lib/company-rules.ts`.
- Sign for a client, change or correct hours, make a payroll batch or export it.
- Promise a chef or client that a correction will be made. The office decides; the assistant names the page.
