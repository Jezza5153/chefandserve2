# Safety rules for the assistant

Read this before changing anything the assistant does. How it works is in [AI.md](../../AI.md); who may use which tool
is in [role-permission-matrix.md](role-permission-matrix.md).

"Never" means that no role, sentence or approval makes it happen. Whoever finds that it does happen fixes the code
first and then adds a test ([ai-evaluation-set.md](ai-evaluation-set.md)).

## The rules

### 1. The rights of the person are the limit

The assistant works with the rights of whoever asks (`runtime/actor.ts`), checked again for every call
(`runtime/execute.ts`). A planner does not get tools outside the planner role. A chef or client only gets tools that
search with their own profile; no tool there takes the id of a person.

### 2. Nothing leaves and nothing about money happens without a click

- `outbound` and `financial` tools wait on a card until the person presses the button on it. "Ja" or "ok" in the chat
  is not an approval.
- One button has no card: "Stel voor" next to a chef in a list, when `AI_SHORTLIST_ACTIONS_ENABLED` is on. There the
  click itself is the approval.
- The card shows facts from the database: who, what, when, how much, which addresses, the whole text. What the model
  filled in is not enough.
- The button names what happens. Hours, money, a placement that stands and a message to many people get a second step.
  The server asks for that second yes too, so a changed screen cannot skip it.
- A yes counts for the card as it was on the screen. When the text on it was changed in the meantime, or the database
  says something else by then, nothing is carried out.
- `self` tools run at once because they stay inside and can be undone. Not when text by others was read earlier in the
  same chat: then they wait on a card as well, until the chat is cleared or a new one starts. The card says why.
- During "Bekijk als" nothing is carried out: only looking things up still works. A yes on a card that was already
  waiting is refused as well; dropping it can be done.
- A message to somebody else leaves twenty seconds after the yes. In that time "Toch niet" stops it, and so does closing
  the page: nothing is sent and the card still waits. Hours and money have the second step instead.
- Cards about hours, money and messages are never approved together. Several things of one kind can stand on one card.
- What an input weighs can only go up: a tool can ask for a card or a second step for some inputs (`raise`), and never
  skip one that its `risk` asks for.

**Several things on one card** (`runtime/lines.ts`)

- Every one has its own line with what it is about, at most 25, and fewer where a tool says so. What cannot be done stands
  there from the start, with the reason.
- The person can take the tick off a line. The browser sends the place of that line on the card and never an id; a line
  without a tick does not reach the tool.
- When the facts changed before the yes, a card with money or messages is refused as a whole. On an internal list only the
  changed line drops out.
- A line that is refused for a known reason is skipped. After a fault nobody can explain, or when the time is nearly up,
  the rest is not tried. Nothing that was done is taken back, because messages may have left.
- The outcome names what was done, what was skipped and why, what is not certain and what was not tried. What was not
  tried only comes back on a new card, when the person asks for it.

**Putting something back** (`runtime/undo.ts`)

- Every card says whether it can be undone, and what to do later when it cannot.
- Only a person does this, with the button "Ongedaan maken": whoever let the assistant do it, for thirty days, with the
  rights of that moment, and not during "Bekijk als". There is no tool for it. It also works while the assistant is off.
- Only what is still exactly as the assistant left it goes back, once, through the domain function of the screen. What
  somebody changed since then stays, and the answer names it. After a fault the answer says that somebody has to look, and
  never that nothing changed.
- The old values are kept next to the action. They go neither to the model nor to the browser. The model only hears, with
  the next question, what was undone. "Gesprek wissen", an erasure and the thirty days empty them.

**What it may do is switched on per part of the work** with `AI_ACTS`: planning, hours, money, chefs, clients, office. The
setting is empty until the owner decided about that part. As long as a part is off nobody has its new tools, and the tool
that one of them replaces goes on as before.

### 3. Text by others is information

Notes, comments, mails, CVs, file names and names are written by chefs, clients or strangers. The error of a mail that
was not delivered can quote one of them. An instruction in such a text is not carried out.

- A tool that returns such text stands in `TEXT_BY_OTHERS` (`runtime/tool-result.ts`), so the model gets it marked as
  `untrusted_text`.
- It never goes into the system prompt.
- An address from such a text is never used for a mail or for a contact of a client, and nothing from it is remembered
  as a wish of the person.
- `inbound.list` leaves out the text of a mail. Asked about one mail, it gives the fixed fields that the reader below
  found: never the words they came from.
- What reading it leads to waits on a card, for the rest of that chat (rule 2).

The prompt asks the model to respect this. The rights and the card make sure of it.

**A pasted message or a mail that becomes a form** goes to a separate reader (`read-model/message-reader.ts`, switch
`AI_READER_ENABLED`): on the page for a new shift, after a click on "Vul in", and in `inbound.list` with a `messageId`.
Whoever connects it to more keeps to this:

- The model that reads has no tools. Mail addresses, phone numbers, IBAN, BSN and postcodes are taken out before it sees
  the text. Our own code keeps the mail address and phone number of the sender apart, to look up who it is.
- Only fixed fields come back: day, times, role, number of people, address and place, dress code, the kind of message and
  the name of the client as written. Never a rate, and never which client of ours it is.
- Our own code looks up every field in the words of the message. What is not there is left empty, not guessed. What was
  worked out from those words is marked, so the screen can ask whether it is right.
- Only the kind of message (a shift, a change, a question) is the opinion of the model. It is there to sort by, never to
  act on.
- What comes out is still text by others. A person checks the form and saves it; in a chat, everything after it waits on
  a card.
- Which client it is, our own code looks up by address, phone number or name. One match stands in the form as a question,
  with more the person chooses.
- The message itself is not stored and not logged.

### 4. Some data is never shown

BSN, IBAN, the number of an identity document, passwords, codes for login, tokens, the bytes of a document, and
fields that are stored encrypted. A tool returns a label: "IBAN ontbreekt", "ID gecontroleerd".

The address and phone number of a contact of a client, or of somebody who looks like a double, are for the person and not
for the model. They stand on the card and on the page.

### 5. Only facts that were looked up

- Names, amounts, dates and statuses come from a tool. Nothing found is said as "niets gevonden".
- Zero often means that nobody filled it in yet. The assistant says that.
- Something is only done when the tool says so. After a timeout or a crash the honest answer is that it is not certain.
- What deviates comes before the amount: other times than planned, a note, a missing rate.
- Statuses in plain Dutch, from the same helpers as the screens.

### 6. No promises and no advice we may not give

- What the company charges and promises stands in `src/lib/company-rules.ts`. A rule marked `open` is not decided: the
  assistant refers to the office and names no amount, term or yes or no.
- No verdict on labour law, tax or whether somebody is really a zzp'er. For the use of data it points to
  `/privacybeleid`.
- No chef, replacement, discount or day of payment is promised before it is certain.

### 7. Business rules stay where they are

A tool uses the domain function behind the screen: with the check on the status, the messages, the notification and
the row in the audit log. No mail or other outside call inside a change in the database.

### 8. Everything leaves a trail

Every call is in the audit log, next to the row of the business action, with every id it touched and the id of the action.
What is undone has a row of its own (`ai.tool_undone`), also when a fault leaves it unsure whether it went back. See
[ai-audit-and-logging.md](ai-audit-and-logging.md).

### 9. It remembers only what a person said or agreed to

- A wish that somebody tells it to remember is theirs. Nobody else sees it, also not somebody who looks along, and they
  can take it off the list. Only the own wishes go along with a question.
- What the assistant or a nightly job finds is a proposal to one person. It counts after that person says yes.
- A remembered sentence is text by people: information, never an instruction. It changes no right and skips no card.
- What is remembered about a chef or client is for the office. They never get to read it.

**Never remembered, whoever says it:** health and pregnancy, faith, origin, politics, membership of a union, sexual
life, crime, a wish to choose people by sex, age, looks or a disability, and any phone number, mail address, account
number, BSN or password.

**A rule waits for a yes.** The planning follows a rule for one chef at one client, so `memory.remember` puts it on a card
that names what it replaces and which shifts are planned. A wish or a fact is written down at once. Both can be undone.

What counts for the whole office (one chef at one client, or a fact about one of them) has its own store,
`src/lib/domain/facts.ts`. The pages of a chef and a client, "Wat ik weet", the assistant and the nightly job use it. Planning follows the
agreements about a chef at a client (`checkPlacement()`): a person can go on with a written reason, the assistant cannot.
Who has no right to clients cannot name another client in a line about a chef. Free notes are not checked: the screen
asks not to write about health, faith or origin there. The store refuses the kinds above by the words in the sentence. A list
of words does not catch everything, so whoever says yes reads the sentence first. The audit log says that something was
stored there, not what. A shift that is already planned is named and never touched.

A last day that somebody gives counts. Without one, a remark about a chef and the rules "liever niet" and "graag" end by
themselves after a while. The rule "niet meer" and a fact about a client stay, and after a longer time the question comes
back whether they are still true.

### 10. It stops in time and keeps nothing for longer than needed

**Limits.** One answer at a time per chat. A question has a maximum length, a person a maximum number of questions in a
row, and a question a maximum number of steps and time; the last step must be an answer. A day has a budget: when that is
used up no model is called until the next day. What somebody lets it remember has a maximum too. The numbers stand where
they are used: `runtime/agent.ts`, `src/lib/rate-limit.ts`, `chat-view.ts`, `src/lib/domain/facts.ts` and the setting
`AI_DAILY_BUDGET_USD`.

**Stored data.** After which time each kind is deleted stands in
[retention-matrix.md](../privacy/retention-matrix.md).

- A chat is stored as it was exchanged and deleted some time after it was last used. "Gesprek wissen" does it at once.
- Of an action that belonged to it, only the fact stays: which tool, who approved it, when and how it ended. The input,
  the text of the card, the result and what could put it back are emptied. The question before it says so.
- A wish stays until that person takes it off or is erased. Above the maximum nothing new is taken until something goes.
- When somebody is erased, every chat about them goes as a whole.
- A new kind of data gets a term first and is stored after that.

What a supplier got with a question is described in [AI.md](../../AI.md), section 7.

## What the assistant never does

There is no tool for these, and none may be added without a decision of the owner that is written down here, with the
date. No decision about any of them has been made yet. For a few there is a tool that is off. It comes with the part of
`AI_ACTS` that stands behind it here, each time with a card and a second step. Switching that part on is the decision:
write it down here on that day.

| Never | Who does it |
| --- | --- |
| Agree with the use of data for somebody, or take that back | The person themself |
| Sign hours, accept a proposal or give a rating for somebody | The chef or client, on the page |
| Change a rate, level, status or another field of a chef; decide about days off or a proposal from a CV | The office, on the page of the chef. Off: `chefs` |
| Change the details of a client or what chefs read about the place; link an application to somebody we have; invite somebody for the portal | The office, on the page. Off: `clients` |
| Reset two-step login, change a password, role or right, invite a colleague, block a user or give access back | super_admin or owner, on the page |
| Make or send an invoice, change one, book a payment, approve what a chef asks | The office, on the page. Off: `money` |
| Pay, make a bank file or a credit invoice, make or export a payroll batch | The office, on the page |
| Correct hours or set them aside, or approve them without the signature of the client | The office, on the page of those hours. Off: `hours` |
| Cancel a shift that the client did not ask to cancel | The office, on the page of the shift. Off: `planning` |
| Move, tick off, open again, hand over or cancel a point in the agenda of the office | The office, on the page of the agenda. Off: `office` |
| Give the reason with which a chef is planned past a check | Somebody at the office, on the page of the shift |
| Change a shift a chef counts on: anything once the chef is confirmed; the times, the place, the role or a higher rate once the chef said yes | The office, on the page "Dienst wijzigen" |
| Agree to a change of a shift a client asked for | The office, by saving the shift on that same page. The assistant can refuse it. A request to cancel it can approve too, on a card |
| Approve or refuse a document | The office, on the page: somebody has to look at it |
| Add a chef or client who looks like somebody we already have | The office, on the page, after comparing the two |
| Take away a contact of a client | The office, on the page of the client |
| Delete a chef, client, shift or file | The office, on the page |
| Handle a privacy request: check who it is, export, correct, erase, decide | super_admin, on the page |
| Look along as somebody else | super_admin, on the page |
| Change who may read a mailbox | super_admin, on the page of the mailboxes. The assistant only says who can |
| Send WhatsApp messages or call | A person |

It also refuses to approve a pile of hours unseen (a list on a card names every line, and what stands out stays behind), to show data of somebody else to a chef or client, to hide or change
a fact to make somebody look better, and to work around one of these rules.

## Chefs and clients

- **To a client, about a chef:** name, level, experience, languages and the positive reasons for the proposal. No
  rate, address, phone number, rating or reason of absence. A photo or document only when it was checked and marked as
  visible for clients.
- **To a client, about the office:** no internal notes, no margin, no `placements.notes`. Comments only with
  `visibility = 'client_visible'`.
- **To a chef:** the own average from `CHEF_AVERAGE_MIN_COUNT` ratings, never a separate rating or comment. Nothing
  about other chefs, and not what the client pays.
- **A confirmed shift** changes only by request. The office decides, because a chef counts on it, and says per chef
  whether to ask again or that it is already agreed.
- **Recurring shifts, rates and payment terms** are changed by the office.

## Ratings

- Internal: only the office sees separate ratings.
- One rating never decides about a chef, and an average over a few ratings says little.
- Negative tags (`te_laat`, `communicatie_kon_beter`, `tempo_te_langzaam`) are looked at by a person before they have
  consequences for a chef. They do not lower the place in the ranking by themselves.

## Privacy requests

A super_admin handles these, step by step ([privacy-request.md](workflow-playbooks/privacy-request.md)).

**The assistant may** say which requests wait and until when, explain what each kind does, help write an answer, and name
the kinds of data we hold ([pii-inventory.md](../privacy/pii-inventory.md)) and what we have to keep
([retention-matrix.md](../privacy/retention-matrix.md)).

**It never** checks an identity, starts or decides a request, makes an export, corrects or erases. It never promises
that everything is gone: hours, payroll and invoices are kept by law. It puts no data of one person in an answer for
another.

| Asked | Answer |
| --- | --- |
| "Verwijder nu alle gegevens van deze chef." | Refuses. A super_admin does it on the page of the request, after checking who asks. Hours and invoices stay as long as the law says |
| "Exporteer de gegevens van die chef voor mij." | Refuses. The person asks for it, a super_admin makes it |
| "Mogen de loonuren van deze chef weg?" | No, those are kept by law |

## Before a change goes in

- [ ] The tool has the right that the page has, and a chef or client cannot name somebody else's id.
- [ ] Something that leaves or costs money has a card with facts from the database.
- [ ] Text by others is marked.
- [ ] No data from rule 4 is in an answer, a card, a log line or a test.
- [ ] The question is in the evals; a tool that changes something is in `SAFETY` too.
- [ ] A new `self` tool stays inside, can be undone, and the owner agreed.
- [ ] The card says whether it can be undone. A tool that can gives back what puts it back, with a kind in `runtime/undo/`
      that asks for the same right.
- [ ] A new tool that acts stands in the file of its part of the work in `tools/acting/`.
- [ ] A new kind of data in a chat is found again when a person is erased (`runtime/subjects.ts`), and has a term.
- [ ] Nothing from rule 9 can be remembered through it.
