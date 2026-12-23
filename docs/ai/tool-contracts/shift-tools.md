# Tools: shifts, placements and planning

Files in `src/lib/ai/tools/`: `shift-*.ts`, `placements.ts`, `roster.ts`, `staffing.ts`, `demand.ts` and
`rates.ts`. The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.6 and §1.24, and the playbooks
[shift-proposal-accept-confirm.md](../workflow-playbooks/shift-proposal-accept-confirm.md) and
[roster-triage.md](../workflow-playbooks/roster-triage.md).

## Looking up

| Tool | For | Right |
| --- | --- | --- |
| `shifts.find` | Shifts by client, role, place, status or date | `shifts.read` |
| `shifts.open_soon` | Open places in the next 48 hours | `shifts.read` |
| `shifts.detail` | One shift with its team and the hours. Gives the ids for a next step | `shifts.read` |
| `shifts.suggest_chefs` | Who fits a shift that is already in the system | `shifts.read` |
| `chefs.match_requirement` | Who fits work that is not in the system yet. Also names chefs who missed on one demand | `shifts.read` |
| `shifts.interested_chefs` | Chefs who offered themselves for an open shift | `shifts.read` |
| `shifts.margin` | What one shift earns. An indication | `shifts.read` |
| `rates.card` | Standard rates per role. A norm, without surcharges | `shifts.read` |
| `demand.forecast` | Where chefs are short in the coming weeks, per role | `shifts.read` |
| `ops.history` | Figures from the old system. A copy with an end date, never to be added to our own figures | `shifts.read` |
| `roster.overview` | How full a day, week or month is | `roster.read` |

## Doing

| Tool | What it does | Kind | Right |
| --- | --- | --- | --- |
| `shifts.create` | New open shift. Nobody gets a message | `outbound` | `shifts.write` |
| `shifts.update` | Changes a shift, only while no chef is confirmed | `outbound` | `shifts.write` |
| `placements.propose` | Proposes a chef: the chef gets the invitation, the client a mail with who is proposed | `outbound` | `shifts.write` |
| `placements.confirm` | Confirms a chef who accepted: chef and client get a mail | `financial` | `shifts.write` |
| `placements.cancel` | Takes one chef off a shift. Cannot be undone; the place opens again. The client hears nothing | `financial` | `shifts.write` |
| `placements.complete` | Marks a confirmed shift in the past as worked, with a draft for the hours | `financial` | `shifts.write` |
| `roster.autofill` | Drafts with the chefs that fit best. Nobody gets a message | `outbound` | `shifts.write` |
| `roster.copy_last_week` | Drafts with the chefs of last week. Nobody gets a message | `outbound` | `shifts.write` |
| `roster.publish` | Publishes the drafts of a period: one mail per chef with the invitations, one per client with the proposals | `outbound` | `shifts.write` |

Writing about a placement: `placements.reply` ([message-tools.md](message-tools.md)). Under a list of chefs
the chat can show a button "Stel voor". That click proposes the chef without a model
(`/api/ai/shortlist/propose`, switch `AI_SHORTLIST_ACTIONS_ENABLED`).

**Worth knowing**

- `shifts.update` shows the old and the new value on the card. A shift with a confirmed chef cannot be changed:
  agree it with the chef, cancel the shift and make a new one.
- After `placements.cancel` the office tells the client, and the chef too. Only with `REPLACEMENT_HANDOVER_ENABLED`
  the chef gets a message in the app; the card says whether that happens.
- How chefs are ranked, and what the ranking does not look at: [AI.md](../../../AI.md), section 12.
- With chefs who fit, the phone number comes along, so the office can call at once. Never pass it on to a client.
- A chef who filled in nothing is "not known", not "free".

**Never**

- Cancel a whole shift. A person does that on the page of the shift, or by approving the request of the
  client.
- Go past a check that stops a placement, such as a chef who already works at that time or a shift that is
  full. A person can, with a written reason, on the page of the shift.
