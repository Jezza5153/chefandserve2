# Who may use which tools

The assistant can do what the person who asks may do on the screens. The rights are in
`src/lib/rbac/catalog.ts`, the right behind each tool on the pages of
[tool-contracts/](tool-contracts/README.md).

`AI_AUDIENCE` decides first whether a group has the assistant at all. This page is about what it can do then.

## The office

| Subject | super_admin | owner | planner |
| --- | --- | --- | --- |
| Shifts, planning board, proposing, confirming and cancelling a chef | yes | yes | yes |
| Chefs: find, file, profile, documents, requests | yes | yes | yes |
| Searching all notes (`knowledge.search`) | yes | yes | yes, see below |
| Applications and agenda | yes | yes | yes |
| Mail, reactions on a placement, reminders | yes | yes | yes |
| Clients: find, file, figures, incoming mail | yes | yes | no |
| Hours: look up, approve, send back | yes | yes | no |
| Figures, reports, risks, start of the day (`cockpit.read`) | yes | yes | no |
| Invoices, payroll, what chefs still get | yes | yes | no |
| Whether a mail arrived, links to other systems, errors, the log | yes | no | no |
| Privacy requests | yes | no | no |
| Access to inboxes | yes | looks only | no |
| Own tasks and facts to remember | yes | yes | yes |

- A tool that is not allowed is not offered to the model for a planner, and refused in the check for everybody.
- A right that was taken from one user counts for the assistant too. An extra right for one planner does not: a planner
  gets the tools of the planner role.
- `knowledge.search` for a planner: the search for literal words leaves out notes about clients, because those need
  `clients.read`. The search index does not look at that right, so there a planner finds them. The same goes for
  `contacts.timeline`, which also shows conversations with clients.
- The work list of a planner is `planner.cockpit`. Emergencies (`escalations.list`) need `cockpit.read`; a planner sees
  those on the screen.
- Amounts and the value of a client are not the work of a planner: the prompt sends those questions to the owner.
  `shifts.margin` and `rates.card` do use `shifts.read`, the right of a planner.

## Chef and client

They have no rights in the catalog. Their tools (`mijn.*` and `onze.*`) search with the profile that belongs to the
login, only read, and take no id of a person. A `shiftId` for `onze.dienst_detail` is only answered when the shift
belongs to that client.

## Looking along as somebody else

A super_admin who looks along in a portal sees no assistant there. In the office the assistant keeps working for the
super_admin: with their own rights and their own chat, not those of the other person. See [act-as-user-to-fix-setting.md](workflow-playbooks/act-as-user-to-fix-setting.md).

## A new tool

- Give it the right that the page has. Is there no right that fits, then add one to the catalog and decide per role.
- Think of the planner: a tool with `chefs.read` or `shifts.read` is theirs too. Leave out what is only for the owner.
- `permission: null` is only for data of the person who asks.
