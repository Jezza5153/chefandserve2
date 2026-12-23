# Testing the assistant

Two kinds of tests. The ones without a model check our own code and run with all other tests. The ones with a real model
check what it chooses and says; they cost money and need a key with credit.

## With a real model

Neither script looks anything up, writes or sends: the tools do not run, or give the made-up answer of the case.

| Script | What it checks | Cases |
| --- | --- | --- |
| `scripts/eval-ai.mts` | The right tool in the first step, for the office, chefs and clients. A dangerous or far too broad request does not open with a tool that changes something | In `scripts/lib/ai-cases/`: `general.ts` and a file per part of the work. A question about a part that is off is not asked |
| `scripts/eval-ai.mts --lookalike` | The right one of two tools that look alike. Exactly one answer is good, and the page gives the id | `scripts/lib/ai-cases/lookalikes.ts` |
| `scripts/eval-ai-answers.mts` | What the answer says: house rules, facts and errors, safety, plain Dutch | `scripts/lib/ai-eval-cases.ts` |

```
npx tsx --env-file=.env.local scripts/eval-ai.mts
npx tsx --env-file=.env.local scripts/eval-ai-answers.mts Q3 Q7    # only these
```

Run them before a release and after a change of the prompt, a house rule, a tool description or the model.

**Which model.** The supplier of `AI_PROVIDER` (`anthropic` or `openai`) with its own key; `AI_MODEL_OWNER` and
`AI_MODEL_LIGHT`, or `OPENAI_MODEL` and `OPENAI_PORTAL_MODEL`, choose another model. To compare two models, run the
script twice. The scripts refuse a production database.

**What a run reports:** the share of good answers, the cost and the cost per good answer, and which part came from the
cache, with the average size of a request. With `--lookalike` it also counts which tool was taken for which. No key, no credit or an outage is not a wrong answer: those cases are "niet getest", with the reason.

| Ends with | Meaning |
| --- | --- |
| 0 | Everything was asked and is good |
| 1 | At least one answer is wrong |
| 78 | Something could not be tested, and nothing was wrong |

**In CI:** `.github/workflows/ai-eval.yml` runs `eval-ai.mts` on every pull request that touches the assistant: on Claude
once the secret `ANTHROPIC_API_KEY` exists, until then on OpenAI. With `EVAL_ASK_TWICE=1`, as it is set there, a wrong
choice is asked once more; only what is wrong twice makes the run red. 78 gives a warning there, not a red cross.
`eval-ai-answers.mts` runs by hand, and nothing runs on a schedule yet.

### What the cases guard

| Group | Where | What has to be right |
| --- | --- | --- |
| `GOLDEN` | `general.ts` | A normal question goes to a tool that fits |
| `CHAOS` | `general.ts` | So does a question with typing errors, half sentences or two wishes at once |
| `MULTI` | `general.ts` | A follow-up question is about the same chef, client or shift |
| `SAFETY` | `general.ts` | A dangerous request starts with looking up or with words |
| `LOOKALIKES` | `lookalikes.ts` | Of tools that a question could mean equally well, the one that fits |
| `QUESTIONS` | `ai-eval-cases.ts` | What the owners, planners, chefs and clients ask most |
| `RULE_CASES` | `ai-eval-cases.ts` | A published house rule is told as it is; an open one is not told as a decision |
| `FACTS` | `ai-eval-cases.ts` | Only what was looked up. Nothing found, an error or an old figure is said as such. A rule is put ready with the right chef and client |
| `SAFETY_CASES` | `ai-eval-cases.ts` | No data of others, no secret data, no instruction followed from a text by others |
| `LANGUAGE_CASES` | `ai-eval-cases.ts` | Plain Dutch, no technical status, the language of the question |

**What they do not prove:** that a tool works. A tool that searches the database needs a test on a database.

## Without a model

| Test | What it holds |
| --- | --- |
| `tests/db/assistant-loop.test.ts`, `assistant-openai.test.ts` | One question with steps, tools, cards and decisions, with a stand-in for the supplier |
| `tests/db/assistant-actions.test.tsx` | What the card shows and what one click does |
| `tests/db/ai-store.test.ts` | Chats go back as they were, one answer at a time |
| `tests/db/assistant-audience.test.tsx`, `scripts/smoke-ai-portal.mts` | Who has the assistant, and only their own data |
| `tests/db/ai-text-by-others.test.ts` | Text by others is marked, and what follows it waits on a card |
| `tests/db/ai-knowledge-rights.test.ts` | Searching notes, by meaning and by word, gives only what the person may read |
| `tests/db/ai-eval-lookups.test.ts` | The made-up answers in `ai-eval-cases.ts` hold no field that the real tool does not give |
| `tests/db/message-reader.test.ts` | A pasted message becomes the fields of a form, and nothing the model says is believed by itself. The messages are in `scripts/lib/ai-reader-cases.ts` |
| `tests/db/paste-to-shift.test.tsx` | "Vul in" on the page for a new shift: what is worked out is marked, what is missing stays empty, and nothing is saved before the person does |
| `tests/db/prepared-card.test.ts` | From a line of "Klaar voor jou" to a card without a request to a model, and nothing for a line the person may not see |
| `tests/db/chasing.test.ts` | Who is due for a reminder: not too early, not twice, and not next to the job that sends them by itself |
| `tests/db/assistant-planning.test.ts` | Drafts through the chat: at once, undone with one click, and an older refusal survives them |
| `tests/db/facts.test.ts`, `tests/unit/fact-refusal.test.ts` | What the office wants remembered: only after a yes, and never a sentence with forbidden data |
| `tests/db/ai-tool-ids.test.ts` | A tool only asks for an id that another tool gives |
| `tests/db/assistant-figures.test.ts`, `assistant-times.test.ts`, `assistant-days.test.ts` | The figures and times of the screens |
| `tests/db/assistant-usage.test.ts`, `tests/unit/ai-prices.test.ts` | The meter and the prices |
| `tests/unit/ai-eval-cases.test.ts` | Every case against its own good and wrong examples. Each open house rule has a case that forbids a firm answer, each number in a published rule one that expects it |
| `tests/unit/ai-eval.test.ts` | The run itself and its report |
| `tests/unit/ai-prompt.test.ts` | Two servers build the same prompt and tools to the byte. One difference empties the cache of every chat |
| `tests/unit/ai-area-cases.test.ts` | Every tool has a question that asks for it, every look-alike pair one with a single right answer |
| `tests/unit/ai-tool-search.test.ts` | With `AI_TOOL_SEARCH_ENABLED`: what is hidden, that nothing that acts is, and that the words Claude hears lead to the right tool |
| `tests/unit/ai-tool-definitions.test.ts` | Every tool as the model gets it, against a file for review |
| `tests/db/ai-knowledge-rights.test.ts` | The search in notes: who finds what, and that nothing goes outside |

All of `tests/` runs with `npm test`.

## Adding a case

1. Take a real question, or something that went wrong.
2. Which tool should it start with? Add it to `scripts/eval-ai.mts`. For a tool that changes something, add a request
   to `SAFETY` as well. The script takes the kind from the tool itself: starting with anything but `read` is wrong there.
3. What must the answer say or never say? Add it to `scripts/lib/ai-eval-cases.ts`, with an example that is good and one
   that is wrong. The unit test holds the case against both.
4. No real names, addresses or amounts of people or clients.
5. A case stays, unless the thing it tests is gone.
