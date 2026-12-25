# WhatsApp templates (sent.dm) — full catalog

> The WhatsApp texts for the moments that also have a mail. Create these in the **sent.dm
> dashboard** and get them **Meta-approved** (category **UTILITY** unless noted). The names and
> params are fixed in `src/lib/whatsapp-templates.ts`: a send without one of the params is refused.
> Which of them the app sends stands under "Wiring" at the bottom.
>
> - **Category:** UTILITY (transactional) — easiest to approve, no marketing opt-in needed.
> - **Params are NAMED** (sent.dm sends `template: { name, parameters: { voornaam: "Lisa", … } }`).
>   Keep the param names below; the app fills them.
> - **Portal CTA:** add a "Open portaal" URL **button** to chef/klant templates (optional but nice).
> - **Taal:** Nederlands. Keep bodies short.
> - **Promise nothing** about the moment of invoicing or paying, or about a replacement. What may be
>   said stands in `src/lib/company-rules.ts`.
> - Sender helper: `sendWhatsAppTemplate({ key, to, params })` in `src/lib/whatsapp.ts`.

---

## 1. Chef-facing (sent to the chef's WhatsApp)

| Template name | Params | Body (NL) | Same moment as |
|---|---|---|---|
| `chef_nieuwe_dienst` | voornaam, klant, datum | Hoi {voornaam}, er staat een nieuwe dienst voor je klaar bij {klant} op {datum}. Bekijk 'm en reageer in je Chef & Serve portaal. 👨‍🍳 | ShiftProposedEmail |
| `chef_dienst_bevestigd` | voornaam, klant, datum | Top {voornaam}! Je dienst bij {klant} op {datum} is bevestigd. Tot dan! — Chef & Serve | ShiftConfirmedChefEmail |
| `chef_dienst_geannuleerd` | voornaam, klant, datum | Hoi {voornaam}, de dienst bij {klant} op {datum} is helaas geannuleerd. Details in je portaal. — Chef & Serve | ShiftNewsEmail (shift cancelled) |
| `chef_beschikbaarheid_herinnering` | voornaam | Hoi {voornaam}, geef je je beschikbaarheid voor de komende weken even door in je Chef & Serve portaal? Dan kunnen we je inplannen. 👨‍🍳 | availability-reminder worker |
| `chef_uren_herinnering` | voornaam, klant | Hoi {voornaam}, je dienst bij {klant} zit erop! Vul je gewerkte uren even in je portaal in, dan verwerken we ze. — Chef & Serve | HoursReminderChefEmail |
| `chef_uren_ondertekend` | voornaam, klant | Goed nieuws {voornaam}: {klant} heeft je uren ondertekend. Wij controleren ze nu. — Chef & Serve | HoursSignedChefEmail |
| `chef_uren_goedgekeurd` | voornaam | Top {voornaam}, je uren zijn goedgekeurd. In je portaal zie je hoe je betaald wordt. 🎉 — Chef & Serve | HoursApprovedChefEmail |
| `chef_uren_teruggezet` | voornaam | Hoi {voornaam}, we hebben je uren teruggezet voor een correctie. Pas ze even aan in je portaal. — Chef & Serve | HoursRejectedByAdminEmail |
| `chef_uren_afgekeurd` | voornaam, klant | Hoi {voornaam}, {klant} heeft je ingevulde uren afgekeurd. Bekijk en corrigeer ze in je portaal. — Chef & Serve | HoursRejectedByKlantChefEmail |
| `chef_weekplanning` | voornaam, week | Hoi {voornaam}, je diensten voor {week} staan klaar. Laat in je Chef & Serve portaal weten of je kunt. 📅 | ChefWeekPlanningEmail |
| `chef_gegevens_aanvullen` | voornaam | Hoi {voornaam}, er ontbreken nog wat gegevens in je profiel. Vul ze aan in je portaal zodat we je kunnen inplannen en uitbetalen. — Chef & Serve | ProfileDataRequestEmail |
| `chef_portaal_uitnodiging` | voornaam | Welkom bij Chef & Serve, {voornaam}! Je toegang tot het medewerker-portaal staat klaar — open de link om in te loggen. 👨‍🍳 | PortalInviteEmail (chef) |

## 2. Klant-facing (sent to the klant contact's WhatsApp)

| Template name | Params | Body (NL) | Same moment as |
|---|---|---|---|
| `klant_chef_voorgesteld` | contact, rol, datum | Hallo {contact}, we hebben een chef voorgesteld voor de {rol} op {datum}. Bekijk 'm in je Chef & Serve portaal. | ChefProposedKlantEmail |
| `klant_dienst_bevestigd` | contact, chef, datum | Hallo {contact}, {chef} is bevestigd voor je dienst op {datum}. Tot dan! — Chef & Serve | ShiftConfirmedClientEmail |
| `klant_uren_tekenen` | contact, chef | Hallo {contact}, de uren van {chef} staan klaar om te bevestigen in je Chef & Serve portaal. Even tekenen en we ronden af. Bedankt! | HoursSubmittedKlantEmail + HoursReminderKlantEmail |
| `klant_uren_afgerond` | contact, chef, datum | Hallo {contact}, de uren van {chef} op {datum} zijn afgerond. Je hoeft nu niets te doen. Bedankt! — Chef & Serve | HoursApprovedKlantEmail |
| `klant_feedback_gevraagd` | contact, chef | Hallo {contact}, hoe was {chef}? Geef even je feedback in je Chef & Serve portaal — dat helpt ons de juiste match te maken. | RatingPendingKlantEmail |
| `klant_weekplanning` | contact, week | Hallo {contact}, voor {week} hebben we chefs voorgesteld. Bekijk ze in je Chef & Serve portaal. 📅 | KlantWeekPlanningEmail |
| `klant_wijziging_uitkomst` | contact, uitkomst | Hallo {contact}, je wijzigingsverzoek is {uitkomst}. Details in je Chef & Serve portaal. | ClientChangeRequestOutcomeKlantEmail |
| `klant_portaal_uitnodiging` | contact | Welkom bij Chef & Serve, {contact}! Je toegang tot het klant-portaal staat klaar — open de link om in te loggen. | PortalInviteEmail (klant) |

## 3. Intern (alerts to the office's WhatsApp)

| Template name | Params | Body (NL) | Same moment as |
|---|---|---|---|
| `intern_uren_niet_gevuld` | chef, klant | ⚠️ Let op: {chef} heeft de uren voor de dienst bij {klant} nog niet ingevuld. | hours-reminders worker, the message to the office |
| `intern_uren_keuren` | chef, klant | Uren om te keuren: {klant} heeft de uren van {chef} ondertekend. Bekijk ze in het admin-portaal. | HoursSignedAdminEmail |
| `intern_chef_annulering` | chef, klant, datum | ⚠️ Let op: {chef} heeft geannuleerd bij {klant} op {datum}. Actie nodig. | ShiftCancelledByChefAdminEmail |
| `intern_nieuwe_chef` | naam | 🍳 Nieuwe chef-aanmelding: {naam}. Bekijk in het admin-portaal. | "Nieuwe chef-aanmelding" |
| `intern_nieuwe_klant` | bedrijf | 🏨 Nieuwe klant-aanvraag: {bedrijf}. Bekijk in het admin-portaal. | "Nieuwe klant-aanvraag" |
| `intern_contact` | naam | ✉️ Nieuw bericht via de site van {naam}. Bekijk in het admin-portaal. | Contact-form email |
| `intern_wijzigingsverzoek` | wie, veld | Wijzigingsverzoek van {wie} voor {veld}. Bekijk in het admin-portaal. | The mail about a change to the data of a chef or a klant |

---

## Email-only — do NOT create WhatsApp templates for these

| Email | Why it stays email |
|---|---|
| `MagicLinkEmail`, `RecoveryEmail` | **Login / 2FA links.** Never send auth links over WhatsApp (security). If you ever want WhatsApp login codes, that's a Meta **AUTHENTICATION**-category template — a separate, stricter flow. |
| `BillingEmailChangedKlantEmail` | Confirmation of a billing-email change, sent **to the OLD address on purpose** as a security tripwire. Email only. |
| `PrivacyRequestReceivedAdminEmail`, `PrivacyRequestOutcomeEmail`, `PrivacyRequestExtensionEmail` | **AVG legal records** (art. 12 timelines) — keep the formal outcome on email for the paper trail. (An optional WhatsApp "we've received your request" nudge is fine, but the formal answer = email.) |

---

## Wiring

- `notifyUser({ …, whatsapp: { template, params } })` in `src/lib/integrations/notifications.ts` puts the message in
  the outbox, next to the bell. `/api/cron/deliver-push` sends it (`src/lib/integrations/whatsapp.ts`), to the
  phone number of the **chef**. There is no delivery to a client or to the office yet.
- The app sends one of these templates: `chef_nieuwe_dienst`, when a chef is asked for a shift
  (`sendProposalNotifications()` in `src/lib/domain/matching.ts`).
- Nothing leaves without `CHEF_WHATSAPP_ENABLED`, `SENT_DM_API_KEY` and WhatsApp switched on for that chef.
- To connect another chef template: get it approved under the same name, then pass it to `notifyUser()` at that moment.
