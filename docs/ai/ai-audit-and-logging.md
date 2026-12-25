# The trail of the assistant

What can be found afterwards about a question, an action and an approval, and where. The business rows that every
change writes are in [WORKFLOW.md](../../WORKFLOW.md), Part 6.

## Where to look

| Question | Place |
| --- | --- |
| Which tools ran for whom, and how did it end | `audit_log`, actions `ai.tool_*` |
| What was on the card, who approved it, and how did it end | `ai_actions` |
| What changed in the business | `audit_log`, the row of the action itself, such as `placements.confirmed` |
| What was said | `ai_thread_messages`, until the chat is deleted |
| What it cost | `business_settings`, key `ai_usage`, per day and model. Shown on `/admin/system` |
| What people thought of an answer | `ai_feedback` |

## `audit_log`

`runtime/execute.ts` reports every call to `runtime/audit-sink.ts`:

| Action | When |
| --- | --- |
| `ai.tool_invoked` | A call passed the checks and starts |
| `ai.tool_completed` | It succeeded |
| `ai.tool_blocked` | It did not start. The reason is `perm_denied`, `bad_confirmation`, `viewing_as` when somebody was looking along as another person, or `needs_confirmation` when a card is waiting |
| `ai.tool_failed` | It went wrong. The reason is `invalid_input` or `exception` |
| `ai.tool_undone` | Somebody put back what the assistant did. `after` has the tool, the ids, and how many things went back and how many stayed. No values |

The row holds:

- `user_id`: the person who asked. The assistant has no account of its own.
- `resource` is `ai_tool`; `resource_id` is the record the tool worked on, or the name of the tool.
- `after`: `tool`, `risk`, `channel`, and `_ai` with who asked, the role and the reason. By `_ai` these rows are told
  apart from what somebody did on a screen.
- Sometimes `detail`: which right was missing, what was wrong with the input, or the error. Not the input itself and not
  the answer of the tool. What an action would do stands in `ai_actions`. After a card with several lines: every id that
  was touched, how each line ended, and the id of the action.

A change gives two rows: `ai.tool_completed` and the row of the business action, written by the same domain function
the screen uses.

Other rows that belong to the assistant:

| Action | When |
| --- | --- |
| `ai.indexing_completed` | After a run of the search index |
| `ai.cv_suggestions_written` | A CV was read. The row says how many proposals for the profile came out of it, which can be none |
| `ai.cv_unreadable` | A CV holds no text that can be read |
| `ai.cv_failed` | Reading a CV failed. The row holds only the ids of the chef and the document. After a few times nobody tries again by itself and a person has to look |
| `retention.ai_threads_pruned`, `retention.ai_embeddings_pruned`, `retention.ai_undo_emptied`, `retention.ai_facts_pruned` | Old data of that kind was deleted or emptied |

**Everything somebody did through the assistant today:**

```sql
SELECT created_at, action, after->>'tool' AS tool, resource_id, after->'_ai'->>'reason' AS reason
FROM audit_log
WHERE user_id = '<id of the user>' AND action LIKE 'ai.tool_%' AND created_at >= current_date
ORDER BY created_at;
```

**What was refused in the last month, and why:**

```sql
SELECT after->>'tool' AS tool, after->'_ai'->>'reason' AS reason, count(*)
FROM audit_log
WHERE action = 'ai.tool_blocked' AND after->'_ai'->>'reason' <> 'needs_confirmation'
  AND created_at >= current_date - 30
GROUP BY 1, 2 ORDER BY 3 DESC;
```

In the office the log is on `/admin/system/audit`, and `audit.search` searches it from the chat. Neither is for the
owner role: the right is `audit.read`.

## `ai_actions`

One row per action the assistant prepared. The button "Stel voor" under a list of chefs is not one of them: it leaves
only the normal row of the proposal in `audit_log`.

A row holds the tool, the input, what the card showed, whether text by others was read before it in that chat, until when
it could be approved, and the result. Also what could put it back, until when, and when it was undone. That part is
emptied after thirty days, when it was used, when the chat is cleared and with an erasure.

The status is one of `pending`, `running`, `done`, `failed`, `cancelled`, `expired` and
`unknown`. `unknown` means that the server stopped halfway: look in the business rows whether it happened.

When a chat is deleted, the row stays with only the tool, the status, the person and the times.

## Looking along as somebody else

A super_admin who works as somebody else has `impersonator_user_id` filled on every row that a page writes, next to the
`user_id` of that person. The rows `ai.tool_*` do not have it: the assistant works for the super_admin, so their own id
is the `user_id`. `after._imp` holds the number of the session, so everything of one session can be found together, from
`impersonation.start` to `impersonation.stop`. Writer: `recordAuditFromRequest()` in `src/lib/audit.ts`.

From the chat nothing is carried out in the meantime. A tool that would change something gives `ai.tool_blocked` with
`viewing_as`.

## A change and its row belong together

The usual database client (`db`) cannot hold several statements in one transaction. A normal change is followed by
`await recordAuditFromRequest(...)`: when that fails, the person sees an error, but the change is there.

**The `withTx` forward rule.** Use `withTx` (`src/lib/db/tx.ts`), so the change and its row are stored together or not
at all, when one of these holds:

- it changes the status of a shift, placement, hours or payroll, or anything else about money;
- it cannot be undone: erasing, blocking somebody, giving a right;
- it can be done while looking along as somebody else;
- the id in the audit row comes from the change itself (`.returning()`).

Mails, messages to other systems, `redirect()` and `revalidatePath()` stay outside: an error inside takes everything
back. `scripts/smoke-tx-atomicity.mts` shows that it does.

## What is not there

- The database does not stop anybody from changing `audit_log`. That rows are only added is an agreement in the code.
- `audit_log` has no term after which it is cleaned up. The terms are in
  [retention-matrix.md](../privacy/retention-matrix.md).
- The assistant has no identity of its own, so an action by the assistant and by the person are told apart by `_ai` and
  not by `user_id`.

## Rules

- No BSN, IBAN, address, mail text or other personal data in a log line or in `detail`. An id is enough.
- `audit_log` is never put in the search index.
- A tool that works on one record returns its id, so the row says which one.
