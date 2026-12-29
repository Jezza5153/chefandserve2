# Tools: chefs

Files in `src/lib/ai/tools/`: `chef-*.ts`, `acting/chef-*.ts`, `acting/portal-invite.ts`, `add-people.ts`, `availability.ts`, `directory.ts`, `dossier.ts`,
`intel.ts`, `onboarding.ts`, `contacts.ts` and `profile-changes.ts`.

## Looking up

All of these need `chefs.read`, unless the row says otherwise.

| Tool | For |
| --- | --- |
| `chefs.find` | By name or by hard demands. Says which demand it could not filter on |
| `chefs.dossier` | Needs `chefs.write`, as the page of the chef. Everything the office wrote down about one chef. "Wie is X" starts here. Says how many notes there are, how many of them it shows and how old the newest is. A long text ends with "(ingekort)"; the rest stands on the page of the chef |
| `chefs.intel_snapshot` | The owner's own verdict and measured patterns of one chef |
| `chefs.work_summary` | Hours, shifts and reliability of one chef |
| `chefs.trends` | How one chef develops over the last weeks |
| `chefs.history_at_client` | One chef at one client: how often, how it went |
| `match.intel` | Whether one chef and one client fit, from both sides |
| `chefs.availability` | Days a chef is away or free, and who said so: the chef, the office, or time off that was approved. Nothing filled in is "not known" |
| `chefs.reachability` | Which ways lead to a chef, yes or no. No number, no address |
| `contacts.timeline` | When and how somebody spoke to a chef or client |
| `knowledge.search` | All notes at once, as far as the person may read them |
| `chefs.profile_completeness` | What is missing to propose a chef well |
| `onboarding.missing` | Which required data is missing to work and get paid. Names of fields only |
| `documents.list_for_chef`, `documents.expiring` | Documents and when they expire. Never the file, and of an identity paper not the name of the file either. `documents.expiring` also names chefs of whom only the date is known |
| `documents.to_review` | Papers that wait for a check by the office, first those of chefs who work within two weeks |
| `chefs.pending_cv_suggestions` | Proposals from a CV that nobody decided about yet |
| `chefs.list_profile_changes` | Changes that chefs asked for, and days off with the shifts they already have on those days |
| `chefs.at_risk` | Good chefs who fell silent |
| `chefs.momenten` | Birthdays, anniversaries, milestones |
| `chefs.uitbetalingen` | Invoices of zzp chefs, holiday pay and expenses that wait. Needs `payroll.read` |

Ratings: [rating-tools.md](rating-tools.md).

## Doing

| Tool | What it does | Kind | Right |
| --- | --- | --- | --- |
| `chefs.create` | Adds a chef who called or walked in, with status onboarding | `outbound` | `chefs.write` |
| `chefs.update_contact` | Corrects phone number, name or city | `self` | `chefs.write` |
| `chefs.set_availability` | Marks a chef as away or free for a period, from today on | `self` | `chefs.write` |
| `chefs.enrich_from_cv` | Reads the CV and makes proposals. The office decides on the page of the chef, or the chef in the portal | `self` | `chefs.write` |
| `contacts.log` | Writes down a conversation that took place | `outbound` | `chefs.write` |
| `chefs.request_profile_data` | Asks a chef for chosen data from a fixed list. By mail with a link to the chef's own page, or as a note that somebody will send a WhatsApp | `outbound` | `chefs.write` |
| `onboarding.request_missing` | Mails chefs which required data they still have to fill in | `outbound` | `chefs.write` |
| `chefs.approve_profile_change`, `chefs.reject_profile_change` | Decides about a change a chef asked for. The chef gets a mail | `outbound` | `chefs.write` |
| `chefs.send_availability_reminder` | Reminds one chef, or all active chefs, to fill in availability | `outbound` | `reminders.write` |

**With `chefs` in `AI_ACTS`** there is more:

| Tool | What it does | Kind | Right |
| --- | --- | --- | --- |
| `chefs.update` | Any field of the form "Bewerken" except the notes, the labels, the judgement of the office and WhatsApp. Takes the place of `chefs.update_contact` | `self`; mail address and status `outbound`; rate `financial` | `chefs.write` |
| `chefs.decide_request` | Approves or refuses changes a chef asked for, days off, and proposals from a CV. More at once, of one kind. Takes the place of `chefs.approve_profile_change` and `chefs.reject_profile_change` | `outbound` | `chefs.write` |

With `clients` in `AI_ACTS` there is also `portal.invite`, for a chef too: [client-tools.md](client-tools.md).

- `chefs.update` saves with the same function as the page (`changeChef`), so a mistake is refused in the same words, and
  one mistake saves nothing. "Ongedaan maken" puts each field back by itself; a field that somebody changed after it stays.
- The card says what does not change with it: a rate on shifts that already stand, the address somebody logs in with, and
  the shifts of a chef who is paused.
- Refusing needs a reason, because the chef reads it. A proposal from a CV is refused in silence.
- Days off: the card names the shifts the chef already has then. Those stay.

**Worth knowing**

- When no chef is named, `onboarding.request_missing` goes to every active chef who still misses something, and
  `chefs.send_availability_reminder` to every active chef with a login and a mail address. The card shows all
  receivers and asks a second time when there are more than five. `onboarding.request_missing` then skips whoever was
  asked for data in the past week, and names them. With one chef the card says when that chef was last asked.
- `chefs.request_profile_data` and `onboarding.request_missing` mail a link to a page behind the login. A chef who cannot
  log in yet gets no mail, and the answer says so. A copy of an ID that waits for a check by the office is not asked for
  again. An ID that has expired counts as missing and is asked for, unless the new one is with the office.
- With WhatsApp nothing leaves the system. The card says so.
- `chefs.create` sends nothing and makes no login: inviting is the next step, on the page of the chef. When somebody
  looks like the same person, nobody is added and the answer says who it is. Adding both is done on
  `/admin/business/chefs/new`, with the two next to each other.
- `chefs.set_availability` sends nothing either; the chef sees in the calendar that the office set those days. It keeps no
  reason, so an illness is not written down. A shift the chef already has stays and is named. When days that were
  approved time off are made free again, the answer says so.

**Never:** BSN, IBAN or the number of an identity document, also not in part. The chef fills in BSN and IBAN on
`/chef/onboarding`, or the office on the page of the chef under "Papieren en betaalgegevens" (with `payroll.write`). As long as `chefs` is not in `AI_ACTS`, a level or rate
changes on the page of the chef, or by approving a request of the chef. A document is approved or refused on "Documenten te controleren", because somebody
has to look at it. The assistant cannot archive or remove a chef.

## The chef portal

A chef gets these and nothing else. They only read, and only the data of that chef.

| Tool | For |
| --- | --- |
| `mijn.diensten` | Proposals that wait for an answer, and coming shifts with until what time. After a yes also whom to ask for on site and the number |
| `mijn.uren` | Hours to fill in, hours sent back, and money on its way, surcharges included. Also when money comes, in the words of the start page, never a day |
| `mijn.beschikbaarheid` | What the chef filled in |
| `mijn.profiel` | What the chef still has to send, can add, and what is with the office. Labels only, the same list as "Maak je profiel compleet" |
| `mijn.documenten` | Own documents and when they expire |
| `mijn.beoordeling` | Own average, from `CHEF_AVERAGE_MIN_COUNT` ratings |

Accepting, declining, submitting hours or changing something is done on the page. The assistant names it.
