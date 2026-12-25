# Chef & Serve — E-mailtemplates (copywriter-gids)

> De transactionele e-mails met een eigen template: wat ze zijn, wanneer
> ze afgaan, naar wie, en de exacte tekst. Bedoeld zodat copywriters de teksten
> kunnen nalezen en aanscherpen.

## Zo bekijk je hoe een mail eruitziet

Van elke template met een link *Preview* hieronder staat een voorbeeld klaar als los HTML-bestand. Open in je browser:

- **`previews/emails/index.html`** — overzicht, klik door naar elke mail.
- **`previews/emails/<Naam>.html`** — één specifieke mail. Alleen de regel met telefoon en mailadres van kantoor,
  die het systeem onder elke mail zet, staat er niet in.

Na het aanpassen van een tekst regenereer je de previews met:

```bash
npx tsx scripts/render-emails.mts
```

(De previews gebruiken nep-voorbeelddata — echte namen/bedragen vult het systeem live in. Is een template veranderd en het voorbeeld nog niet opnieuw gemaakt, dan geldt het bronbestand.)

---

## Hoe onze e-mails werken (lees dit eerst)

1. **Eén huisstijl-omslag.** Iedere mail zit in `src/emails/_layout.tsx`: de bordeauxrode
   **Chef & Serve**-kop, een witte kaart met de inhoud, en een footer. Tekststijlen
   (kop, alinea, knop, detailregel) staan gedeeld in `styles` — niet per mail aanpassen.
2. **De tekst staat in `src/emails/<Naam>.tsx`.** Dat is wat je als copywriter bewerkt:
   de zinnen tussen de bouwblokken. **Structuur en variabelen niet wijzigen.**
3. **Variabelen (props)** zijn de gegevens die het systeem invult, bv. `{chefName}`,
   `{shiftWhen}`, `{companyName}`. Laat ze staan; verwijderen/hernoemen breekt de mail.
4. **Het onderwerp (subject) staat NIET in de template** maar in de code die de mail
   verstuurt (de "trigger"-functie hieronder). Onderwerp wijzigen = code-wijziging →
   geef het door aan een developer. De template bepaalt alleen de **inhoud**.
5. **Verzenden + tracking** loopt altijd via `sendEmail()` + `recordEmailMessage()`
   (bezorging/bounces worden gelogd). Daar hoef je niets mee.
6. **Klant-ontvangers** worden bepaald via `recipientsForClient(klant, gebeurtenis)` —
   per klant instelbaar welk contact welke mail krijgt, nooit een hard adres.
   (Uitzondering: de facturatie-wijziging gaat bewust naar het **oude** adres.)
7. **Toon & AVG-regels** (huisregels):
   - Gewoon, vriendelijk Nederlands. Geen jargon, geen ruwe statuscodes.
   - Bij ratings altijd **"feedback"**, nooit "review" of "beoordeling".
   - Chef-instructies komen alleen uit **chef-zichtbare** velden, nooit interne notities.
   - Elke statusmail eindigt met een duidelijke **vervolgstap** ("wat gebeurt er nu?").
   - Beloof geen termijn, bedrag of vervanger. Wat wel gezegd mag worden (over betalen, factureren,
     annuleren, vervanging) staat in `src/lib/company-rules.ts`.
   - Datums en tijden zijn Nederlandse tijd. De code vult ze in, ook in het onderwerp.

---

## De e-mails

Per mail: **wanneer** hij afgaat (+ de functie die hem stuurt), **naar wie**, een
**voorbeeld-onderwerp**, de **variabelen** die erin voorkomen, en links naar de
**preview** + het **bronbestand**.

### 👨‍🍳 Naar de chef

#### ShiftProposedEmail
- **Wat:** Aanbieding dat we de chef voor een shift hebben voorgesteld — met klant, rol, tijd, locatie, tarief, notitie en tot wanneer hij kan antwoorden, plus een knop om te accepteren/afwijzen.
- **Wanneer:** Kantoor stelt een chef voor, ook als een verlopen voorstel opnieuw uitgaat — `sendProposalNotifications()` in `src/lib/domain/matching.ts`.
- **Naar:** `chef.email` · **Onderwerp:** *Nieuwe shift bij Hotel Voorbeeld — Souschef*
- **Variabelen:** chefName, clientName, shiftWhen, shiftRole, shiftCity, shiftRateEur, shiftNotes, answerBefore, placementUrl
- [Preview](../previews/emails/ShiftProposedEmail.html) · [Bron](../src/emails/ShiftProposedEmail.tsx)

#### ShiftConfirmedChefEmail
- **Wat:** Bevestiging dat de shift definitief is ingepland — klant, rol, tijd, locatie, contactpersoon + instructie bij verhindering.
- **Wanneer:** Kantoor bevestigt een plaatsing — `sendChefConfirmation()` in `src/lib/domain/placement-confirmation.ts`. Neemt een chef zelf een spoeddienst aan, dan krijgt hij alleen een bericht in de app.
- **Naar:** `chef.email` · **Onderwerp:** *Shift bevestigd: Souschef bij Hotel Voorbeeld*
- **Variabelen:** chefName, clientName, shiftWhen, shiftLocation, shiftRole, clientContactName, clientContactPhone, placementUrl
- [Preview](../previews/emails/ShiftConfirmedChefEmail.html) · [Bron](../src/emails/ShiftConfirmedChefEmail.tsx)

#### ChefWeekPlanningEmail
- **Wat:** Wekelijkse planning na publicatie van een week — één mail met alle diensten (adres, contactpersoon, telefoon, details) + een `.ics`-agendabijlage.
- **Wanneer:** Planner publiceert een week — `publishDraftsForPeriod()` in `src/lib/domain/roster-publish.ts`.
- **Naar:** `chef.email` · **Onderwerp:** *Laat weten of je kunt: je diensten voor week van 15 juni*
- **Variabelen:** chefName, weekLabel, shifts[] (when, klant, role, location, contactName, contactPhone, details), portalUrl
- [Preview](../previews/emails/ChefWeekPlanningEmail.html) · [Bron](../src/emails/ChefWeekPlanningEmail.tsx)

#### HoursReminderChefEmail
- **Wat:** Herinnering om uren in te dienen na een afgeronde dienst (fase 24u/72u).
- **Wanneer:** Kantoor laat de assistent een chef herinneren — `sendHoursReminder()` in `src/lib/ai/actions/send-hours-reminder.ts`. De automatische herinnering heeft een eigen tekst, in `workers/hours-reminders.ts`.
- **Naar:** `chef.email` · **Onderwerp:** *Herinnering: vul je uren in*
- **Variabelen:** recipientName, clientName, shiftDate, stage ("24h"/"72h"), submitUrl
- [Preview](../previews/emails/HoursReminderChefEmail.html) · [Bron](../src/emails/HoursReminderChefEmail.tsx)

#### HoursSignedChefEmail
- **Wat:** Info dat de klant de uren heeft ondertekend; geen actie nodig.
- **Wanneer:** Klant ondertekent uren — sign-action in `src/app/(client)/client/shifts/[shiftId]/hours/page.tsx`.
- **Naar:** `chef.email` · **Onderwerp:** *Je uren zijn ondertekend door Hotel Voorbeeld*
- **Variabelen:** recipientName, clientName, shiftDate, workedHoursLabel, expectedAmountEur
- [Preview](../previews/emails/HoursSignedChefEmail.html) · [Bron](../src/emails/HoursSignedChefEmail.tsx)

#### HoursApprovedChefEmail
- **Wat:** Uren definitief goedgekeurd, met de vergoeding (en apart de toeslagen, als die er zijn) en hoe de chef betaald wordt: via de loonrun, met een eigen factuur, of allebei als hij op beide manieren werkt.
- **Wanneer:** Kantoor keurt uren goed — `approveHoursRow()` in `src/lib/domain/hours.ts`.
- **Naar:** `chef.email` · **Onderwerp:** *Uren goedgekeurd — wordt uitbetaald*, *Uren goedgekeurd: stuur je factuur* of alleen *Uren goedgekeurd* (werkt op beide manieren)
- **Variabelen:** recipientName, clientName, shiftDate, workedHoursLabel, expectedAmountEur (toeslagen inbegrepen), surcharges[] (label, amountEur), nextStep (uit `chefPaymentStep()` in `src/lib/hours-labels.ts`)
- [Preview](../previews/emails/HoursApprovedChefEmail.html) · [Bron](../src/emails/HoursApprovedChefEmail.tsx)

#### HoursRejectedByKlantChefEmail
- **Wat:** De klant gaf de ingediende uren terug, met de opmerking erbij zodat de chef corrigeert.
- **Wanneer:** Klant keurt uren af — reject-action in `src/app/(client)/client/shifts/[shiftId]/hours/page.tsx`.
- **Naar:** `chef.email` · **Onderwerp:** *Uren-correctie nodig — Hotel Voorbeeld*
- **Variabelen:** recipientName, clientName, shiftDate, klantNote, editUrl
- [Preview](../previews/emails/HoursRejectedByKlantChefEmail.html) · [Bron](../src/emails/HoursRejectedByKlantChefEmail.tsx)

#### ProfileDataRequestEmail
- **Wat:** Verzoek aan een chef om ontbrekende gegevens aan te vullen op zijn eigen pagina, achter de inlog. Noemt alleen het soort gegevens en vraagt niets per mail.
- **Wanneer:** Kantoor vraagt ontbrekende gegevens op, bij een chef die kan inloggen — `createProfileDataRequest()` in `src/lib/domain/profile-data-requests.ts`.
- **Naar:** `chef.email` · **Onderwerp:** *Vul je gegevens aan — Chef & Serve*
- **Variabelen:** chefName, missingLabels[], pageUrl
- [Preview](../previews/emails/ProfileDataRequestEmail.html) · [Bron](../src/emails/ProfileDataRequestEmail.tsx)

#### DocumentRefusedEmail
- **Wat:** Kantoor kan een document niet goedkeuren: het soort document, de reden, en een knop naar Mijn documenten om een nieuw exemplaar klaar te zetten. Noemt nooit de bestandsnaam.
- **Wanneer:** Kantoor keurt een document af, met `DOCUMENT_CHEF_MESSAGES_ENABLED` en bij een chef die kan inloggen — `refuseDocument` op de chefpagina, `src/lib/domain/chef-documents.ts`.
- **Naar:** `chef.email` · **Onderwerp:** *Een document is niet goedgekeurd — Chef & Serve*
- **Variabelen:** chefName, kind, reason, pageUrl
- [Bron](../src/emails/DocumentRefusedEmail.tsx)

#### ShiftNewsEmail
- **Wat:** Kort bericht over één dienst. **Eén template voor chef en klant.** De titel, de regels en de knop staan niet in de template maar in de tabel `TEXT` in `src/lib/domain/shift-news.tsx`; daar staan ook de bel en het onderwerp.
- **Wanneer:** `tellShiftNews()` in dat bestand, als kantoor iets aan een dienst verandert.
- **Naar de chef** (`chef.email`). De mail over een geannuleerde dienst gaat altijd, de andere met `SHIFT_NEWS_CHEF_ENABLED`:

  | Moment | Voorbeeld-onderwerp |
  |---|---|
  | Dienst geannuleerd, chef had ja gezegd | *Shift geannuleerd: Souschef bij Hotel Voorbeeld* |
  | Dienst geannuleerd, chef was gevraagd | *Deze dienst gaat niet door: Souschef bij Hotel Voorbeeld* |
  | Kantoor haalt de chef van de dienst (niet na een no-show) | *Je staat niet meer op deze dienst: Souschef bij Hotel Voorbeeld* |
  | Kantoor trekt een open voorstel in | *Voorstel vervallen: Souschef bij Hotel Voorbeeld* |
  | Dienst gewijzigd, voorstel staat nog open | *Voorstel gewijzigd: Souschef bij Hotel Voorbeeld* |
  | Dienst gewijzigd zoals besproken | *Je dienst is gewijzigd: Souschef bij Hotel Voorbeeld* |
  | Dienst gewijzigd, chef moet opnieuw ja zeggen | *Dienst gewijzigd, kun je nog? Souschef bij Hotel Voorbeeld* |

- **Naar de klant** (`recipientsForClient(klant, 'generic')`), met `SHIFT_NEWS_CLIENT_ENABLED`:

  | Moment | Voorbeeld-onderwerp |
  |---|---|
  | Een chef valt uit; nooit waarom | *Chef niet meer beschikbaar: maandag 15 juni 2026, 18:00–23:00* |
  | Kantoor annuleert de dienst | *Uw dienst gaat niet door: Souschef, maandag 15 juni 2026, 18:00–23:00* |
  | Kantoor wijzigt de dienst zonder verzoek van de klant | *Uw dienst is gewijzigd: Souschef, maandag 15 juni 2026, 18:00–23:00* |
  | Kantoor schrijft een bericht bij de dienst | *Bericht over uw dienst op maandag 15 juni 2026, 18:00–23:00* |

- **Variabelen:** title, greeting, lines[], button (label, href)
- [Bron](../src/emails/ShiftNewsEmail.tsx)

### 🏨 Naar de klant

Ook naar de klant: `ShiftNewsEmail`, hierboven bij de chef, en `HoursRejectedByAdminEmail`, hieronder bij kantoor.

#### ChefProposedKlantEmail
- **Wat:** Melding dat we een chef hebben voorgesteld; klant kan reageren met een opmerking (geen vetorecht).
- **Wanneer:** Kantoor stelt een chef voor — `sendProposalNotifications()` in `src/lib/domain/matching.ts`.
- **Naar:** `recipientsForClient(klant, 'chef_proposed')` · **Onderwerp:** *Voorgestelde chef voor Souschef — maandag 15 juni 2026, 18:00–23:00*
- **Variabelen:** contactName, companyName, chefName, chefVakniveau, chefYears, shiftWhen, shiftRole, hubUrl
- [Preview](../previews/emails/ChefProposedKlantEmail.html) · [Bron](../src/emails/ChefProposedKlantEmail.tsx)

#### ShiftConfirmedClientEmail
- **Wat:** Bevestiging dat de chef definitief is ingepland, met vakniveau + ervaring. Met `CLIENT_TERMS_ENABLED` ook het afgesproken tarief, de versie van de voorwaarden met een link en de regel over annuleren; met `WAADI_NOTICE_ENABLED` de mededeling over uitlenen, bij een chef die wordt uitgeleend. Nooit het tarief van de chef.
- **Wanneer:** Kantoor bevestigt een plaatsing of stuurt de bevestiging opnieuw, of een chef neemt een spoeddienst aan — `sendClientConfirmation()` in `src/lib/domain/placement-confirmation.ts`.
- **Naar:** `recipientsForClient(klant, 'shift_confirmed')` · **Onderwerp:** *Chef bevestigd voor Hotel Voorbeeld — Souschef*
- **Variabelen:** clientContactName, companyName, chefName, chefVakniveau, chefYears, shiftWhen, shiftLocation, shiftRole, hubUrl; achter de schakelaars rateText, termsVersion, termsUrl, lendingNotice
- [Preview](../previews/emails/ShiftConfirmedClientEmail.html) · [Bron](../src/emails/ShiftConfirmedClientEmail.tsx)

#### KlantWeekPlanningEmail
- **Wat:** Na publicatie van een week: de diensten met de chefs die we voorstellen + `.ics`-bijlage. Nog niets staat vast; dat zegt de mail ook. Voor vragen staat het nummer van kantoor erin, nooit dat van een chef. (AVG: alleen klant-veilige velden.)
- **Wanneer:** Planner publiceert een week — `publishDraftsForPeriod()` in `src/lib/domain/roster-publish.ts`.
- **Naar:** `recipientsForClient(klant, 'chef_proposed')` · **Onderwerp:** *Voorgestelde chefs voor week van 15 juni*
- **Variabelen:** contactName, companyName, weekLabel, shifts[] (when, role, chefName), officePhone, hubUrl
- [Preview](../previews/emails/KlantWeekPlanningEmail.html) · [Bron](../src/emails/KlantWeekPlanningEmail.tsx)

#### ShiftCancelledByChefClientEmail
- **Wat:** Een chef is verhinderd voor een dienst: over hoeveel uur die begint en wat we over vervanging zeggen (`COMPANY_RULES.replacement` in `src/lib/company-rules.ts`). De reden staat er niet in; die is tussen de chef en kantoor.
- **Wanneer:** Chef annuleert — `cancelPlacementByChef()` in `src/lib/domain/chef-response.ts`; onderwerp en verzending in `src/lib/domain/shift-news.tsx`.
- **Naar:** `recipientsForClient(klant, 'generic')` · **Onderwerp:** *Chef verhinderd: maandag 15 juni, 18:00–23:00*
- **Variabelen:** clientContactName, companyName, chefName, shiftWhen, hoursUntilShift, hubUrl
- [Preview](../previews/emails/ShiftCancelledByChefClientEmail.html) · [Bron](../src/emails/ShiftCancelledByChefClientEmail.tsx)

#### HoursSubmittedKlantEmail
- **Wat:** Een chef diende uren in — geplande vs. ingevulde tijden; klant kan akkoord/afkeuren.
- **Wanneer:** Chef dient uren in, of kantoor wijzigt uren die de klant al had ondertekend — `announceHoursToSign()` in `src/lib/domain/hours.ts`.
- **Naar:** `recipientsForClient(klant, 'hours_ready_to_sign')` · **Onderwerp:** *Uren te ondertekenen — Chef Voorbeeld op maandag 15 juni*
- **Variabelen:** recipientName, chefName, shiftDate, scheduledStart/End, actualStart/End, breakMinutes, workedHoursLabel, amountExVatEur (klantprijs), signUrl
- [Preview](../previews/emails/HoursSubmittedKlantEmail.html) · [Bron](../src/emails/HoursSubmittedKlantEmail.tsx)

#### HoursReminderKlantEmail
- **Wat:** Herinnering om de uren van de chef te ondertekenen.
- **Wanneer:** Kantoor laat de assistent een klant herinneren — `sendHoursReminder()` in `src/lib/ai/actions/send-hours-reminder.ts`. De automatische herinnering heeft een eigen tekst, in `workers/hours-reminders.ts`.
- **Naar:** `recipientsForClient(klant, 'hours_ready_to_sign')` · **Onderwerp:** *Herinnering: keur de uren goed*
- **Variabelen:** recipientName, chefName, shiftDate, signUrl
- [Preview](../previews/emails/HoursReminderKlantEmail.html) · [Bron](../src/emails/HoursReminderKlantEmail.tsx)

#### HoursApprovedKlantEmail
- **Wat:** Uren afgerond, met het bedrag exclusief btw en apart de toeslagen, als die er zijn. We factureren de goedgekeurde uren; wanneer, belooft de mail niet.
- **Wanneer:** Kantoor keurt uren goed — `approveHoursRow()` in `src/lib/domain/hours.ts`.
- **Naar:** `recipientsForClient(klant, 'hours_approved')` · **Onderwerp:** *Uren afgerond voor maandag 15 juni*
- **Variabelen:** recipientName, chefName, shiftDate, workedHoursLabel, amountExVatEur (toeslagen inbegrepen), surcharges[] (label, amountEur)
- [Preview](../previews/emails/HoursApprovedKlantEmail.html) · [Bron](../src/emails/HoursApprovedKlantEmail.tsx)

#### RatingPendingKlantEmail
- **Wat:** Uitnodiging om feedback over de chef te geven (bewust "feedback", alleen intern zichtbaar).
- **Wanneer:** Kantoor keurt uren goed — `approveHoursRow()` in `src/lib/domain/hours.ts`.
- **Naar:** `recipientsForClient(klant, 'rating_pending')` · **Onderwerp:** *Geef feedback over Chef Voorbeeld*
- **Variabelen:** companyName, chefName, shiftDate, rateUrl
- [Preview](../previews/emails/RatingPendingKlantEmail.html) · [Bron](../src/emails/RatingPendingKlantEmail.tsx)

#### InvoiceKlantEmail
- **Wat:** De factuur, met de factuur zelf als PDF erbij: regels, btw per tarief, totaal, vervaldatum, onze gegevens en het rekeningnummer, en een knop naar de factuur in het portaal. Ook voor een creditfactuur. Elk bedrag en elke tekst van de factuur komt uit `invoiceView()` in `src/lib/invoice-view.ts`, net als op de pagina en de PDF; in de template staan alleen de zinnen eromheen.
- **Wanneer:** Kantoor verstuurt een factuur — `sendInvoice()` in `src/lib/domain/invoice-issue.ts`. De factuur krijgt eerst haar nummer; de mail wordt gemaakt van wat dan vaststaat.
- **Naar:** `recipientsForClient(klant, 'invoice_sent')` · **Onderwerp:** *Factuur 2026-0001 — te voldoen vóór 22 juni 2026*, met *, ordernummer …* achter het nummer als de klant er een heeft, of *Creditfactuur 2026-0002*
- **Variabelen:** view (de hele factuur, uit `invoiceView()`), invoiceUrl
- [Preview](../previews/emails/InvoiceKlantEmail.html) · [Bron](../src/emails/InvoiceKlantEmail.tsx)

#### ClientChangeRequestOutcomeKlantEmail
- **Wat:** Uitkomst van een wijzigings-/annuleringsverzoek van de klant: doorgevoerd of niet doorgevoerd. Bij een wijziging staat erin wat er anders is, oud en nieuw. Nooit een tarief.
- **Wanneer:** Kantoor beslist over een annulering of wijst een verzoek af — `decideShiftChangeRequest()` in `src/lib/domain/shift-change-requests.tsx`. Een wijziging is doorgevoerd als kantoor de dienst bij het verzoek opslaat.
- **Naar:** `recipientsForClient(klant, 'client_shift_change_requested')` · **Onderwerp:** *Annulering doorgevoerd*
- **Variabelen:** contactName, companyName, kind, outcome, shiftWhen, shiftRole, changes[], decisionNotes, shiftUrl
- [Preview](../previews/emails/ClientChangeRequestOutcomeKlantEmail.html) · [Bron](../src/emails/ClientChangeRequestOutcomeKlantEmail.tsx)

#### BillingEmailChangedKlantEmail
- **Wat:** Beveiligingsmelding naar het **oude** facturatie-adres bij een adreswijziging (binnen 7 dagen terug te draaien).
- **Wanneer:** Klant past billingEmail aan — save-action in `src/app/(client)/client/profile/page.tsx`.
- **Naar:** het **oude** billing-adres rechtstreeks · **Onderwerp:** *Facturatie-e-mail gewijzigd — Hotel Voorbeeld*
- **Variabelen:** companyName, oldEmail, newEmail
- [Preview](../previews/emails/BillingEmailChangedKlantEmail.html) · [Bron](../src/emails/BillingEmailChangedKlantEmail.tsx)

### 🛠️ Naar kantoor (admin/owner)

#### HoursSignedAdminEmail
- **Wat:** Klant ondertekende uren; toont chef-kosten, klant-omzet en tariefmarge + vraagt finale goedkeuring.
- **Wanneer:** Klant ondertekent uren — sign-action in `src/app/(client)/client/shifts/[shiftId]/hours/page.tsx`.
- **Naar:** `recipientsFor('hours_signed')` · **Onderwerp:** *Uren goedgekeurd door Hotel Voorbeeld — keuren?*
- **Variabelen:** chefName, clientName, shiftDate, workedHoursLabel, chefAmountEur, clientAmountEur, marginEur, approveUrl
- [Preview](../previews/emails/HoursSignedAdminEmail.html) · [Bron](../src/emails/HoursSignedAdminEmail.tsx)

#### ClientChangeRequestAdminEmail
- **Wat:** Interne melding dat een klant een wijzigings-/annuleringsverzoek heeft ingediend. Bij een annulering met `CLIENT_CANCEL_FEE_ENABLED` ook de kosten die de klant heeft gezien.
- **Wanneer:** `createShiftChangeRequest()` in `src/lib/domain/shift-change-requests.tsx`.
- **Naar:** `recipientsFor('client_portal_request')` · **Onderwerp:** *Annuleringsverzoek van Hotel Voorbeeld*
- **Variabelen:** companyName, kind, shiftWhen, shiftRole, reason, shownCost, adminUrl
- [Preview](../previews/emails/ClientChangeRequestAdminEmail.html) · [Bron](../src/emails/ClientChangeRequestAdminEmail.tsx)

#### ShiftCancelledByChefAdminEmail
- **Wat:** Een chef zegt een dienst af: de reden, over hoeveel tijd de dienst begint, of hij weer openstaat en of de klant het al weet.
- **Wanneer:** Chef annuleert — `cancelPlacementByChef()` in `src/lib/domain/chef-response.ts`; onderwerp en verzending in `src/lib/domain/shift-news.tsx`.
- **Naar:** `recipientsFor('chef_submission_received')` · **Onderwerp:** *Chef Voorbeeld annuleert bij Hotel Voorbeeld (maandag 15 juni, 18:00–23:00)*, met *SPOED:* ervoor als de dienst binnen een dag begint
- **Variabelen:** chefName, clientName, shiftWhen, shiftRole, untilStart, reason, isOpen, clientMailed, shiftUrl
- [Bron](../src/emails/ShiftCancelledByChefAdminEmail.tsx)

#### HoursRejectedByAdminEmail
- **Wat:** We zetten al-ondertekende uren terug. **Eén template, twee ontvangers**: de chef (met aanpas-knop) en de klant (ter info) — geschakeld via `recipientRole`.
- **Wanneer:** Kantoor zet uren terug — `rejectHoursRow()` in `src/lib/domain/hours.ts` (twee mails).
- **Naar:** `chef.email` en `recipientsForClient(klant, 'hours_admin_rejected')` · **Onderwerp:** *Chef & Serve heeft je uren teruggezet* (chef) of *Uren-correctie voor Chef Voorbeeld op maandag 15 juni* (klant)
- **Variabelen:** recipientName, recipientRole ("chef"/"klant"), chefName, clientName, shiftDate, adminNote, editUrl
- [Preview](../previews/emails/HoursRejectedByAdminEmail.html) · [Bron](../src/emails/HoursRejectedByAdminEmail.tsx)

#### OwnerMessageEmail
- **Wat:** Omslag voor een vrije tekst, weergegeven als alinea's. De tekst zelf staat niet in de template.
- **Wanneer:** De bevestiging aan wie op de site personeel aanvraagt of zich aanmeldt (`src/lib/domain/lead-mail.ts`), een mail via de assistent (`src/lib/ai/actions/send-owner-email.ts`), een groepsbericht aan chefs (`src/lib/domain/bulk-message.ts`), een betalingsherinnering (`src/app/api/cron/invoice-reminders/route.ts`), de dagstart (`src/app/api/cron/daily-briefing/route.ts`) en een storingsmelding (`src/lib/integrations/health-alerts.ts`).
- **Naar:** verschilt per gebruik · **Onderwerp:** komt mee met de tekst
- **Via de assistent:** de assistent schrijft onderwerp en tekst. Op de kaart in de chat kan degene die verstuurt beide nog aanpassen; pas na diens akkoord gaat de mail weg. De eigenaar krijgt een kopie, en antwoorden komen bij de eigenaar aan in plaats van bij kantoor.
- **Variabelen:** title, body
- [Preview](../previews/emails/OwnerMessageEmail.html) · [Bron](../src/emails/OwnerMessageEmail.tsx)

### 🔐 Inloggen, uitnodigen & privacy

#### MagicLinkEmail
- **Wat:** Inloglink zonder wachtwoord (15 min geldig, eenmalig).
- **Wanneer:** Iemand vraagt een inloglink aan — `sendLoginMail()` in `src/lib/login-mail.ts`.
- **Naar:** het ingevoerde e-mailadres · **Onderwerp:** *Je inloglink voor Chef & Serve*
- **Variabelen:** url, host, recipientEmail
- [Preview](../previews/emails/MagicLinkEmail.html) · [Bron](../src/emails/MagicLinkEmail.tsx)

#### PortalInviteEmail
- **Wat:** Welkomstmail bij toegang tot het portaal (chef/klant/medewerker, geschakeld via `recipientKind`).
- **Wanneer:** Gebruiker geactiveerd/uitgenodigd — `src/lib/domain/portal-invites.ts`.
- **Naar:** `user.email` · **Onderwerp:** *Welkom bij Chef & Serve — toegang tot je chefportaal*
- **Variabelen:** recipientName, recipientKind ("chef"/"client"/"internal"), loginUrl
- [Preview](../previews/emails/PortalInviteEmail.html) · [Bron](../src/emails/PortalInviteEmail.tsx)

#### RecoveryEmail
- **Wat:** Accountherstel voor interne medewerkers (wachtwoord óf 2FA), eenmalige link (15 min).
- **Wanneer:** `requestRecovery()` in `src/lib/domain/recovery.ts`.
- **Naar:** `user.email` · **Onderwerp:** *Herstel je wachtwoord voor Chef & Serve*
- **Variabelen:** recipientName, intent ("password"/"totp"), recoveryUrl
- [Preview](../previews/emails/RecoveryEmail.html) · [Bron](../src/emails/RecoveryEmail.tsx)

#### PrivacyRequestReceivedAdminEmail
- **Wat:** Interne melding dat een AVG-verzoek binnenkwam (type, kanaal, wettelijke deadline).
- **Wanneer:** `createPrivacyRequest()` in `src/lib/domain/privacy.ts`.
- **Naar:** `recipientsFor('privacy_request')` · **Onderwerp:** *Privacyverzoek (inzage) — Chef Voorbeeld* (tussen haakjes staat het soort verzoek)
- **Variabelen:** requesterLabel, type, channel, dueDate, adminUrl
- [Preview](../previews/emails/PrivacyRequestReceivedAdminEmail.html) · [Bron](../src/emails/PrivacyRequestReceivedAdminEmail.tsx)

#### PrivacyRequestExtensionEmail
- **Wat:** Melding aan de betrokkene dat de behandeltermijn wordt verlengd (AVG art. 12(3)).
- **Wanneer:** `extendSla()` in `src/lib/domain/privacy.ts`.
- **Naar:** de aanvrager · **Onderwerp:** *Verlenging behandeltermijn privacyverzoek*
- **Variabelen:** requesterName, newDueDate, reason
- [Preview](../previews/emails/PrivacyRequestExtensionEmail.html) · [Bron](../src/emails/PrivacyRequestExtensionEmail.tsx)

#### PrivacyRequestOutcomeEmail
- **Wat:** Eindbericht over de uitkomst van een privacyverzoek (afgehandeld/deels/afgewezen) + uitleg over wat bewaard blijft. In de u-vorm.
- **Wanneer:** `decidePrivacyRequest()` en `applyCorrection()` in `src/lib/domain/privacy.ts`. Niet na het wissen van iemands gegevens: dan gaat er geen mail uit.
- **Naar:** de aanvrager · **Onderwerp:** *Privacyverzoek (inzage) — uitkomst*
- **Variabelen:** requesterName, type, outcome, decisionNotes, retainedExplanation
- [Preview](../previews/emails/PrivacyRequestOutcomeEmail.html) · [Bron](../src/emails/PrivacyRequestOutcomeEmail.tsx)

---

## Waar de voorbeelden vandaan komen

Het script maakt de voorbeelden uit **`previews/emails/_inventory.json`**: per template de voorbeeldgegevens en
een voorbeeld-onderwerp. Dat bestand wordt met de hand bijgehouden. Zet een nieuwe template erin, anders krijgt hij
geen voorbeeld, en pas de voorbeeldgegevens aan als de variabelen van een template veranderen. Wijkt een onderwerp
daar af van deze gids, dan geldt deze gids.

Wie super_admin is, ziet een deel van de mails ook in het portaal, op `/admin/system/emails`. De bevestiging aan de
klant staat er twee keer: zoals hij nu is, en met de teksten achter `CLIENT_TERMS_ENABLED` en `WAADI_NOTICE_ENABLED`.
De voorbeeldgegevens daarvoor staan in `src/app/(admin)/admin/system/emails/_samples.ts`.
