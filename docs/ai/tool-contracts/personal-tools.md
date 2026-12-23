# Tools: remembering, tasks and agenda

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `memory.remember` | Keeps a fact or wish that the person tells | `self` | none |
| `memory.list` | What is remembered for this person | `read` | none |
| `memory.forget` | Forgets one fact | `self` | none |
| `reminders.create` | Puts a task on the person's own list | `self` | none |
| `reminders.list` | The open tasks | `read` | none |
| `reminders.complete` | Ticks off one task | `self` | none |
| `agenda.vandaag` | Conversations, follow-ups and promises of today, and of tomorrow when asked | `read` | `planning.read` |
| `agenda.remember` | Writes down a promise or appointment, linked to a chef or client | `self` | `planning.write` |

**Which one**

- A date and somebody else involved: `agenda.remember`. The office sees it, also on the file of the chef or
  client.
- A task for yourself: `reminders.create`. Nobody else sees it.
- Something that stays true: `memory.remember`.
- A conversation that already took place: `contacts.log` ([chef-tools.md](chef-tools.md)).

**Rules**

- Only what the person says is remembered, never something from a mail or a document. After text by others was read in
  the chat, these tools wait on a card. What may never be remembered: [ai-safety-rules.md](../ai-safety-rules.md), rule 9.
- Facts and tasks belong to one person. A colleague does not see them.
- The number of facts per person has a limit (`MEMORY_CAP` in `read-model/owner-memory.ts`). Above it the oldest fact
  goes, and the assistant says which one. The same fact is not kept twice.
- Nothing warns when the date of a task has come.
- A remembered fact does not change the ranking of chefs. To keep a chef away from a client, block the chef on
  the page of the client.
