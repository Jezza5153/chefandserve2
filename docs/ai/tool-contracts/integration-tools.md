# Tools: links to other systems, errors and log

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `integrations.health` | Whether messages leave the queue and mail arrives | `read` | `integrations.read` |
| `system.health` | Errors in the platform and when the nightly figures were made | `read` | `integrations.read` |
| `audit.search` | Who did what and when. Never the changed values | `read` | `audit.read` |
| `email.status` | Whether one mail arrived | `read` | `emails.read` |
| `inboxes.list` | Which inboxes there are and who may see them | `read` | `cockpit.read` |
| `inboxes.grant_access` | Gives a colleague access to an inbox | `outbound` | `system.write` |
| `inboxes.revoke_access` | Takes that access away | `outbound` | `system.write` |

Only super_admin has `integrations.read`, `audit.read`, `emails.read` and `system.write`. An owner who asks
hears that the right is missing.

**Not possible from the chat:** sending a failed message again, solving an error, changing a setting, a role
or a permission, resetting two-step login, and looking along as somebody else. The pages are
`/admin/business/integrations`, `/admin/system` and `/admin/system/users`.

**Backups.** There is no tool for them. "Reservekopie" on `/admin/system/health` says when the last good one was made.
Putting one back is work for a person, never into the live database. The steps are in
[workers/README.md](../../../workers/README.md), "Restoring".
