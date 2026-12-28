# Tools: shifts, placements and planning

Files in `src/lib/ai/tools/`: `shift-*.ts`, `placements.ts`, `roster.ts`, `staffing.ts`, `demand.ts` and
`rates.ts`. The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.6 and §1.24, and the playbooks
[shift-proposal-accept-confirm.md](../workflow-playbooks/shift-proposal-accept-confirm.md) and
[roster-triage.md](../workflow-playbooks/roster-triage.md).

## Looking up

| Tool | For | Right |
| --- | --- | --- |
| `shifts.find` | Shifts by client, role, place, status or date | `shifts.read` |
| `shifts.detail` | One shift with its team, the hours, and what every chef reported on the way. "Nog niets gehoord" is not "not there". Gives the ids for a next step | `shifts.read` |
| `shifts.suggest_chefs` | Who fits a shift that is already in the system. With `chefId`: whether that one chef can, and everything that is in the way | `shifts.read` |
| `chefs.match_requirement` | Who fits work that is not in the system yet. Also names chefs who missed on one demand | `shifts.read` |
| `shifts.interested_chefs` | Chefs who offered themselves for an open shift | `shifts.read` |
| `shifts.margin` | What one shift earns. An indication | `shifts.read` |
| `rates.card` | Standard rates per role. A norm, without surcharges. Not for the planner role | `settings.write` |
| `demand.forecast` | Where chefs are short in the coming weeks, per role | `shifts.read` |
| `ops.history` | Figures from the old system. A copy with an end date, never to be added to our own figures | `shifts.read` |
| `roster.overview` | How full a day, week or month is | `roster.read` |

## Doing

| Tool | What it does | Kind | Right |
| --- | --- | --- | --- |
| `shifts.create` | New open shift. Nobody gets a message | `outbound` | `shifts.write` |
| `shifts.update` | Changes a shift, only while no chef counts on it. A chef who did not answer yet gets a new proposal | `outbound` | `shifts.write` |
| `placements.propose` | Proposes a chef: the chef gets the invitation, the client a mail with who is proposed | `outbound` | `shifts.write` |
| `placements.confirm` | Confirms a chef who accepted: chef and client get a mail | `financial` | `shifts.write` |
| `placements.cancel` | Takes one chef off a shift. Cannot be undone; the place opens again. The card says who hears it | `financial` | `shifts.write` |
| `placements.complete` | Marks a confirmed shift in the past as worked, with a draft for the hours | `financial` | `shifts.write` |
| `roster.autofill` | Drafts with the chefs that fit best. Nobody gets a message | `outbound` | `shifts.write` |
| `roster.copy_last_week` | Drafts with the chefs of last week. Nobody gets a message | `outbound` | `shifts.write` |
| `roster.publish` | Publishes the drafts of a period: one mail per chef with the invitations, one per client with the proposals. A draft that is no longer possible is skipped and named | `outbound` | `shifts.write` |

**With `planning` in `AI_ACTS`** these come in place of the older tool next to them, or on top of it:

| Tool | What it does | In place of | Kind |
| --- | --- | --- | --- |
| `shifts.add` | New shift, on one day or the same on more days, with a rate of its own when somebody names one. Undo takes a shift back in silence, as long as nobody was asked for it and nobody changed it. With `requestId` it settles a request from the portal: one shift, the client reads that it was picked up, and no undo | `shifts.create` | `outbound`, with a rate `financial` |
| `shifts.cancel` | Cancels a whole shift with everybody on it. The card names them, who hears it and who has to be called, and the costs by the terms when those are shown. Not when hours were written | | `financial` |
| `placements.confirm_accepted` | Confirms chefs who said yes, one or a list with a tick per chef | `placements.confirm` | `financial` |
| `placements.answer` | Writes down the yes or no that a chef gave by phone | | `outbound` |
| `placements.take_off` | Takes a chef off with the reason (ill, not shown up, other), as "Chef valt uit" does, and on the same card proposes others | `placements.cancel` | `financial` |
| `roster.concept` | Fill a period, copy last week, put or remove one draft, or clear a period. Runs at once and can be undone. Clearing waits on a card | `roster.autofill`, `roster.copy_last_week` | `self`, clearing `outbound` |
| `escalations.close` | Closes an emergency as solved or as a false alarm. Runs at once; undo opens it again. The shift does not change and nobody hears it | | `self` |

All of them need `shifts.write`. A list on a card is done one by one: what does not work is named, the rest goes on.

Writing about a placement: `placements.reply` ([message-tools.md](message-tools.md)). Under a list of chefs
the chat can show a button "Stel voor". That click proposes the chef without a model
(`/api/ai/shortlist/propose`, switch `AI_SHORTLIST_ACTIONS_ENABLED`).

**Worth knowing**

- `shifts.update` shows the old and the new value on the card. It refuses when a chef is confirmed, or said yes and
  would get other times, another address, another role or a higher rate. Then somebody at the office does it on
  "Dienst wijzigen" (`/admin/business/shifts/<id>/bewerken`) and chooses per chef: ask again, or already agreed. When the
  change was asked by the client, the request stays open after `shifts.update`
  ([client-request-tools.md](client-request-tools.md)).
- Who hears that a shift changed or that a chef is taken off depends on the switches `SHIFT_NEWS_CHEF_ENABLED`,
  `SHIFT_NEWS_CLIENT_ENABLED` and `REPLACEMENT_HANDOVER_ENABLED`. The card says who will hear it and the answer who did.
  Somebody who is not named there has to be called. After the end of the shift nobody hears it any more.
- What does not stop a chef is still said: `placements.propose` and `placements.confirm` answer with "Let op", for
  example about a lower level or too little rest. `roster.publish` names those chefs too.
- `roster.autofill` and `roster.copy_last_week` say how many chefs were passed over and why. They choose by themselves,
  so they pass over more than a person would have to. `roster.concept` also names every place that stayed empty, with who
  came closest and what is in the way.
- A draft over an older refusal of the same chef does not wipe it: when the draft goes, the refusal is back
  (`src/lib/domain/concept-rows.ts`).
- How chefs are ranked, and what the ranking does not look at: [AI.md](../../../AI.md), section 12.
- With chefs who fit, the phone number comes along, so the office can call at once. Never pass it on to a client.
- A chef who filled in nothing is "not known", not "free".

**Never**

- Cancel a whole shift while `planning` is not in `AI_ACTS`. A person does that on the page of the shift, or by
  approving the request of the client. A request of the client is always answered with that request, also when
  `shifts.cancel` is there: otherwise it stays open and the client hears nothing.
- Go past a check that stops a placement, such as a chef who already works at that time or a shift that is
  full. The answer says what is in the way and whether a reason helps. When it does, a person can write one on the page
  of the shift; the assistant never gives it.
