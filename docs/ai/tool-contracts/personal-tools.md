# Tools: remembering, tasks and agenda

| Tool | For | Kind | Right |
| --- | --- | --- | --- |
| `memory.remember` | Keeps a wish of the person, a fact about a chef or client, or a rule for one chef at one client | `self`; a rule `outbound` | none; `facts.ts` asks the right for what it is about |
| `memory.list` | The own wishes, the rules, and the facts about chefs and clients | `read` | none; only what the person may see |
| `memory.forget` | Takes one of them away | `self` | none; the same right as to write it |
| `reminders.create` | Puts a task on the person's own list | `self` | none |
| `reminders.list` | The open tasks | `read` | none |
| `reminders.complete` | Ticks off one task | `self` | none |
| `agenda.vandaag` | Conversations, follow-ups and promises of today or of the days somebody names, with the own tasks of those days | `read` | `planning.read` |
| `agenda.remember` | Writes down a promise or appointment: what kind, from when to when, with a list to tick off, for whom, linked to a chef or client | `self` | `planning.write` |
| `agenda.update` | Off unless `office` stands in `AI_ACTS`. One item is done, does not go on, is open again, moves to another time, goes to a colleague, or one point of its list is ticked | `self` | `planning.write` |

**Which one**

- A date and somebody else involved: `agenda.remember`. The office sees it, also on the file of the chef or
  client.
- A task for yourself: `reminders.create`. Nobody else sees it.
- Something that stays true: `memory.remember`. About a chef or client it takes the id of `chefs.find` or `clients.find`.
- A conversation that already took place: `contacts.log` ([chef-tools.md](chef-tools.md)).

**Rules**

- Only what the person says is remembered, never something from a mail or a document. After text by others was read in
  the chat, these tools wait on a card. What may never be remembered: [ai-safety-rules.md](../ai-safety-rules.md), rule 9.
- A wish and a task belong to one person. A colleague does not see them, and neither does somebody who looks along. The
  wishes go along with every question of that person.
- A fact about a chef or client is for the whole office. It comes with `chefs.dossier` and `clients.dossier`;
  `shifts.suggest_chefs` only says how many there are. The program does nothing with it by itself.
- A rule (`effect`: not any more, rather not, gladly) is what the planning follows, so it always waits on a card. The card
  says what the rule replaces and which shifts are still planned. Those stay, and nobody gets a message.
- One rule per chef and client: a new one takes the place of the old one. The same wish or fact is not kept twice.
- The number of wishes per person has a limit (`MAX_PREFERENCES` in `src/lib/domain/facts.ts`). Above it the tool refuses;
  nothing goes by itself.
- What was remembered, forgotten, put on the list or ticked off can be undone with the button. A rule that was replaced
  stands again then. What somebody changed in the meantime stays as it is.
- What happened to an item in the agenda can be undone, and stands in the log with who did it. The page
  `/admin/business/agenda` does the same with the same right.
- Moving an item keeps its length and rings the bell for the new time.
