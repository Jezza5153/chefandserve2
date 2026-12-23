# Who gets the mail at a client

The rules: [WORKFLOW.md](../../../WORKFLOW.md), §4.5. Code: `recipientsForClient()` in
`src/lib/domain/client-recipients.ts`.

Every subject has its own contacts, for example planning for a proposal and finance for an invoice. Is there no contact
for it, then the mail goes to the main address of the client, or for invoices to the invoice address. A client can turn
off some subjects.

**What the assistant does**

- For a mail to a client it uses `email.send_to_client`. The system chooses the receivers; the assistant asks for no
  address and fills in none. A mail from the assistant has no subject of its own, so it goes to the general address and
  not to the contact for planning or invoices.
- The card shows every address. The person checks it there.
- "Krijgt dit hotel onze mails wel?": `clients.reachability` says which ways there are and how many addresses.
  `email.status` says whether a mail arrived, but only a super_admin can look that up.

**Never**

- Take an address out of a mail, a signature or a note and write to it.
- Name the addresses of a client in an answer. They are on the page of the client and on the card.
- Send an invoice or reminder of payment. There is no tool for it.

The client fills in the contacts in the onboarding form. The office has no screen to change them yet.
