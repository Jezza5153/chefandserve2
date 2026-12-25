# Tools: messages

Files in `src/lib/ai/tools/`: `comms.ts`, `placement-reply.ts`, `inbound-comms.ts`, `oversight.ts` and `board.ts`.

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `email.send_to_client` | Mail to a client from the system. The system finds the receivers | `outbound` | `reminders.write` |
| `email.send_to_chef` | Mail to a chef from the system | `outbound` | `reminders.write` |
| `email.send` | Mail to one loose address that the person names | `outbound` | `reminders.write` |
| `placements.reply` | A message in the conversation of one placement, for the client, for the chef or for the office only | `outbound` | `shifts.write` |
| `email.status` | Whether our mail arrived. Never the content. An error can quote words of somebody else, so it counts as text by others | `read` | `emails.read` (super_admin) |
| `inbound.list` | Mail that came in: sender, subject, kind, and which chef or client it is from. Never the text, and only inboxes the person may see. With `messageId`: the shifts one mail asks for, as fixed fields, with what was worked out and what is missing. Needs `AI_READER_ENABLED` | `read` | `clients.read` |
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
- A message about a placement goes in its conversation, not in `placements.notes`. Whether the reader also gets a
  message about it depends on `SHIFT_NEWS_CHEF_ENABLED` (chef: a bell and a push) and `SHIFT_NEWS_CLIENT_ENABLED` (client:
  a mail and a bell). The card says who hears it. For something urgent, call.
- Several messages are several cards. When a message goes to many people at once, the card asks a second
  time.
- The assistant sends no WhatsApp, text message or push message of its own. A person sends a WhatsApp.
