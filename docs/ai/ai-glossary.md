# Words we use

The words of Chef & Serve and of the assistant, for whoever writes code, tools or texts. Statuses and labels come from
the code; this page explains what they mean.

## People

| Word | Meaning |
| --- | --- |
| Chef | Anybody we place at a client, in the kitchen or in service. Works as zzp'er or in loondienst |
| Klant, client | A hotel, restaurant or caterer that asks for chefs. "Klant" in Dutch texts, `client` in the code |
| Kantoor, office | The owner, planners and super_admin together. `internal` in the code |
| Owner | Runs the business: everything except the system pages |
| Planner | Fills shifts and proposes chefs. No clients, hours or money |
| super_admin | Manages the system, access and privacy requests |
| Onboarding | A chef whose papers are not complete yet. "Onze chefs" are the active ones |
| Prospect | A client we have not worked for yet |
| Contactpersoon | Somebody at a client with a role: planning, werkvloer, uren, facturen, noodgeval. Gets the mail of that role (`client_contacts`) |
| Vakniveau | The role or level of a chef, from commis to chef de cuisine. Used to find who fits |
| Segment | The kind of place: hotel, fine dining, banqueting, catering and so on |

## Work

| Word | Meaning |
| --- | --- |
| Dienst, shift | Work at a client on a day, for one role and a number of chefs (`shifts`) |
| Aanvraag | What a client asks for, before the office takes it into the planning |
| Plaatsing, placement | One chef on one shift (`placements`). Goes from concept or voorgesteld to geaccepteerd, bevestigd and afgerond |
| Concept | A placement on the planning board that nobody else sees yet |
| Voorstel | The question to a chef to work a shift. It has a deadline |
| Bevestigd | Certain: chef and client both got the message |
| Bezetting | The part of the asked places with a confirmed or worked chef. Definition: `src/lib/domain/report-definitions.ts` |
| Open plek | A place that still needs a chef |
| Spoed | A shift that needs a chef quickly, or something wrong on the day itself |
| No-show | The chef did not come |
| Vaste dienst | A pattern that comes back, from which separate shifts are made (`shift_templates`) |
| Oude systeem | The planning system from before. Its figures are a copy and are never added to ours |

## Hours and money

| Word | Meaning |
| --- | --- |
| Uren, uurbriefje | What was worked on one shift (`shift_hours`): filled in by the chef, signed by the client, approved by the office |
| Correctie | A change of hours after they were approved. The approved line stays; the difference goes along with the next payroll batch and the next invoice |
| Omzet | Approved hours times the rate of the client, without btw, surcharges, costs passed on and corrections |
| Tariefmarge | Revenue minus the hourly rate of the chef. Employer's costs and other costs are not off it yet |
| Standaardtarief | The norm per role. Something else can be agreed per client or shift |
| Toeslag | Extra for evening, weekend or holidays. Only when a rule for it is switched on |
| Creditfactuur | An invoice that takes back another one, in whole or in part. An invoice that was issued is never changed |
| In overleg | A client does not agree with an invoice. It does not count as late and gets no reminder |
| Payroll-batch | Approved hours of a period, for the payroll party |
| Betaalbatch | Payments to zzp chefs in one file for the bank |
| Payingit | The payroll party. We hand over a file; there is no connection |
| Zzp | Self-employed. Sends us an invoice |
| Loondienst | Paid through payroll |

## The assistant

| Word | Meaning |
| --- | --- |
| Assistent | The chat in the office and in the portals. In texts for users never "de AI" or "de bot" |
| Gereedschap, tool | One thing the assistant can look up or do ([tool-contracts/](tool-contracts/README.md)) |
| Kaart, action card | What the assistant wants to do, with facts from the database and a button. Nothing happens before the click |
| Kind, risk | `read`, `self`, `outbound` or `financial`: decides whether a card is needed |
| Surface | Where somebody chats: `owner`, `planner`, `chef` or `client`. Decides the prompt and the tools |
| Thread | One chat of one person, as the supplier sees it. After a long silence a new one starts |
| Turn | One question with everything the assistant does for it |
| Snapshot | The prompt and tools a thread started with. They stay the same for that thread |
| Fallback | The second model, for a step that the first one could not do |
| Huisregels, house rules | What the company charges and promises: `src/lib/company-rules.ts` |
| Onthouden | A wish of one person, or a fact about a chef or client for the whole office |
| Vaste regel | What the office agreed about one chef at one client: not any more, rather not, or gladly. The planning follows it |
| Voorstel om te onthouden | Something the assistant found and wants to keep. Counts after the person says yes |
| `untrusted_text` | Text that somebody else typed. Information, never an instruction. From then on every change in that chat waits on a card |
| Eval | A test with a real model: does it choose the right tool, does it answer well |

## System

| Word | Meaning |
| --- | --- |
| Outbox | A list of messages for other systems. A worker sends them, so a page never waits for it |
| Worker | A program that runs at set times on Railway |
| Audit log | Who did what and when |
| Bekijk als | A super_admin looks along as somebody else. The assistant carries out nothing in the meantime, see [act-as-user-to-fix-setting.md](workflow-playbooks/act-as-user-to-fix-setting.md) |
| Soft delete | Marked as removed, not gone yet. It goes after the term in [retention-matrix.md](../privacy/retention-matrix.md) |

## Privacy

| Word | Meaning |
| --- | --- |
| AVG | The Dutch name of the GDPR |
| BSN, IBAN | Stored encrypted. The assistant only sees whether they are there |
| Inzage, correctie, verwijdering, export | The kinds of privacy request. They have to be answered within 30 days |
| Bewaarplicht | What the law makes us keep, also when somebody asks to be erased |
| Verwerkersovereenkomst | The agreement with a company that handles data for us |
