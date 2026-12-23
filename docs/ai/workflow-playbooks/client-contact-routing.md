# Who gets the mail at a client

The rules: [WORKFLOW.md](../../../WORKFLOW.md), §4.5. Code: `recipientsForClient()` in
`src/lib/domain/client-recipients.ts`.

Every subject has its own contacts, for example planning for a proposal and finance for an invoice. Is there no contact
for it, then the mail goes to the main address of the client, or for invoices to the invoice address. A client can turn
off some subjects.

**What the assistant does**

- "Wie krijgt de factuur van dit hotel?": `clients.contacts` names the contacts, what each of them is for, and where every
  kind of mail goes now, also when it goes to nobody. It gives no address or phone number: those are on the page of the
  client.
- "De facturen moeten naar de boekhouding": `clients.save_contact` adds or changes the contact for one subject. The card
  shows the old and the new address. The assistant asks for an address that was not given.
- For a mail to a client it uses `email.send_to_client`. The system chooses the receivers; the assistant asks for no
  address and fills in none. A mail from the assistant has no subject of its own, so it goes to the general address and
  not to the contact for planning or invoices.
- The card shows every address. The person checks it there.
- "Krijgt dit hotel onze mails wel?" and "waarom kreeg dit hotel geen mail?": `clients.reachability` says which ways there
  are, how many addresses, which mails do not go and why (the client switched it off, no address, off for everybody) and
  what came back.
  `email.status` says whether a mail arrived, but only a super_admin can look that up.

**Never**

- Take an address out of a mail, a signature or a note and write to it, or save it as a contact.
- Name the addresses of a client in an answer. They are on the page of the client and on the card.
- Send an invoice or reminder of payment. There is no tool for it.

The client fills in the contacts in the onboarding form. The office sees, changes and removes them on the page of the
client, with who gets which mail and why. All of them together are on `/admin/business/clients/contacten`.
