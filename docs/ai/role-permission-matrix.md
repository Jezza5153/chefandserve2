# Who may use which tools

The assistant can do what the person who asks may do on the screens. The rights are in
`src/lib/rbac/catalog.ts`, the right behind each tool on the pages of
[tool-contracts/](tool-contracts/README.md).

`AI_AUDIENCE` decides first whether a group has the assistant at all. This page is about what it can do then.

## The office

| Subject | super_admin | owner | planner |
| --- | --- | --- | --- |
| Shifts, planning board, proposing, confirming and cancelling a chef | yes | yes | yes |
| Chefs: find, add, file, profile, documents, availability, requests | yes | yes | yes |
| Searching all notes (`knowledge.search`) | yes | yes | yes, only what is about chefs |
| Applications and agenda | yes | yes | yes |
| Mail, reactions on a placement, reminders | yes | yes | yes |
| Clients: find, add, file, contacts, figures, incoming mail | yes | yes | no |
| Standard rates (`rates.card`) | yes | yes | no |
| Hours: look up, approve, send back | yes | yes | no |
| Figures, reports, risks, start of the day (`cockpit.read`) | yes | yes | no |
| Invoices, payroll, what chefs still get | yes | yes | no |
| Whether a mail arrived, links to other systems, errors, the log | yes | no | no |
| Privacy requests | yes | no | no |
| Who may see which inbox (changing it is done on `/admin/system/inboxen`) | looks only | looks only | no |
| Own tasks and facts to remember | yes | yes | yes |

- A tool that is not allowed is not offered to the model for a planner, and refused in the check for everybody.
- A right that was taken from one user counts for the assistant too. An extra right for one planner does not: a planner
  gets the tools of the planner role.
- `knowledge.search` only finds what the person may read, by meaning and by literal words alike. A note about a client, a
  conversation and a shift need `clients.read`; a placement and what was said about it need `chefs.read` too. So a
  planner finds notes about chefs there. `contacts.timeline` asks `chefs.read`, and for a client `clients.read`
  as well. The notes about a chef in `knowledge.search` and `chefs.find` ask `chefs.write`, the right of the page they
  stand on; so does `chefs.dossier`. Contact moments with a chef ask `chefs.read`.
- The work list of a planner is `planner.cockpit`. Emergencies (`escalations.list`) need `cockpit.read`; a planner sees
  those on the screen.
- A planner does get the rate and the margin of one shift, because `shifts.margin` needs `shifts.read`. Standard rates,
  revenue, the value of a client, invoices and approving hours belong to the owner, and the prompt says so.

## Chef and client

They have no rights in the catalog. Their tools (`mijn.*` and `onze.*`) search with the profile that belongs to the
login, only read, and take no id of a person. A `shiftId` for `onze.dienst_detail` is only answered when the shift
belongs to that client.

## Looking along as somebody else

A super_admin who looks along in a portal sees no assistant there. In the office the assistant keeps working for the
super_admin: with their own rights and their own chat, not those of the other person. It only looks things up then.
Nothing is carried out, not from a card and not with "Stel voor", and a proposal to remember can be neither accepted nor
turned down. See
[act-as-user-to-fix-setting.md](workflow-playbooks/act-as-user-to-fix-setting.md).

## A new tool

- Give it the right that the page has. Is there no right that fits, then add one to the catalog and decide per role.
- Think of the planner: a tool with `chefs.read` or `shifts.read` is theirs too. Leave out what is only for the owner.
- `permission: null` is only for data of the person who asks.
