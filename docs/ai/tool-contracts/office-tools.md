# Tools: the start of the day, figures, money and applications

All of these read, unless the row says otherwise.

## Today

| Tool | For | Right |
| --- | --- | --- |
| `briefing.daily` | The story of yesterday and today | `cockpit.read` |
| `planner.cockpit` | The work that waits now | `planning.read` |
| `escalations.list` | Emergencies: a late cancellation, a shift without a chef, a signal from a chef during the shift | `cockpit.read` |
| `risks.scan` | What can go wrong in the coming days | `cockpit.read` |
| `watchdog.findings` | Shifts that stay open, chefs without contact, low ratings | `cockpit.read` |

## Figures

| Tool | For | Right |
| --- | --- | --- |
| `business.overview` | Revenue and margin over the last 7 and 30 days and since 1 January, up to yesterday; how full the shifts were | `cockpit.read` |
| `reports.platform_kpi` | The same figures over months or weeks | `cockpit.read` |
| `insights.leaderboards` | Top lists of chefs and clients | `cockpit.read` |
| `reports.planned_vs_actual` | Shifts that went differently from what was planned | `cockpit.read` |
| `reports.business_kpi`, `reports.chefs`, `reports.clients` | A PDF | `cockpit.read` |
| `feedback.review` | Thumbs under the answers of the assistant | `cockpit.read` |

Revenue comes from approved hours. "Tariefmarge" is what the client pays minus what the chef is paid, without
employer's costs. `shifts.margin` does count those, so the two can differ.

The current month or week is not complete. The assistant does not compare it with a full one, and does not
add figures from the old system (`ops.history`) to ours.

## Money

| Tool | For | Right |
| --- | --- | --- |
| `invoicing.unbilled` | Approved hours that are not on an invoice yet | `invoices.read` |
| `invoicing.open` | Invoices that are not paid, and how long they are late | `invoices.read` |
| `payroll.read` | Payroll batches | `payroll.read` |
| `chefs.uitbetalingen` | What chefs still wait for | `payroll.read` |

There is no tool that makes or sends an invoice, makes or exports a payroll batch, or pays anybody. A person
does that on the pages for it.

## Applications

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `intake.list` | Chefs and clients who applied and wait for a decision | `read` | `inbox.read` |
| `intake.convert` | Makes a chef or client out of an application. Nobody gets a message; inviting is a separate step | `outbound` | `inbox.triage` |
