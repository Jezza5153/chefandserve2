# Tools: the start of the day, figures, money and applications

All of these read, unless the row says otherwise.

## Today

| Tool | For | Right |
| --- | --- | --- |
| `briefing.daily` | What is ready, the own promises and tasks, the titles of new notifications, yesterday and today. The same story as the morning bell and mail, for whoever asks | `cockpit.read` |
| `planner.cockpit` | The work that waits now | `planning.read` |
| `escalations.list` | Emergencies: a late cancellation, a shift without a chef, a signal from a chef during the shift. Closing one: `escalations.close` ([shift-tools.md](shift-tools.md)) | `cockpit.read` |
| `risks.scan` | What can go wrong in the coming days | `cockpit.read` |
| `watchdog.findings` | Shifts that stay open, chefs without contact, low ratings | `cockpit.read` |

The start of the day is made for one person: only what that person may see, and never a text a client or chef
typed. Who gets it in the morning is chosen on `/admin/business/instellingen`; nobody chosen is the active owner with the
oldest account.

## Figures

| Tool | For | Right |
| --- | --- | --- |
| `business.overview` | Revenue and margin over the last 7 and 30 days and since 1 January, up to yesterday; how full the shifts were | `cockpit.read` |
| `reports.platform_kpi` | The same figures over months or weeks | `cockpit.read` |
| `insights.leaderboards` | Top lists of chefs and clients | `cockpit.read` |
| `reports.planned_vs_actual` | Shifts that went differently from what was planned | `cockpit.read` |
| `reports.business_kpi`, `reports.chefs`, `reports.clients` | A PDF | `cockpit.read` |
| `feedback.review` | Thumbs under the answers of the assistant. People read them; nothing follows by itself | `cockpit.read` |

Revenue is approved hours times the rate, without VAT, surcharges, costs passed on and corrections, so it is not what
was invoiced. "Tariefmarge" is that minus the rate of the chef, without employer's costs. `shifts.margin` does count
those, so the two can differ.

The current month or week is not complete. The assistant does not compare it with a full one, and does not
add figures from the old system (`ops.history`) to ours.

## Money

| Tool | For | Right |
| --- | --- | --- |
| `invoicing.unbilled`, `invoicing.open` | What still has to go on an invoice, and what is still open: [money-tools.md](money-tools.md) | `invoices.read` |
| `payroll.read` | Payroll batches. The totals hold surcharges, corrections and expenses | `payroll.read` |
| `chefs.uitbetalingen` | What chefs still wait for | `payroll.read` |

There is no tool that makes or exports a payroll batch, or pays anybody. A person does that on the pages for it.
Making and sending invoices has tools that are off: [money-tools.md](money-tools.md).

## Applications

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `intake.list` | Chefs and clients who applied and wait for a decision. Says when a request comes from a client we already have (`vanBestaandeKlant`), which one, and the times they asked for | `read` | `inbox.read` |
| `intake.convert` | Makes a chef or client out of an application. Nobody gets a message; inviting is a separate step | `outbound` | `inbox.triage` |

`intake.convert` makes nothing when somebody looks like a chef or client we already have, when a client we have asks for
something, or when the application was already handled. It says which of these it is, and a person goes on in the inbox.
With `clients` in `AI_ACTS` and after somebody says it is the same one, `linkTo` links the application to that chef or
client. It has to look like that one, as on the page; the card shows what differs, and the profile stays as it is. A
request of a client we have becomes a shift with `requestId` on `shifts.add` ([shift-tools.md](shift-tools.md)).
Somebody who called or walked in is added with `chefs.create` ([chef-tools.md](chef-tools.md)) or `clients.create`
([client-tools.md](client-tools.md)).
