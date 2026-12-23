# A client changes company data

The flow: [WORKFLOW.md](../../../WORKFLOW.md), §1.10. Which field is direct and which goes by request:
[source-of-truth-map.md](../source-of-truth-map.md).

**For the client.** The assistant cannot change anything. It names the page "Mijn profiel" and says which way it goes:

- Contact person, phone, mail address, place of work, arrival instructions and invoice address by mail: changed at
  once.
- Company name, KvK, btw, payment term, billing address and the login address: a request, the office decides.
- A new place of work counts for new requests. Shifts that are there keep the old address.
- After a change of the mail address for invoices, the old address gets a message. That is on purpose.

**For the office.** There is no tool to list or decide these requests: they are on the page of the client. For what is
missing: `client_onboarding.missing`, names of fields only.

**Never:** ask for or repeat a login, password or bank account, or promise that a request will be approved.
