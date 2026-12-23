# Documents about the assistant

How the assistant works is in [`AI.md`](../../AI.md): read that first. The pages here hold what you need when you change
something: what a tool may do, what the assistant may see, and how a process runs. How many tools there are is in
[`STATE.generated.md`](../STATE.generated.md); what is switched on is in [`MEMORY.md`](../../MEMORY.md).

## Before you change something

1. [`ai-safety-rules.md`](ai-safety-rules.md): what always holds.
2. The page about the tool, below.
3. [`ai-evaluation-set.md`](ai-evaluation-set.md): which tests to run, and which of them need a key.

## The pages

| Page | What it answers |
| --- | --- |
| [`ai-safety-rules.md`](ai-safety-rules.md) | What the assistant never does, and how the code makes sure of that |
| [`role-permission-matrix.md`](role-permission-matrix.md) | Who has the assistant, and what each role can do with it |
| [`source-of-truth-map.md`](source-of-truth-map.md) | In which table a fact is, and who may change it |
| [`rag-source-catalog.md`](rag-source-catalog.md) | What the assistant may see per kind of data, and what never |
| [`rag-ingestion-contract.md`](rag-ingestion-contract.md) | How the search index is filled, searched and cleaned |
| [`ai-audit-and-logging.md`](ai-audit-and-logging.md) | What is written down of what the assistant does |
| [`ai-evaluation-set.md`](ai-evaluation-set.md) | The tests, with and without a real model |
| [`ai-glossary.md`](ai-glossary.md) | The words of the company, and the right word on the screen |
| [`forms-and-onboarding.md`](forms-and-onboarding.md) | Forms for chefs, onboarding and reminders |
| [`claude-build-spec.md`](claude-build-spec.md) | The plan for the move to Claude |

What the assistant still has to learn is in [`AI-FUTURE.md`](../../AI-FUTURE.md). How long chats are kept is in
[`retention-matrix.md`](../privacy/retention-matrix.md).

## The tools

[`tool-contracts/README.md`](tool-contracts/README.md) explains the kinds of tools and how to add one, and lists the page
per subject.

## The processes

Short pages about how something goes from start to end, and what the assistant can do in it. Every step with its files is
in [`WORKFLOW.md`](../../WORKFLOW.md).

| Page | About |
| --- | --- |
| [`shift-proposal-accept-confirm.md`](workflow-playbooks/shift-proposal-accept-confirm.md) | From proposal to confirmed chef |
| [`roster-triage.md`](workflow-playbooks/roster-triage.md) | Finding and filling the gaps in the planning |
| [`chef-cancellation.md`](workflow-playbooks/chef-cancellation.md) | A chef cancels |
| [`hours-trust-chain.md`](workflow-playbooks/hours-trust-chain.md) | Hours: chef, client, office, payment |
| [`client-shift-hub.md`](workflow-playbooks/client-shift-hub.md) | The page of one shift for the client |
| [`client-request-cancellation.md`](workflow-playbooks/client-request-cancellation.md) | A client withdraws a request that still waits |
| [`client-shift-change-request.md`](workflow-playbooks/client-shift-change-request.md) | A client wants to change or cancel a shift |
| [`recurring-shift-template-change.md`](workflow-playbooks/recurring-shift-template-change.md) | Shifts that come back |
| [`chef-preview-comment.md`](workflow-playbooks/chef-preview-comment.md) | A client reacts to a proposed chef |
| [`client-rating-feedback.md`](workflow-playbooks/client-rating-feedback.md) | Ratings |
| [`profile-change-request.md`](workflow-playbooks/profile-change-request.md) | A chef changes their data |
| [`client-profile-change.md`](workflow-playbooks/client-profile-change.md) | A client changes its data |
| [`client-contact-routing.md`](workflow-playbooks/client-contact-routing.md) | Who at the client gets which mail |
| [`act-as-user-to-fix-setting.md`](workflow-playbooks/act-as-user-to-fix-setting.md) | Looking into the account of somebody else |
| [`avg-consent.md`](workflow-playbooks/avg-consent.md) | Consent |
| [`privacy-request.md`](workflow-playbooks/privacy-request.md) | A request to see or delete data |

## Keeping this right

- A new or changed tool: the page about it, in the same change.
- A new process: a page here only when the assistant does something in it. Otherwise WORKFLOW.md is enough.
- No numbers that change, no state of switches and no plans on these pages.
