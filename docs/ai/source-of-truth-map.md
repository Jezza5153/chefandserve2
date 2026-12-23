# Where each fact comes from

For every kind of fact: the table that decides, who can change it, and the tool that looks it up. When two places say
something different, the table here wins. The columns are in `src/lib/db/schema.ts`; what may be shown to whom is in
[rag-source-catalog.md](rag-source-catalog.md).

## People and companies

| Fact | Table | Who changes it | Tool |
| --- | --- | --- | --- |
| Chef: phone, city, transport, languages, specialities, segments | `chefs` | The chef, at once. The office too | `chefs.find`, `chefs.dossier`, `mijn.profiel` |
| Chef: name, mail address, level, hourly rate | `chefs` | The chef asks, the office decides (`profile_change_requests`). The office too | `chefs.find`, `chefs.list_profile_changes` |
| Chef: BSN, IBAN, identity document | `chefs`, stored encrypted, and `chef_documents` | The chef or the office, on the page | Only whether it is there: `onboarding.missing` |
| Chef: status | `chefs.status` | The office | `chefs.find` |
| What the office knows about a chef | `chefs.notes`, `contact_logs` | The office | `chefs.dossier`, `contacts.timeline` |
| Availability | `chef_availability` | The chef. No row means "not known" | `chefs.availability`, `mijn.beschikbaarheid` |
| Client: contact person, phone, mail address, place of work and city, arrival instructions, mail address for invoices, kind of client | `clients` | The client, at once. The office too | `clients.find`, `clients.dossier` |
| Client: company name, KvK, btw, payment term, billing address, login address | `clients`, `users` | The client asks, the office decides (`client_change_requests`) | `clients.find`, `client_onboarding.missing` |
| Client: favourite and blocked chefs | `clients` | The office; a client can add a favourite after a good rating | `clients.dossier`, `match.intel` |
| Who gets which mail at a client | `client_contacts`, `notification_prefs` | The client | `clients.reachability`, numbers only |
| What the owner thinks of somebody | `clients.intel`, `chefs.intel`, `match_intel` | The owner | `*.intel_snapshot`, `match.intel` |

A new place of work of a client counts for new shifts. A shift keeps the address it was made with.

## Work

| Fact | Table | Who changes it | Tool |
| --- | --- | --- | --- |
| Shift: when, role, number, place, rates | `shifts` | The office. With a confirmed chef only by request | `shifts.detail`, `onze.dienst_detail` |
| Whether a shift is open or full | `shifts.status`, worked out from the placements | The system | `shifts.find`, `roster.overview` |
| Who is on a shift | `placements` | The office proposes and confirms, the chef accepts or declines | `shifts.detail`, `mijn.diensten` |
| Messages about a placement | `placement_comments`, with who may read them | The office, the client and the chef | `placements.reply` writes |
| Recurring shifts | `shift_templates` and its exceptions | The office | `clients.shift_templates`, `onze.vaste_diensten` |
| Requests of a client about a shift | `client_shift_change_requests` | The client asks, the office decides | `clients.shift_requests` |
| Emergencies | `escalations`, `shift_signals` | System, chef and office | `escalations.list` |
| Ratings | `ratings`; the average on `chefs` is worked out from it | The client, and the office with an internal one | `chefs.feedback`, `mijn.beoordeling` |

A place is filled when a chef is confirmed. "Geaccepteerd" is not enough, and a draft counts for nothing yet.

## Hours and money

| Fact | Table | Who changes it | Tool |
| --- | --- | --- | --- |
| Hours, break and rates of a worked shift | `shift_hours` | The chef submits, the client signs, the office approves | `hours.detail`, `mijn.uren`, `onze.uren` |
| Payroll batches | `payroll_batches` and its lines | The office | `payroll.read` |
| Invoices to clients | `invoices` and its lines | The office | `invoicing.open`, `invoicing.unbilled` |
| Invoices, expenses and holiday pay of chefs | `chef_invoices`, `chef_expense_claims`, `chef_vacation_requests` | The chef asks, the office decides | `chefs.uitbetalingen` |
| Payments to chefs | `betaalbatches` and its lines | The office | None |
| Standard rates | `business_settings`, key `rate_card` | The owner | `rates.card` |
| Revenue and margin | Worked out from approved hours, by the same code as the pages | Nobody | `business.overview`, `reports.platform_kpi`, `clients.history` |
| Figures of the old system | `legacy_ops_months`, `legacy_client_totals` | An import. It stops on the day of the copy | `ops.history` |

What happens at a bank or payroll party after an export is not in our data. The assistant says how far we know.

## What the company agreed

| Fact | Place | Who changes it |
| --- | --- | --- |
| Cancellation, payment, replacement, contact and other house rules | `src/lib/company-rules.ts` | The owner decides, a developer changes it |
| Terms and privacy texts | The public pages | The owner and a lawyer |
| Who agreed with the use of data | `consent_log` | The person themself. No tool |

## Contact, access and trail

| Fact | Table | Tool |
| --- | --- | --- |
| Mail we sent and whether it arrived | `email_messages`, `email_events` | `email.status`, `integrations.health` |
| Mail that came in | `inbound_messages` | `inbound.list`, without the text |
| Conversations by phone, WhatsApp or in person | `contact_logs` | `contacts.timeline`, `contacts.log` |
| Agenda and promises | `agenda_events` | `agenda.vandaag`, `agenda.remember` |
| Rights | `role_permissions`, `user_permissions` | None |
| Who changed what | `audit_log` | `audit.search`, never the values |
| Errors | `error_log` | `system.health` |
| Privacy requests | `privacy_requests` | `privacy.list_requests`, never the text |
| Passwords and codes for login | `users` | Never |

## How the assistant uses this

1. It looks the fact up with a tool. What it remembers from earlier in the chat can be old.
2. It says it in plain Dutch, with the words of the screens.
3. It says where something comes from when that matters: "uit een notitie van maart", "uit het oude systeem".
4. When nothing is found it says so, and where a person can look.
