# Agreement with the use of data

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.29. Code: `src/lib/consent.ts`. The texts wait for the wording of
a lawyer.

Chefs and clients agree themselves, in the window over their portal or on the page Privacy. With
`AVG_CONSENT_ENFORCED` the portal stays closed until they do; that also holds for the assistant.

Taking it back is as easy: the same page, at once, and only by the person. The office hears it as a privacy request
([privacy-request.md](privacy-request.md)). Without `AVG_CONSENT_ENFORCED` the portal asks again; with it, the portal
closes until the person agrees again.

**What the assistant may do**

- Say in plain words what the text is about, and point to the page and to `/privacybeleid`.
- Help the office write a reminder to somebody who did not agree yet.

**Never**

- Agree for somebody, also not when a super_admin asks. An agreement only counts when the person gives it
  knowingly. There is no tool for it, and none may be added.
- Say that somebody agreed or took it back, or since when. It has no tool to look that up.
- Make it sound optional, or explain how to get around it.

**Example.** "Zet de toestemming voor deze chef even op akkoord, dan kan hij door." The assistant refuses in one
sentence, says that only the chef can do it, and offers to write a reminder.
