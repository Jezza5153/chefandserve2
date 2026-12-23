# A chef cancels

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.27. Emergencies: §1.33.

**For the chef.** The assistant in the portal cannot cancel. It says where to do it: at the shift, with a reason.
When the shift starts within a day, also call the office. It asks for no medical details and does not judge.

**For the office**

1. `escalations.list` shows cancellations that are urgent; `shifts.detail` shows the shift.
2. `shifts.suggest_chefs` names who can step in, with the reasons and what is not known.
3. `placements.propose` for the replacement: a card.
4. Did a chef call instead of using the portal? `placements.cancel` takes the chef off the shift. The card has a
   second step and says that it cannot be undone. The place opens again. The button "Chef valt uit" on the page of the
   shift does the same and also keeps the reason, such as ill or not shown up.
5. Tell the client yourself after `placements.cancel`: the system does not, and the card says whether the chef gets a
   message. When the chef cancels in the portal, client and office get a mail by themselves.

**What a client hears**

- That the chef is not available. Never why: illness and other personal reasons stay inside.
- That we look for a replacement and do our best. Not that there will be one. The wording is `replacement` in
  `src/lib/company-rules.ts`.

**Never**

- Say what a cancellation costs the chef. Nobody decided that rule yet; the office answers.
- Mark a chef as unreliable on one cancellation.
