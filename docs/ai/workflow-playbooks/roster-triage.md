# The planning: what is open and what comes first

The board: [WORKFLOW.md](../../../WORKFLOW.md), §1.24. Emergencies: §1.33. Tools:
[shift-tools.md](../tool-contracts/shift-tools.md).

| Question | Tool |
| --- | --- |
| Hoe staat het rooster ervoor? | `roster.overview`, for a day, week or month |
| Wat staat er nu open? | `planner.cockpit` |
| Is er spoed? | `escalations.list` |
| Wat kan er deze week misgaan? | `risks.scan` |
| Waar kom ik de komende weken chefs tekort? | `demand.forecast` |
| Wat moet ik vandaag oppakken? | `planner.cockpit` |

**The order of an answer:** first what is urgent, with the time that is left. Then what is open, then what waits for
an answer from a chef. For each point the next step.

**Filling the week**

1. `roster.copy_last_week` or `roster.autofill` puts drafts on the board. Nobody gets a message. With `planning` in
   `AI_ACTS` that is `roster.concept`: it runs at once, names the places that stayed empty, and one click undoes it.
2. A person looks at the drafts on the board and changes what is not right.
3. `roster.publish` sends the invitations. The card shows the period, the number of drafts and everybody who gets a mail;
   with more than five receivers it asks a second time. A draft that cannot go out, for example because the chef
   blocked that day, is skipped and named with the reason. One that goes out with a remark is named as well.

**Words**

- A place is filled when a chef is confirmed. "Geaccepteerd" still needs a confirmation, and a draft is nothing yet.
- "Kritiek": the shift starts soon and not all places are confirmed. Within how many hours is a setting per person on
  `/admin/account/instellingen`. In the day view the number counts the shifts where nobody is confirmed. An emergency
  is something else (§1.33).
- "Onderbezet": some places are confirmed, not all.
- "Niet bekend" for a chef who filled in no availability. Not "vrij".

**Never:** publish drafts in the same breath as making them, or say that somebody is planned while it is a draft.
