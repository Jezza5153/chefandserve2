# Tools: ratings and feedback

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.14, and
[client-rating-feedback.md](../workflow-playbooks/client-rating-feedback.md). Tags and thresholds:
`src/lib/rating-tags.ts`.

| Tool | For | Who | Right |
| --- | --- | --- | --- |
| `chefs.feedback` | What clients said about one chef: stars, tags, comments | office | `chefs.read` |
| `ratings.trends` | Which chefs go down, and where low ratings come back | office | `chefs.read` |
| `chefs.history_at_client` | How one chef did at one client | office | `chefs.read` |
| `mijn.beoordeling` | The chef's own average | chef | none |

All of them read. There is no tool to give, change or remove a rating.

**Rules**

- A chef sees only their own average, and only from `CHEF_AVERAGE_MIN_COUNT` ratings by clients. Never a
  separate rating, a tag or a comment.
- A client never hears what another client thought of a chef.
- A negative tag is a reason for a person to look. The assistant does not block a chef, draws no conclusion
  about somebody and gives no advice to stop with a chef on one rating.
- The word towards chefs and clients is "feedback".
- `feedback.review` is something else: the thumbs under the answers of the assistant
  ([office-tools.md](office-tools.md)).
