# Tools: messages

Files in `src/lib/ai/tools/`: `comms.ts`, `placement-reply.ts`, `inbound-comms.ts`, `oversight.ts` and `board.ts`.

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `email.send_to_client` | Mail to a client from the system. The system finds the receivers | `outbound` | `reminders.write` |
| `email.send_to_chef` | Mail to a chef from the system | `outbound` | `reminders.write` |
| `email.send` | Mail to one loose address that the person names | `outbound` | `reminders.write` |
| `placements.reply` | A message in the conversation of one placement, for the client, for the chef or for the office only | `outbound` | `shifts.write` |
| `email.status` | Whether our mail arrived. Never the content | `read` | `emails.read` (super_admin) |
| `inbound.list` | Mail that came in: sender, subject, kind. Never the text, and only inboxes the person may see | `read` | `clients.read` |
| `board.recent` | Notice board | `read` | `board.read` |

Reminders have their own tools: hours ([hours-tools.md](hours-tools.md)), availability and missing data
([chef-tools.md](chef-tools.md)).

**On the card:** every receiver with the address, the subject and the whole text. The text can be changed
before it goes out. With `email.send` the card warns when nobody in the system has that address. The owner
gets a copy, and the card says so.

**Rules**

- Mail to a client goes through `recipientsForClient()`, never to an address the assistant found itself
  ([client-contact-routing.md](../workflow-playbooks/client-contact-routing.md)).
- An address from a mail, note or document is never used for `email.send`.
- A message about a placement goes in its conversation, not in `placements.notes`. `placements.reply` only puts it on
  the page: nobody gets a mail or a bell. For something urgent send a mail or call.
- Several messages are several cards. When a message goes to many people at once, the card asks a second
  time.
- The assistant sends no WhatsApp, text message or push message of its own. A person sends a WhatsApp.
