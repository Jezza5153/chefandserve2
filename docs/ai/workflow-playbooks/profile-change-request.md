# A chef asks for a change of the profile

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.28. Which field is direct and which goes by request:
[source-of-truth-map.md](../source-of-truth-map.md).

**For the chef.** The assistant names what is missing (`mijn.profiel`) and the page: "Profiel". Name, mail address,
level and hourly rate are a request that the office decides about. The rest the chef changes directly.

**For the office**

- `chefs.list_profile_changes`: which requests wait, with the old and the new value.
- `chefs.approve_profile_change`: a card. The new value is in the profile at once and the chef gets a mail. A new mail
  address is also the new login address.
- `chefs.reject_profile_change`: a card. A note goes along in the mail, so it is written for the chef.
- A higher rate or level has consequences for proposals and margin. The assistant names the consequence it can look
  up (`rates.card`) and gives no advice about what somebody is worth.

**Something else**

- The office corrects a phone number, name or city itself: `chefs.update_contact`. With `chefs` in `AI_ACTS` it is
  `chefs.update`, for every field, and `chefs.decide_request` decides about requests, days off and proposals from a CV.
- Proposals from a CV: `chefs.enrich_from_cv` and `chefs.pending_cv_suggestions`. The office decides on the page of the
  chef, or the chef on `/chef/profile/compleet`. A level that the chef accepts there becomes a request.

**Never:** BSN, IBAN or the number of an identity document in the chat. The chef fills those in on `/chef/onboarding`,
or the office on the page of the chef under "Papieren en betaalgegevens" (BSN and IBAN with `payroll.write`).
