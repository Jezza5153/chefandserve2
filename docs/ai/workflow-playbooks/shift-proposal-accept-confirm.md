# Placement: propose, accept, confirm

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.6. Tools: [shift-tools.md](../tool-contracts/shift-tools.md).

| Step | Who | What the assistant does |
| --- | --- | --- |
| A shift is open | office | `shifts.suggest_chefs`, or `chefs.match_requirement` when the shift is not in the system yet |
| Propose | office | `placements.propose`: a card with the chef, the shift and who gets a message |
| Accept or decline | the chef, in the portal | Says whether the answer is there. Everybody at the office who may plan gets a bell of a yes and a no |
| The chef answers by phone | office | "Accepteer" on the page of the shift. With `planning` in `AI_ACTS`: `placements.answer` |
| Confirm | office | `placements.confirm`: a card with a second step, only after the chef accepted. With `planning` in `AI_ACTS`: `placements.confirm_accepted`, also for several at once |
| Worked | system or office | `placements.complete` when the system did not do it yet |

**What it says**

- With a suggestion: why this chef fits, what could not be checked, and how it went before at this client.
- When nobody fits everything: who misses on one demand, and which one.
- A placement is only certain after confirmation. Until then: "voorgesteld" or "heeft geaccepteerd".
- A proposal has a deadline (`OFFER_EXPIRY_HOURS`). After that the chef cannot accept any more and the office can send a
  new one. A proposal from a published week has no deadline: the chef can accept until the shift starts.

**Never**

- Tell a client that a chef is coming while the placement is not confirmed.
- Go past a check: another shift at that time, a full shift, a day the chef cannot work, a chef who may not work, or
  a chef the client blocked. It names the reason. A person can go on, with a written reason, on the page of the shift.
  With `WORKING_TIME_HARDGATE_ENABLED` nobody can pass the legal hours of a chef in payroll.
- Pass a verdict about a chef or client on to a chef or client.
