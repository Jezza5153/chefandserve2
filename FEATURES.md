# FEATURES.md — wat dit systeem kan

> **Voor Maarten.** Elk ding dat het systeem kan, met wat het voor je doet en of het aan staat.
> Zoek op wat je wilt bereiken ("ik wil …"), niet op waar het in de code staat.

**This file owns:** the capability list — what exists and whether it is on.
**It does not own:** how the AI works (→ [AI.md](AI.md)) · the state of prod and which flags are
on (→ [MEMORY.md](MEMORY.md)) · counts (→ [docs/STATE.generated.md](docs/STATE.generated.md)) ·
step-by-step flows (→ [WORKFLOW.md](WORKFLOW.md)) · metric definitions (→ [docs/METRICS.md](docs/METRICS.md)).

Status: 🟢 live · 🟡 live achter een vlag · 🟠 half af · ⚫ uit (code bestaat, staat niet aan) · ⚪ ongebruikt.
**Whether a flag is actually on in production is stated in MEMORY.md, never here.**

---

## Gebouwd maar nog niet klaar

Twee lijsten. In de eerste staat werk dat al bestaat, maar waar nog een stuk aan ontbreekt. In de
tweede staat werk met een schakelaar: de code is er, en iemand moet besluiten of het aan mag.

### Half af: wat er nog ontbreekt

| Wat | Status | Wat er nog ontbreekt |
| --- | --- | --- |
| **Uitbetaling van chefs op de loonlijst** | 🟠 half af | Je zet de uren per periode klaar en downloadt ze als CSV. Er is nog geen koppeling met een loonpakket: wat er daarna mee gebeurt, doe je met de hand. |
| **Dispuut: was de chef er?** | 🟠 half af | De pagina werkt, maar geen enkele knop of link brengt je erheen. |
| **Privacyteksten voor chefs en klanten** | 🟠 half af | De teksten op de site zijn een concept en wachten op een jurist. |
| **WhatsApp-berichten** | 🟠 half af | Alleen het voorstel voor een nieuwe dienst is aangesloten, achter `CHEF_WHATSAPP_ENABLED`. |
| **Errors** | 🟠 half af | Geen paginering en geen knop om een fout als opgelost te markeren, terwijl het dashboard wel telt wat nog niet is opgelost. |
| **Outbox naar externe systemen** | 🟠 half af | Alleen interne gebeurtenissen, pushberichten en WhatsApp gaan erdoorheen. Een koppeling met een loon- of boekhoudpakket is er nog niet, dus daarvoor zet de app niets klaar. |
| **Signalering rond verjaardagen, ID en inactiviteit** | 🟠 half af | Regelmail gaat als platte tekst, zonder de opmaak van de andere mails. |
| **Omgevingsvariabelen valideren bij opstarten** | 🟠 half af | Een deel van de variabelen wordt buiten de controle om gelezen. |
| **Verificatie vóór elke PR** | 🟠 half af | Type-check, lint, tests en build draaien vanzelf bij elke PR. De losse smoke-scripts niet: die draai je zelf. |

### Achter een schakelaar

Of een schakelaar nu op productie aan staat, lees je in [MEMORY.md](MEMORY.md). Staat hij daar niet
bij, dan is de stand niet vastgelegd en moet iemand het nakijken.

| Wat | Schakelaar |
| --- | --- |
| **De assistent** | `AI_ENABLED` + `AI_AUDIENCE`: een lijst van owner, planner, chef en client. Niets ingevuld: alleen de eigenaar |
| **Onderdelen waarin de assistent zelf iets mag doen** | `AI_ACTS`: een lijst van planning, hours, money, chefs, clients en office. Niets ingevuld: in geen enkel onderdeel |
| **Met één klik voorstellen vanuit een lijst van de assistent** | `AI_SHORTLIST_ACTIONS_ENABLED` |
| **Gesprek→geheugen mijnen** | `AI_MEMORY_MINING_ENABLED` |
| **AI-waakhond** | `AI_WATCHDOG_ENABLED` |
| **Nachtelijk voorplannen (pre-plan)** | `AI_PREPLAN_ENABLED` |
| **CV → profielvoorstellen** | `CV_AI_PROFILING_ENABLED` |
| **Dagstart, uren-herinneringen en beschikbaarheids-herinnering** | knoppen op `/admin/business/instellingen` |
| **Herinneringsregels die je zelf instelt** | `REMINDERS_ENABLED` |
| **Herinnering vlak vóór een dienst** | `SHIFT_REMINDERS_ENABLED` (proef) + `SHIFT_REMINDERS_SEND` |
| **Verlopen voorstellen signaleren** | `OFFER_EXPIRY_SWEEP_ENABLED` (proef) + `OFFER_EXPIRY_SWEEP_SEND` |
| **Uitklok-overzicht** | `CLOCKOUT_DIGEST_ENABLED` |
| **Chef na de dienst meteen om de uren vragen** | `CLOCK_OUT_RECOVERY_ENABLED` |
| **Bericht als kantoor een chef van een dienst haalt** | Melding en push achter `REPLACEMENT_HANDOVER_ENABLED`, mail achter `SHIFT_NEWS_CHEF_ENABLED`, bericht aan de klant achter `SHIFT_NEWS_CLIENT_ENABLED` |
| **Chefs horen wat er aan hun dienst verandert, en worden opnieuw gevraagd** | `SHIFT_NEWS_CHEF_ENABLED` |
| **Klanten horen wat er aan hun dienst verandert** | `SHIFT_NEWS_CLIENT_ENABLED` |
| **Niet storen tijdens een dienst** | `DND_DURING_SHIFT_ENABLED` |
| **Onboarding-achtervolging** | `ONBOARDING_NUDGE_ENABLED` |
| **Nabellen na een lage beoordeling** | `RATING_FOLLOWUP_ENABLED` |
| **Pushberichten op de telefoon** | `WEB_PUSH_ENABLED` |
| **Groepsbericht aan chefs** | `BULK_MESSAGE_ENABLED` |
| **Meer chefs tegelijk uitnodigen voor het portaal** | `BULK_INVITE_ENABLED` |
| **Prikbord** | `BOARD_ENABLED` |
| **Open diensten en spoedclaim voor chefs** | `CHEF_OPEN_SHIFTS_ENABLED` · `EMERGENCY_CLAIM_ENABLED` |
| **Noodgevallen, statusknoppen en aankomstzekerheid** | `EMERGENCY_MODE_ENABLED` · `SHIFT_SIGNALS_ENABLED` · `ARRIVAL_TRUST_ENABLED` |
| **Blokkade bij het inplannen: chef niet inzetbaar, geblokkeerd door de klant, of te lang werk en te weinig rust** | `COMPLIANCE_HARDGATE_ENABLED` · `KLANT_BLACKLIST_GATE_ENABLED` · `WORKING_TIME_HARDGATE_ENABLED` |
| **Kopie van een ID telt pas na controle door kantoor** | `DOCUMENT_REVIEW_REQUIRED` |
| **Bericht aan de chef over een afgekeurd of verlopen document** | `DOCUMENT_CHEF_MESSAGES_ENABLED` |
| **Verfijning van de matching** | `MATCHING_PREFS_ENABLED` · `MATCHING_FAVORITES_ENABLED` · `MATCHING_MARGIN_GUARD_ENABLED` · `MATCHING_TAGS_ENABLED` · `MATCHING_RELIABILITY_ENABLED` |
| **48-uurs vooruitblik** | `KPI_FORECAST_ENABLED` |
| **Vaste vragen met het antwoord op de startpagina van chef en klant** | `PORTAL_QUESTIONS_ENABLED` |
| **Geld uitgelegd voor chefs** | `MONEY_EXPLAINER_ENABLED` |
| **Aanmaningen bij te late facturen** | `INVOICE_REMINDERS_ENABLED` (proef) + `INVOICE_REMINDERS_SEND` |
| **Tarief en voorwaarden in de bevestiging aan de klant** | `CLIENT_TERMS_ENABLED` |
| **Zin over ter beschikking gestelde chefs in die bevestiging en op de dienstpagina van de klant** | `WAADI_NOTICE_ENABLED` |
| **Klant ziet vooraf wat annuleren kost** | `CLIENT_CANCEL_FEE_ENABLED` |
| **Nieuw klantportaal: menu, pagina om uren te tekenen, meer velden bij een aanvraag** | `CLIENT_PORTAL_NEW_ENABLED` |
| **Pdf, openstaand bedrag en ordernummer van een factuur voor de klant** | `CLIENT_INVOICE_DETAILS_ENABLED` |
| **Nederlands en Engels in het chefportaal** | `I18N_ENABLED` |
| **Binnenkomende e-mail** | `RESEND_INBOUND_SECRET` |
| **Een geplakt bericht of een mail invullen als dienst** | `AI_READER_ENABLED` |
| **Alarm als een onderdeel stuk is of te laat** | `HEALTH_ALERTS_ENABLED` |
| **Nachtelijke reservekopie van de database** | `BACKUP_ENABLED` |
| **Bewaartermijn-opruiming (AVG)** | `RETENTION_ENABLED` · `RETENTION_DRY_RUN` |
| **Toestemmingsvenster in de portalen verplicht maken** | `AVG_CONSENT_ENFORCED` |

---

## Inhoud

- [Gebouwd maar nog niet klaar](#gebouwd-maar-nog-niet-klaar)
- [Voor Maarten — het kantoor](#voor-maarten--het-kantoor)
- [Voor Maarten — de cijfers](#voor-maarten--de-cijfers)
- [Voor de chef](#voor-de-chef)
- [Voor de klant (hotel)](#voor-de-klant-hotel)
- [De openbare website](#de-openbare-website)
- [Wat het systeem zelf doet](#wat-het-systeem-zelf-doet)
- [De machinekamer](#de-machinekamer)

---

## Voor Maarten — het kantoor

#### Vandaag-agenda + Belofte vastleggen 🟢 live
*ik wil dat wat ik toezeg niet alleen in mijn hoofd bestaat*
Dashboard-kaart met de agenda van vandaag (intakes, opvolgingen, beloftes, met gekoppelde chef/klant) + één-regel "Belofte vastleggen" (titel, datum, optioneel chef). Zelfde data als de assistent: zeg "ik beloofde Daniel vrijdag vrij" in de chat en `agenda.remember` legt het vast; "wat heb ik vandaag beloofd?" → `agenda.vandaag`.
**Waar:** `/admin/business` (rail) · assistent · `/admin/planning` · agenda-feed

#### Lage beoordeling → automatisch nabellen op de agenda 🟡 live achter vlag `RATING_FOLLOWUP_ENABLED (alleen het nabellen)`
*ik wil het horen vóór de klant afhaakt, niet in een tabel achteraf*
Geeft een klant ≤3★, dan komt "Nabellen: [klant] gaf N★" automatisch op de agenda voor morgenochtend en krijgt kantoor een melding. Wie dat is, kies je op `/admin/system/notifications`; niemand gekozen betekent alle actieve eigenaren. Zet je die gebeurtenis uit, dan krijgt niemand een melding; het agendapunt komt er wel, bij de eigenaar. Geeft een klant 4-5★, dan krijgt die één-tik "zet als vaste favoriet" — favorieten krijgen voorrang in de matching als `MATCHING_FAVORITES_ENABLED` aan staat.
**Waar:** klantportaal rate-flow → jouw dashboard/agenda


De schermen waar het werk gebeurt: diensten bemannen, chefs en klanten beheren, uren keuren, plannen, factureren.

### Owner/internal-staff portal

#### Diensten-overzicht (Shifts) 🟢 live

*ik wil in één blik zien welke diensten eraan komen en welke nog niet bemand zijn*

Lijst van maximaal 200 diensten met tabs Komend / Open / Verleden / Alles, elk met live tellingen (open, gevuld, komend). Toont per rij datum-tijd, klant, rol, aantal personen, stad en status. Kan gescoped worden op één klant (drill-down vanuit het klantdossier: ?clientId=…), waarbij de koptekst de klantnaam wordt en filters de scope behouden. Vanaf hier direct doorklikken naar een dienst of naar 'Nieuwe shift'.

**Waar:** `/admin/business/shifts` · `/admin/business/shifts?tab=open` · `/admin/business/shifts?clientId=<klantId>`
**Let op:** Leesrecht volstaat (requirePermission('shifts','read')); de detailpagina eist schrijfrecht. Harde limiet van 200 rijen, geen paginering — bij grote volumes zie je niet alles.
<sub>`src/app/(admin)/admin/business/shifts/page.tsx` · `src/app/(admin)/admin/business/shifts/new/page.tsx`</sub>

#### Een bericht plakken bij een nieuwe dienst 🟡 live achter vlag `AI_READER_ENABLED`

*ik krijg een appje met "morgen twee koks" en wil dat niet overtypen*

Boven het formulier plak je de tekst van een mail of appje en druk je op 'Vul in'. De assistent leest dag, tijden, functie, aantal en plaats eruit. Wat is afgeleid, zoals de datum bij 'morgen', is geel met de vraag of het klopt. Wat er niet stond, blijft leeg. Noemt het bericht meer diensten, dan krijg je voor elke dienst een formulier. Op Berichten begint 'Maak dienst van dit bericht' op dezelfde pagina, met de mail ernaast.

**Waar:** `/admin/business/shifts/new` · `/admin/business/berichten`
**Let op:** Er wordt niets opgeslagen of verstuurd tot je zelf opslaat. Uit het bericht komt nooit een tarief. De klant wordt herkend aan e-mailadres, telefoonnummer of naam; lijken er meer op, dan kies je zelf. E-mailadressen, telefoonnummers, postcodes, IBAN en BSN gaan eruit voordat de assistent de tekst leest. Staat de vlag uit, dan is er geen plakveld, en maak je een dienst van een mail met de hand. Het bericht op afgehandeld zetten vraagt het recht clients.write.
<sub>`src/app/(admin)/admin/business/shifts/_components/PasteMessage.tsx` · `src/app/(admin)/admin/business/shifts/_read-actions.ts` · `src/lib/ai/read-model/message-reader.ts`</sub>

#### Spoed: vandaag nog iemand nodig 🟢 live

*ik wil binnen een minuut een spoeddienst aanmaken en meteen zien wie er kan*

Kort formulier voor het telefoontje van vanochtend: klant, functie, datum, begin- en eindtijd. De dienst wordt als spoed gemarkeerd voor één persoon, en je landt direct in de lade met gerangschikte chefs om er een voor te stellen. Een eindtijd vóór de begintijd telt als doorwerken na middernacht.

**Waar:** `/admin/business/spoed` · rode knop 'Spoed' op het dashboard
**Let op:** Je vult Nederlandse tijd in. Een tijd die niet bestaat, in de nacht dat de klok vooruitgaat, wordt geweigerd met uitleg; wat je had ingevuld blijft staan. Alleen actieve klanten staan in de lijst. Het tarief komt uit 'Tarieven per functie', als je dat daar hebt ingevuld. Wat hier niet in staat, zoals het adres en de kenmerken, vul je daarna aan met 'Bewerken' op de dienstpagina. Chefs kunnen een spoeddienst alleen zelf claimen als `EMERGENCY_CLAIM_ENABLED` aan staat.
<sub>`src/app/(admin)/admin/business/spoed/page.tsx` · `src/lib/domain/shifts.ts`</sub>

#### Kenmerken van een dienst 🟢 live

*ik wil vooraf vastleggen wat deze dienst vraagt, zodat de chef weet waar die aan toe is*

Bij het aanmaken van een dienst kun je invullen: kledingeis, gevraagde taal, minimale ervaring, keukentype, alleen of in een team, servicestijl, parkeren, maaltijd en of de starttijd flexibel is. Vul je geen kledingeis in, dan geldt de standaard van de klant. De chef ziet de ingevulde kenmerken op de dienstpagina. Geeft de klant een ordernummer, dan vul je dat ook hier in; het komt op de factuur. Er zijn twee notitievelden: 'Notitie voor de chef', die de chef leest in de uitnodiging en bij de dienst, en 'Notitie voor kantoor', die alleen collega's zien.

**Waar:** `/admin/business/shifts/new` · `/admin/business/shifts/[id]/bewerken` · `/chef/shifts/[placementId]`
**Let op:** Je vult Nederlandse tijd in. Een tijd die niet bestaat, in de nacht dat de klok vooruitgaat, wordt geweigerd met uitleg; wat je had ingevuld blijft staan. Te weinig ervaring of een ontbrekende taal geeft bij de suggesties een waarschuwing; de chef blijft wel in de lijst staan. Staat de klant nog niet in het systeem, dan voeg je die eerst toe en kom je hier terug met de klant gekozen.
<sub>`src/app/(admin)/admin/business/shifts/_components/ShiftFields.tsx` · `src/lib/domain/shifts.ts` · `src/lib/domain/matching.ts`</sub>

#### Dienst-detail: bemannen en beheren 🟢 live

*ik wil deze dienst bemannen met de juiste chef en zien wat er nog moet gebeuren*

Het werkblad per dienst. Toont samenvatting van de dienst, bestaande plaatsingen met status, en — zolang het aantal bevestigde chefs onder de headcount ligt — tot 10 gerangschikte kandidaat-suggesties, verrijkt met bewijs: eerder bij deze klant gewerkt, profielcompleetheid, reistijd- en marge-schatting per vervoersmiddel en een rank-score. Chefs die zichzelf via 'Open diensten' hebben aangemeld worden apart getoond. Chefs zonder vakniveau kunnen niet gerangschikt worden; zij staan met naam onder de suggesties, met een link om dat in te vullen. Acties: chef voorstellen (één klik), plaatsingsstatus zetten, plaatsing als voltooid markeren (vanaf een uur na afloop), een chef die uitvalt melden met de reden en meteen een vervanger zoeken, dienst annuleren, contactmoment loggen, vaste/geblokkeerde chef van de klant aan- of uitzetten, een bericht plaatsen voor de klant, de chef of alleen kantoor, match-intel opslaan en de notities bijwerken. Haal je een chef van de dienst, annuleer je de dienst of plaats je een bericht, dan staat er wie dat weet en wie nog niet, zodat je weet wie je moet bellen.

Per bevestigde chef zie je welk tarief en welke versie van de voorwaarden met de klant zijn afgesproken en of de bevestiging is gemaild. Je kunt de bevestiging opnieuw sturen tot de dienst begint. Staat er nu een ander tarief op de dienst, dan zie je een waarschuwing.

**Waar:** `/admin/business/shifts/[id]`
**Let op:** Wat het systeem nakijkt voor je een chef inplant, staat hieronder bij 'Kan deze chef?'. Een voorstel heeft een reactietijd (`OFFER_EXPIRY_HOURS`, standaard 24 uur). Is die voorbij, dan houdt het geen plek meer bezet en stuur je het met 'Opnieuw voorstellen' nog een keer. De suggesties verdwijnen zodra alle plekken met een bevestigde chef gevuld zijn. Een dienst die is afgerond of waar uren op staan, kan niet worden geannuleerd. Hetzelfde bericht twee keer binnen twee minuten wordt één keer geplaatst. Welke berichten uitgaan, hangt af van `SHIFT_NEWS_CHEF_ENABLED`, `SHIFT_NEWS_CLIENT_ENABLED` en `REPLACEMENT_HANDOVER_ENABLED`.
<sub>`src/app/(admin)/admin/business/shifts/[id]/page.tsx` · `src/app/(admin)/admin/business/shifts/[id]/_components/ExistingPlacements.tsx` · `src/lib/domain/shift-news.tsx` · `src/lib/domain/shift-cancel.ts`</sub>

#### Kan deze chef? Eén controle voor elke route 🟢 live

*ik wil vóór ik iemand inplan weten wat er in de weg staat*

Overal waar kantoor een chef inplant, staat in dezelfde woorden wat in de weg staat en wat je moet weten. Er zijn drie soorten. Een waarschuwing: je kunt gewoon door, bijvoorbeeld bij een lager niveau, een ander vak of te weinig rust. Een reden nodig: de chef staat op dat tijdstip al ergens anders, kan die dag niet, of de dienst is al vol. Met een reden van minstens tien letters ga je toch door, en die komt in het logboek. En een harde stop, waar geen reden bij helpt.

**Waar:** `/admin/business/shifts/[id]` · `/admin/planning` · planbord · dashboard · assistent · de chef die zelf ja zegt of een spoeddienst claimt
**Let op:** Voor een geannuleerde dienst kun je nooit iemand inplannen. Met `COMPLIANCE_HARDGATE_ENABLED` vraagt ook een chef die inactief is, een verlopen ID heeft of van wie BSN, IBAN of ID-gegevens ontbreken om een reden; VOG en contract worden niet gecontroleerd. Met `KLANT_BLACKLIST_GATE_ENABLED` geldt dat ook voor een chef die bij deze klant op geblokkeerd staat; zonder die schakelaar is het een waarschuwing. Werktijd: minder dan 11 uur rust, meer dan 12 uur op een werkdag, meer dan 60 uur in een week of geen 36 uur vrij in zeven dagen geeft een waarschuwing. Met `WORKING_TIME_HARDGATE_ENABLED` is een wettelijke grens een harde stop en vraagt te weinig weekrust om een reden; voor een zzp-chef blijft het een waarschuwing. Het systeem telt alleen de diensten die het zelf kent. Een week publiceren en automatisch invullen slaan een chef over als er een reden nodig is; automatisch invullen ook bij een wettelijke grens, al staat de schakelaar uit. Zegt een chef zelf ja op een voorstel, dan houdt alleen een andere dienst op dat tijdstip, een volle dienst of een harde stop dat tegen.
<sub>`src/lib/domain/placement-guard.ts` · `src/lib/domain/working-time.ts` · `src/components/OverrideDeployabilityBlock.tsx`</sub>

#### Dienst wijzigen 🟢 live

*ik wil een dienst aanpassen zonder dat een chef op de oude tijd voor de deur staat*

Alle velden van de dienst op één pagina. Verandert de tijd, het adres of de rol, of gaat het tarief omlaag, dan kies je per chef die al ja zei: opnieuw vragen, of akkoord omdat je de chef hebt gesproken. Zonder keuze wordt er niets opgeslagen. Wie opnieuw is gevraagd, staat niet meer vast tot er een nieuw ja is, en ziet oud en nieuw naast elkaar. Een chef die nog niet had geantwoord, krijgt het voorstel opnieuw. Na het opslaan staat er wat er veranderde, wie bericht kreeg en wie je nog moet bellen.

Een wijzigingsverzoek van de klant handel je ook hier af: opslaan is meteen het akkoord, en de klant leest wat er is veranderd. Ziet de klant niets veranderen aan tijd, adres, rol of aantal, dan vul je een toelichting in.

**Waar:** `/admin/business/shifts/[id]/bewerken` (knop 'Bewerken' op de dienstpagina) · vanuit een verzoek in de inbox
**Let op:** Vraagt het recht shifts.write en kan niet tijdens 'Bekijk als'. Een afgeronde of geannuleerde dienst kun je niet wijzigen. Is de dienst begonnen of staan er uren op, dan liggen tijd, adres, rol en tarief vast. Opnieuw vragen kan niet binnen 24 uur voor de start of zonder `SHIFT_NEWS_CHEF_ENABLED`; bel dan de chef. Een chef met een eigen tarief houdt dat. Het nieuwe klanttarief geldt voor alle uren van de dienst en staat in geen enkel bericht. Heeft een collega de dienst intussen gewijzigd, dan zie je wat er anders is. De klant krijgt alleen bericht als er voor de klant iets verandert: tijd, adres, rol of aantal.
<sub>`src/app/(admin)/admin/business/shifts/[id]/bewerken/page.tsx` · `src/lib/domain/shifts.ts` · `src/lib/domain/shift-changes.ts`</sub>

#### Dispuut: was de chef er? 🟠 half af

*ik wil kunnen nakijken wat we weten als een klant zegt dat de chef er niet was*

Overzicht per dienst van wat er per chef bekend is: of er een aankomstsignaal was, welke statusknoppen de chef gebruikte en wanneer, en of er uren zijn ingediend. Met knoppen om de chef of de klant te bellen. De pagina zegt nooit dat iemand er niet was, alleen dat er geen signaal is ontvangen. De knop 'Was de chef er?' staat op de dienstpagina zodra de dienst is begonnen en er een chef op staat, voor wie het recht cockpit.read heeft.

**Waar:** `/admin/business/shifts/[id]/dispute`
**Let op:** Ingediende uren zie je altijd. Statusknoppen en aankomstsignalen zie je alleen als chefs die gebruiken (`SHIFT_SIGNALS_ENABLED`, `ARRIVAL_TRUST_ENABLED`).
<sub>`src/app/(admin)/admin/business/shifts/[id]/dispute/page.tsx`</sub>

#### Chefs-overzicht: zoeken en filteren in het chefbestand 🟢 live

*ik wil snel de juiste chef vinden in mijn bestand*

Doorzoekbare lijst van chefs (naam, e-mail, stad, specialiteiten, eerdere werkadressen, tags; wie een chefdossier mag openen, zoekt ook in de interne notities) met statuspills (actief, onboarding, gepauzeerd, inactief, gearchiveerd, alles) en fijnmazige filters: vervoersmiddel, voorkeuren, dienstverband (payroll/zzp/beide), vakniveau, segment, minimum gemiddelde beoordeling, beschikbaar-voor-spoed, incomplete data, en eigen owner-labels. Alle filters blijven behouden bij het klikken van pills. Een filterset kan als opgeslagen zoekopdracht vastgepind worden en later met één klik teruggehaald of verwijderd. Met 'Chef toevoegen' zet je er zelf iemand bij, zie hieronder.

**Waar:** `/admin/business/chefs` · `/admin/business/chefs?status=all&niveau=sous_chef&rating=4&spoed=1`
**Let op:** Verwijderde chefs (`deletedAt`) vallen altijd weg. Filteren op beoordeling laat chefs zonder beoordeling automatisch buiten beeld.
<sub>`src/app/(admin)/admin/business/chefs/page.tsx` · `src/app/(admin)/admin/business/chefs/_actions.ts` · `src/lib/domain/saved-searches.ts`</sub>

#### Zelf een chef of klant toevoegen 🟢 live

*ik wil iemand die belt meteen in het systeem zetten*

Eén formulier per soort. Voor het opslaan zoekt het systeem of deze chef of klant er al is. Lijkt het op iemand, dan zie je op wie en waarom, en voeg je pas toe na een vinkje dat het iemand anders is. Een nieuwe chef begint op 'Onboarding', een nieuwe klant op 'Prospect'.

**Waar:** `/admin/business/chefs/new` · `/admin/business/clients/new`
**Let op:** Toevoegen stuurt geen bericht en geeft geen login; uitnodigen doe je daarna op het profiel. Vraagt het recht chefs.write of clients.write. Een aanmelding of aanvraag via de site voeg je toe vanuit de inbox.
<sub>`src/app/(admin)/admin/business/chefs/new/page.tsx` · `src/app/(admin)/admin/business/clients/new/page.tsx` · `src/lib/domain/new-people.ts`</sub>

#### Documenten van chefs controleren 🟢 live

*ik wil zien welke papieren op mij wachten en welke bijna verlopen*

Eén lijst met wat nog gecontroleerd moet worden, wat binnen 30 dagen verloopt en wat al verlopen is. Bovenaan staan chefs die binnenkort werken. In het chefdossier keur je een document goed met de laatste geldige dag, of af met een reden uit een lijst en je eigen uitleg. Een oordeel kun je weer openzetten met 'Opnieuw controleren'.

**Waar:** `/admin/business/chefs/documenten` · `/admin/business/chefs/[id]` (blok Documenten)
**Let op:** Vraagt het recht chefs.write. Bij een kopie van een ID is de einddatum verplicht. Een cv en een foto hoef je niet te controleren. Met `DOCUMENT_REVIEW_REQUIRED` telt een kopie van een ID pas na je goedkeuring als aanwezig. De chef krijgt alleen bericht over een afkeuring met `DOCUMENT_CHEF_MESSAGES_ENABLED`.
<sub>`src/app/(admin)/admin/business/chefs/documenten/page.tsx` · `src/app/(admin)/admin/business/chefs/[id]/_components/DocumentReview.tsx` · `src/lib/domain/chef-papers.ts` · `src/lib/domain/documents-to-check.ts`</sub>

#### Chef-dossier (chef 360) 🟢 live

*ik wil alles over deze chef zien en zijn dossier op orde brengen*

Eén dossierpagina per chef: basisgegevens bewerken (vakniveau, segmenten, contact, tarieven), documenten bekijken, uploaden, goedkeuren, afkeuren en verwijderen (CV, foto, certificaat, ID-bewijs, overig), dagen invullen waarop de chef niet kan, portaltoegang regelen (uitnodigen, activeren, intrekken, teruggeven, of uitnodigen-en-activeren in één), profielwijzigingsverzoeken van de chef goedkeuren of afwijzen, CV-suggesties overnemen of negeren, ontbrekende gegevens bij de chef opvragen, interne beoordeling geven, WhatsApp-contact aan/uit zetten, eigen owner-labels opslaan en intel-notities vastleggen. Daarnaast leesinformatie: inzetbaarheid, profielcompleetheid en onboarding-gereedheid, werk- en feedbacksamenvatting, recente diensten, betrouwbaarheidssignalen, 8-weeks trends en een audit trail van de laatste 30 gebeurtenissen. Een no-show die kantoor meldt, telt als no-show en niet ook als annulering.

**Waar:** `/admin/business/chefs/[id]`
**Let op:** Bij de beschikbaarheid staat wie een dag heeft gezet: de chef, kantoor of goedgekeurd verlof. Een dag blokkeren haalt de chef nooit van een dienst; de pagina noemt de diensten die er dan nog staan. Een login opent één dossier: is het adres al iemands login, dan wordt het geweigerd, met de naam erbij als je die mag zien. Is de welkomstmail niet verstuurd, dan staat dat er. Wijzig je het e-mailadres naar een adres dat een ander dossier ook heeft, dan bewaart het systeem dat pas na een vinkje. Documentupload werkt alleen als R2 geconfigureerd is (r2IsConfigured); anders valt dat blok weg. Vereist schrijfrecht op chefs — puur lezen kan hier niet.
<sub>`src/app/(admin)/admin/business/chefs/[id]/page.tsx` · `src/app/(admin)/admin/business/chefs/[id]/_components/Chef360.tsx` · `src/app/(admin)/admin/business/chefs/[id]/_components/InzetbaarheidCard.tsx`</sub>

#### Papieren en betaalgegevens van een chef invullen 🟢 live

*ik wil zelf invullen wat er ontbreekt, zodat deze chef ingepland en uitbetaald kan worden*

In het chefdossier vul je in of verbeter je: naam, geboortedatum, payroll of zzp, keuken of bediening, soort, nummer en vervaldatum van het ID-bewijs, BSN, IBAN en rekeninghouder. Het kan ook als de chef het onboardingformulier al heeft ingestuurd. De inzetbaarheidskaart en de lijst van wat er mist linken ernaartoe.

**Waar:** `/admin/business/chefs/[id]#papieren`
**Let op:** Vraagt chefs.write. BSN, IBAN en rekeninghouder vragen ook payroll.write: wie dat niet heeft, ziet alleen of ze zijn ingevuld. Een nummer wordt versleuteld bewaard en komt nooit heel terug op het scherm, alleen het einde. Een leeg nummerveld laat het nummer staan, met 'Weghalen' gaat het weg. Wijzig je iets dat al was ingevuld, dan kies je een reden uit een vaste lijst. In het logboek staat welke velden zijn gewijzigd en waarom, nooit wat erin stond. De vervaldatum komt van de goedgekeurde kopie van het ID-bewijs zodra die er is. Een betaling die al klaarstaat, houdt het rekeningnummer waarmee hij is gemaakt; de pagina zegt het als dat een ander is. De assistent kan deze velden niet wijzigen; alleen de volledige naam kan hij verbeteren.
<sub>`src/app/(admin)/admin/business/chefs/[id]/_components/PapersForm.tsx` · `src/lib/domain/chef-papers-edit.ts`</sub>

#### Meer chefs tegelijk uitnodigen 🟡 live achter vlag `BULK_INVITE_ENABLED`

*ik wil alle chefs zonder login in één keer toegang geven tot het portaal*

Op de lijst van chefs staat wie nog geen login heeft, met een filter 'Nog uit te nodigen'. Vink chefs aan, of allemaal tegelijk, en klik op 'Uitnodigen voor het portaal'. Je ziet dan wie een mail krijgt, wie niet en waarom: geen e-mailadres, kan al inloggen, toegang ingetrokken, of een adres dat van iemand anders is. Pas na nog een klik gaan de mails weg, een beperkt aantal per keer. Daarna staat er per chef wat er is gebeurd.

**Waar:** `/admin/business/chefs?login=none` · `/admin/business/chefs/uitnodigen`
**Let op:** Vraagt chefs.write. Nog een keer versturen kan geen kwaad: wie al kan inloggen krijgt niets, behalve als de eerste welkomstmail niet is verstuurd. De mail gaat naar het inlogadres; klopt dat niet, dan past de beheerder het aan. Is de lijst veranderd sinds je hem bekeek, dan gaat er niets uit. Met de vlag uit zie je de lijst wel, maar kun je niets versturen.
<sub>`src/app/(admin)/admin/business/chefs/uitnodigen/page.tsx` · `src/lib/domain/bulk-invite.ts` · `src/lib/domain/portal-invites.ts`</sub>

#### Groepsbericht aan chefs 🟡 live achter vlag `BULK_MESSAGE_ENABLED`

*ik wil in één keer vragen wie er vanavond kan*

Kies een groep op zoekterm, plaats of vakniveau. Je ziet eerst de namen, hoeveel het er zijn en wie niet bereikbaar is, en verstuurt pas daarna. Het bericht gaat per e-mail en als melding in het portaal.

**Waar:** `/admin/business/chefs/bericht`
**Let op:** Er zit een maximum op de groepsgrootte, en zitten er bij het versturen andere chefs in de groep dan je op het scherm zag, ook als het aantal gelijk is, dan wordt er niets verstuurd. Je onderwerp en tekst blijven staan en je ziet de groep zoals die nu is. Het voorbeeld werkt ook als de vlag uit staat. De pagina staat in het menu onder Berichten, voor iedereen met het recht chefs.write.
<sub>`src/app/(admin)/admin/business/chefs/bericht/page.tsx` · `src/lib/domain/bulk-message.ts`</sub>

#### Klanten-overzicht met gezondheids-triage 🟢 live

*ik wil zien welke klanten aandacht nodig hebben*

Lijst van klanten met statuspills (actief, prospect, gepauzeerd, gearchiveerd, alles) met tellingen, plus vrij zoeken op bedrijfsnaam, contactpersoon, e-mail of stad; hoofdletters maken niet uit. Met 'Klant toevoegen' zet je er zelf een bij. Elke rij krijgt een gezondheidsstip (aandacht / goed / sterk) uit een gebatchte health-berekening, en de lijst kan op gezondheid gesorteerd worden zodat wie aandacht nodig heeft bovenaan komt.

**Waar:** `/admin/business/clients` · `/admin/business/clients?sort=health`
**Let op:** Vereist schrijfrecht op clients, ook om alleen te kijken. Max 200 rijen, geen paginering.
<sub>`src/app/(admin)/admin/business/clients/page.tsx` · `src/lib/domain/client-history.ts` · `src/lib/domain/client-health.ts`</sub>

#### Klant-dossier (klant 360) 🟢 live

*ik wil weten of dit een goede klant is en hun gegevens en toegang beheren*

Dossierpagina per klant met een 'goede klant?'-oordeel op basis van afgeronde en komende diensten, tariefmarge (omzet min het uurtarief van de chefs), besteding, terugkerende chefs, gegeven beoordelingen en hoe snel ze uren aftekenen. Toont live samenvatting, 90-daagse trends, boekingspatronen (weekdagen, rolmix, vaste chefs), recente diensten en documenten. Is bekend hoe de klant bij ons kwam, dan staat dat er ook. Acties: basisgegevens bewerken, contactpersonen bijhouden, klanttype en klantlabels zetten, favoriete of geblokkeerde chefs verwijderen, portaltoegang uitnodigen, activeren, intrekken en teruggeven, wijzigingsverzoeken van de klant goedkeuren of afwijzen, en intel-notities opslaan. Vanaf hier drill-down naar de diensten en de inbox van deze klant.

**Waar:** `/admin/business/clients/[id]`
**Let op:** Keur je een wijziging van de bedrijfs- of factuurgegevens goed, dan staat de nieuwe waarde meteen in het dossier. Een verzoek over een vaste dienst is alleen een akkoord: het patroon pas je zelf aan. Voor de portaaltoegang en een e-mailadres dat een ander dossier ook heeft gelden dezelfde regels als bij het chefdossier. De pagina geeft 404 als de intel-snapshot ontbreekt, niet alleen als de klant niet bestaat. Wijzigingsverzoeken tonen maximaal de laatste 25.
<sub>`src/app/(admin)/admin/business/clients/[id]/page.tsx` · `src/app/(admin)/admin/business/clients/[id]/_components/Klant360.tsx` · `src/app/(admin)/admin/business/clients/[id]/_components/ClientHealthCard.tsx`</sub>

#### Contactpersonen: wie krijgt welke mail 🟢 live

*ik wil dat de factuur naar de administratie gaat en het voorstel naar de planner*

Per klant één persoon per rol: planning, werkvloer, uren tekenen, facturen, noodgeval, algemeen en tekenbevoegd. Wie een rol heeft, krijgt de mail die daarbij hoort, in plaats van het hoofdadres of de factuur-e-mail. Bij 'algemeen' en 'tekenbevoegd' hoort geen mail. Onder de lijst staat per soort mail naar welk adres die nu gaat en waarom. Een aparte pagina laat alle contactpersonen van alle klanten zien, met bovenaan waar facturen naar een ander adres gaan dan op de klantpagina staat.

**Waar:** `/admin/business/clients/[id]` (blok 'Contactpersonen') · `/admin/business/clients/contacten`
**Let op:** Vraagt het recht clients.write. Is een adres leeg of niet goed, dan gaat de mail naar het volgende adres. Een uitnodiging of inloglink gaat altijd naar het adres van de login. Wat de klant zelf heeft uitgezet, gaat niet uit.
<sub>`src/app/(admin)/admin/business/clients/[id]/_components/ContactsSection.tsx` · `src/app/(admin)/admin/business/clients/contacten/page.tsx` · `src/lib/domain/client-contacts.ts` · `src/lib/domain/client-recipients.ts`</sub>

#### Briefing voor de chef 🟢 live

*ik wil dat een chef weet waar die zich meldt, waar je parkeert en wat je meeneemt*

Vier velden in het klantdossier: aankomst, parkeren, kleding en wat je meeneemt. De chef ziet ze op de dienstpagina onder 'Praktisch'. Naast de velden staan voorstellen uit de oude notities van die klant; regels met woorden over geld of conflicten worden overgeslagen. Schreef de klant zelf iets over de aankomst, dan staat dat boven het veld, met 'Overnemen'. Een voorstel of een tekst van de klant komt pas bij de chef terecht als jij het overneemt en opslaat.

**Waar:** `/admin/business/clients/[id]` (blok 'Briefing voor de chef') · `/chef/shifts/[placementId]`
**Let op:** De chef ziet 'Praktisch' zodra er één regel is ingevuld, ook op een dienst zonder andere kenmerken. Het overslaan van regels werkt op losse woorden, dus lees een voorstel na voordat je het overneemt. Staat er op de dienst zelf een kledingeis, dan staat die er in plaats van de standaard van de klant.
<sub>`src/lib/domain/klant-briefing.ts` · `src/app/(admin)/admin/business/clients/[id]/_components/BriefingSection.tsx`</sub>

#### Chef geblokkeerd door een klant 🟡 live achter vlag `KLANT_BLACKLIST_GATE_ENABLED`

*ik wil nooit per ongeluk iemand sturen die deze klant niet meer wil*

Zet je een chef bij een klant op geblokkeerd, dan houdt het systeem die combinatie tegen bij voorstellen, bevestigen, publiceren en automatisch invullen. Bij één voorstel of bevestiging kun je er met een reden toch doorheen; die reden wordt vastgelegd. Staat de schakelaar uit, dan zie je alleen een waarschuwing. Zelf een spoeddienst bij die klant claimen kan de chef nooit.

**Waar:** `/admin/business/shifts/[id]` (vaste of geblokkeerde chef) · `/admin/business/clients/[id]`
**Let op:** Bij het publiceren van een hele week kan dat niet: die chef wordt overgeslagen en je ziet dat terug. De assistent kan er nooit omheen. In de lijst met suggesties blijft de chef zichtbaar; onderaan als `MATCHING_FAVORITES_ENABLED` aan staat.
<sub>`src/lib/domain/placement-guard.ts` · `src/lib/domain/matching.ts` · `src/lib/domain/roster-publish.ts`</sub>

#### Uren keuren — de goedkeuringswachtrij 🟢 live

*ik wil de uren van vorige week in één keer goedkeuren zonder alles na te lopen*

Werkwachtrij met vier filters die in mensentaal zeggen wie aan zet is: Wacht op mij (klant heeft getekend), Wacht op klant, Wacht op chef, Afgerond. Rijen zonder afwijkingen (klant getekend, binnen ±30 min van de geplande tijd, geen notities, beide tarieven ingevuld) hebben een selectievakje en een eigen knop 'Goedkeur'. Met 'Selecteer alle' en 'Keur selectie goed' doe je ze in één keer. Rijen met afwijkingen open je op de detailpagina en beoordeel je met de hand. Toont per rij chef, klant, dienst, gewerkte tijd, chefbedrag en marge. In de bedragen van goedgekeurde uren zitten de toeslagen en correcties; bij de andere uren komt een toeslag er pas bij het goedkeuren bij.

**Waar:** `/admin/business/hours` · `/admin/business/hours?filter=wacht_op_mij`
**Let op:** Elke goedkeuring is een aparte atomaire transactie, bewust geen één grote. Wat wordt overgeslagen, staat daarna op naam in beeld met de reden: tarief ontbreekt, te grote afwijking, een opmerking, of intussen veranderd. Kijken vraagt het recht hours.read, goedkeuren hours.approve, ook vanuit de lijst.
<sub>`src/app/(admin)/admin/business/hours/page.tsx` · `src/app/(admin)/admin/business/hours/ApproveHoursForm.tsx` · `src/lib/domain/hours.ts`</sub>

#### Uren-detail: corrigeren, afkeuren, finaliseren 🟢 live

*ik wil deze urenregel handmatig nakijken en corrigeren voordat er geld uitgaat*

Detailpagina per urenregel voor de gevallen die niet automatisch door kunnen. Acties: goedkeuren, afkeuren met een reden (gaat terug naar de chef), uren bijstellen met een reden, en een regel laten vervallen met een reden. Heeft de klant niet getekend, dan kun je toch goedkeuren als je opschrijft waarom; die reden blijft bij de uren staan. Stel je uren bij die de klant al tekende, dan kies je: opnieuw laten tekenen, of de klant is akkoord, met wie en op welke dag. Onder de bedragen staat welke toeslag erin zit of er bij het goedkeuren bij komt.

Zijn de uren al goedgekeurd, dan leg je een correctie vast, ook als ze al op een factuur of in een payroll-batch staan. Je ziet eerst wat er verandert in tijd, tarief en bedrag, en geeft een reden. Wat was goedgekeurd blijft staan; eronder staat elke correctie met wie, waarom en waar het verschil naartoe gaat. Voor de klant komt het verschil op de volgende factuur, voor de chef in een volgende payroll-batch of op de eigen factuur.

**Waar:** `/admin/business/hours/[id]`
**Let op:** De hele pagina vraagt het recht hours.approve. Je vult Nederlandse tijd in. Een tijd die niet bestaat, in de nacht dat de klok vooruitgaat, wordt geweigerd met uitleg; wat je had ingevuld blijft staan. Chef en klant krijgen geen bericht van een correctie; dat vertel je zelf. De reden is alleen voor kantoor. Laten vervallen kan niet zolang de uren op een factuur of in een payroll-batch staan; de pagina zegt waar ze staan. Na het exporteren naar payroll kan het helemaal niet meer.
<sub>`src/app/(admin)/admin/business/hours/[id]/page.tsx` · `src/lib/domain/hours.ts` · `src/lib/domain/hours-admin.ts` · `src/lib/domain/hours-corrections.ts`</sub>

#### Inbox — triage van aanmeldingen en klantverzoeken 🟢 live

*ik wil de nieuwe aanmeldingen en openstaande klantverzoeken afhandelen*

Eén inbox met drie stromen. Bovenaan staan de openstaande wijzig- en annuleerverzoeken van klanten op bestaande diensten, met klantnaam, rol en datum. Daaronder de aanvragen die bestaande klanten in het portaal deden, de eerste dag eerst; een datum die voorbij is, is gemarkeerd. Dan de aanmeldingen van chefs en van klanten, te filteren op soort (alles, chefs of klanten) en op status (nieuw, in behandeling, geconverteerd, afgewezen, ingetrokken door klant of alle), standaard op 'nieuw'. 'Dienst annuleren' voert een annulering meteen uit; daarna lees je wie bericht kreeg en wie je zelf belt. Bij een annuleerverzoek staat welke kosten de klant te zien kreeg. Akkoord op een wijziging geef je door de dienst te wijzigen: de knop brengt je naar 'Dienst wijzigen', en de klant leest wat er is veranderd. Afwijzen kan met een toelichting. Kan gescoped worden op één klant (dan zie je al hun verzoeken, ongeacht status). Een aanmelding of aanvraag die er al een keer staat, zet je met de knop 'Dubbel' op dubbel: er gaat geen bericht uit en er wordt niets samengevoegd. Herinzendingen van eerder gewiste personen worden gemarkeerd.

**Waar:** `/admin/business/inbox` · `/admin/business/inbox?kind=client&status=new` · `/admin/business/inbox?clientId=<klantId>`
**Let op:** Vereist het aparte recht inbox/triage. Akkoord geven op een wijziging of annulering vraagt ook shifts.write. Beslissen, ook afwijzen, kan niet tijdens 'Bekijk als'. Is de dienst al begonnen, dan kun je een annulering alleen nog afwijzen. Beide aanmeldingslijsten tonen maximaal 50 rijen. Vrije tekst in aanmeldingen is klantinvoer — data, geen instructies.
<sub>`src/app/(admin)/admin/business/inbox/page.tsx` · `src/lib/domain/shift-change-requests.tsx` · `src/lib/domain/privacy-subject.ts`</sub>

#### Aanmelding-detail: omzetten naar chef of klant 🟢 live

*ik wil deze aanmelding omzetten naar een echte chef of klant, of hem afwijzen*

Detailpagina van één aanmelding, met alle ingezonden velden netjes gelabeld (chef: naam, contact, rollen, jaren ervaring, locatievoorkeur, notities — klant: bedrijf, contactpersoon, contact, gevraagde rol, segment, datum nodig, aantal personen, locatie, notities). Acties: in behandeling nemen, afwijzen met reden, toevoegen als chef of klant, en voor klantaanvragen: de aanvraag op 'opgepakt' zetten, als je wilt met de dienst van diezelfde klant erbij. Een klant met een actieve login krijgt daar een melding van in het portaal, en de pagina zegt erbij of dat is gebeurd.

Lijkt een aanmelding op een chef of klant die er al is (e-mail, telefoon, naam, contactpersoon of login), dan staat die erbij met wat er verschilt. Je koppelt, of voegt toch als nieuw toe. Koppelen verandert niets in het profiel. Is bekend hoe iemand op de site kwam, dan staat dat er ook.

**Waar:** `/admin/business/inbox/chef/[id]` · `/admin/business/inbox/client/[id]`
**Let op:** Toevoegen stuurt geen bericht en geeft geen login. Een aanvraag van een bestaande klant wordt nooit een tweede klant. Wie geen klant- of chefpagina mag openen, blijft na het toevoegen in de inbox. De dienst waaraan je een aanvraag koppelt moet van die klant zijn, en een aanvraag die al verwerkt is verandert niet nog een keer.
<sub>`src/app/(admin)/admin/business/inbox/[kind]/[id]/page.tsx` · `src/lib/domain/conversions.ts` · `src/lib/domain/new-people.ts`</sub>

> **Gaten in dit gebied**
> - Van de detailcomponenten (Chef360, Klant360, snapshot- en patronenkaarten) is alleen bevestigd dat ze gerenderd worden; wat ze precies tonen komt uit hun domeinhelpers en is niet nagelezen.

### Owner/internal portal

#### Kantoormenu 🟢 live

*ik wil in twee tikken op elke pagina zijn, ook op mijn telefoon*

Zeven groepen: Vandaag, Planning, Mensen, Uren & geld, Berichten, Inzicht en Instellingen, met Systeem erbij voor de super_admin. Je ziet alleen pagina's die je mag openen. Een groep die je dichtklapt blijft dicht. Zoeken kan op naam en op gewone woorden, zoals loon voor Payroll. Op een telefoon staat onderaan een balk met Vandaag, Planning, Uren, Berichten en Meer; mis je een recht, dan komt de volgende nuttige pagina ervoor in de plaats.

**Waar:** elke kantoorpagina
**Let op:** Wie het wachtwoord of 2FA nog moet instellen, ziet nog geen menu.
<sub>`src/components/admin/menu.ts` · `src/components/admin/SidebarNav.tsx` · `src/components/admin/PhoneBar.tsx`</sub>

#### Dashboard (het kantoor van vandaag) 🟢 live `emergencyModeEnabled() voor de Emergency-drawer; de command bar staat er alleen als de assistent voor jou beschikbaar is`

*ik wil in één blik zien wat er vandaag en morgen misgaat en het meteen oppakken*

Owner home screen: strip met bezetting en uurtarief chefs, Vandaag & morgen tabel, een geraakte 'Aandacht nodig' wachtrij (te bevestigen, uren te keuren, wacht op reactie) met per-rij CTA, chef-spotlight, KPI-strip en drawers die het item ter plekke openen. In een drawer zie je alleen de knoppen waar je het recht voor hebt, en een link staat er alleen als je die pagina mag openen. Een geannuleerde dienst staat niet in de wachtrij en telt niet mee bij voorgesteld en te bevestigen; open je hem toch, dan staat er dat er geen chef meer nodig is. Valt een chef uit, dan zegt de lade wie daar al bericht van kreeg. De inbox telt nieuwe aanmeldingen van deze week en alle open aanvragen van bestaande klanten. Signalen kun je snoozen of wegklikken. Ververst automatisch en heeft een vraagbalk met kant-en-klare vragen als de assistent aanstaat.

**Waar:** `/admin/business`
**Let op:** 'Diensten deze week' gaat over maandag tot en met zondag. 'Bevestigd deze week' telt vanaf maandag en wordt vergeleken met vorige week tot dezelfde dag en tijd. Een plek telt in de bezetting pas als gevuld met een bevestigde of gewerkte chef, net als in de rapportage. De laatste payroll-export is de dag waarop een batch is geëxporteerd; een geannuleerde batch telt niet. Heet in de UI 'Vandaag' maar de route, de permissie (cockpit.read) en de AI-tools heten intern nog 'cockpit'. Noodmodus-drawer hangt achter emergencyModeEnabled().
<sub>`src/app/(admin)/admin/business/page.tsx` · `src/lib/domain/dashboard-intel.ts` · `src/lib/domain/dashboard-signal-state.ts`</sub>

#### Klaar voor jou 🟡 live achter vlag `AI_PREPARED_ENABLED`

*ik wil zien wat er op mij wacht, en het in één klik kunnen afhandelen*

Bovenaan Vandaag en Planning staan ten hoogste vijf regels met werk dat blijft liggen: een klant die uren niet tekent, een chef die ze niet instuurt, een open dienst die dichtbij komt, een papier dat verloopt voor iemand die ingeroosterd staat, een lage beoordeling, een factuur die niet klopt. Je ziet alleen wat je mag zien, en elke regel gaat naar de goede pagina. Bij uren die wachten en bij een verlopen ID-bewijs staat ook een knop: de assistent zet dan een kaart klaar met wie de mail krijgt en wanneer die persoon voor het laatst iets hoorde. Er gaat niets weg voordat je ja zegt. Met Later of Niet nodig haal je een regel weg.

**Waar:** `/admin/business` · `/admin/planning`
**Let op:** Er komt geen taalmodel aan te pas: de lijst en de kaart komen uit de database. Wie de afgelopen drie dagen al een herinnering over uren kreeg staat er niet op, en voor één urenbriefje gaat er nooit een tweede op dezelfde dag. Staan de automatische urenherinneringen aan, dan staan er geen uren op de lijst. Om nieuwe gegevens vragen kan weer na een week. De knop staat er alleen als de assistent voor jou beschikbaar is, en als er in het gesprek nog een kaart wacht moet je die eerst beantwoorden.
<sub>`src/components/dashboard/PreparedWork.tsx` · `src/lib/domain/prepared-work.ts` · `src/lib/domain/chasing.ts` · `src/lib/ai/runtime/prepared.ts`</sub>

#### De assistent 🟡 live achter vlag `AI_ENABLED + AI_AUDIENCE (niets ingevuld: alleen de eigenaar)`

*ik wil gewoon kunnen vragen wat er speelt, en het werk laten klaarzetten*

Chat in gewoon Nederlands. De assistent zoekt op in je eigen gegevens (diensten, chefs, klanten, uren, facturen, notities en de geschiedenis uit het oude systeem) en kan werk voorbereiden: een chef voorstellen, een dienst aanmaken of wijzigen, uren goedkeuren, een mail versturen, de week invullen, een chef of klant toevoegen, een contactpersoon wijzigen. Het antwoord verschijnt terwijl het wordt gemaakt, met een korte regel over wat hij aan het doen is. Met Stop breek je het af. Het werk stopt dan ook op de server; alleen wat op dat moment wordt uitgevoerd, maakt hij nog af. Je gesprek wordt op de server bewaard, voor ieder apart, en komt terug als je de pagina ververst of een ander apparaat pakt.

Alles wat iets verstuurt of over geld gaat, komt eerst op een kaart: wat er gebeurt, wie bericht krijgt en de hele tekst. Op de knop staat wat hij doet, bijvoorbeeld 'Verstuur naar 2 ontvangers'. Een tekst van de assistent kun je op de kaart aanpassen, bij een mail ook het onderwerp. Is er daarna meer veranderd dan je tekst, dan staat dat erbij. Geld, uren goedkeuren, een plaatsing bevestigen of annuleren, en een bericht aan meer dan vijf ontvangers vragen twee keer om je akkoord. Acties van dezelfde soort, zonder geld en zonder bericht aan iemand, keur je samen goed. Na je akkoord zie je meteen dat hij bezig is, en daarna gaat hij zelf verder met je vraag. Dingen die alleen in je eigen administratie landen, zoals een herinnering, iets onthouden, een dag blokkeren of een telefoonnummer van een chef verbeteren, doet hij direct. Las hij voor dezelfde vraag een tekst van iemand anders, zoals een mail of een notitie, dan vraagt hij het ook daarbij eerst. Een bericht aan een ander gaat pas 20 seconden na je akkoord weg; tot dan kun je op 'Toch niet' klikken.

Onder een actie die terug te draaien is, staat 30 dagen lang 'Ongedaan maken': een agendapunt, een taak, iets dat hij onthield, en het telefoonnummer, de naam of de woonplaats van een chef. Wat intussen door iemand is veranderd, blijft staan.

**Waar:** `/admin/assistant` (eigenaar en super_admin) · chatknop op de andere kantoorpagina's · vraagbalk op `/admin/business`
**Let op:** Een vraag in de vraagbalk gaat meteen weg; wacht er nog een kaart, dan komt hij in het tekstveld te staan. Een planner heeft alleen de chatknop, en leest de standaardtarieven per functie alleen met het recht op de pagina Tarieven. 'Gesprek wissen' vraagt eerst om een bevestiging. Na uitloggen verdwijnt ook een getypte vraag; verloopt de inlog terwijl de pagina open staat, dan komt hij terug voor wie hem typte. Een mail van de assistent gaat in kopie naar het oudste account van een eigenaar; de kaart noemt wie dat is. Een kaart blijft twee uur geldig; stel je intussen een nieuwe vraag, dan vervalt hij. Na een lange pauze begint vanzelf een nieuw gesprek, en dat staat er dan bij. Met Claude zie je het antwoord ontstaan, met OpenAI komt het in één keer of in een paar stukken. Wat we klanten en chefs beloven, haalt hij uit een vaste lijst in de code (`src/lib/company-rules.ts`); is iets daarvan nog niet besloten, dan zegt hij dat. Hij kan niet betalen, geen gebruiker verwijderen of uitschakelen en niets naar Payingit sturen, en hij mag nooit meer dan de persoon die hem gebruikt. Hij werkt alleen met een sleutel en tegoed bij de gekozen leverancier (`AI_PROVIDER`: OpenAI of Claude); de stand daarvan staat in [MEMORY.md](MEMORY.md). Hoe hij werkt en wat er nog misgaat staat in [AI.md](AI.md).
<sub>`src/components/ai/AssistantChat.tsx` · `src/lib/ai/runtime/turn.ts` · `src/lib/ai/runtime/card-words.ts` · `src/lib/ai/tools/index.ts`</sub>

#### Wat deed de assistent 🟢 live

*ik wil terugzien wat ik hem liet doen, en het kunnen terugdraaien*

Alles wat jij de assistent in de afgelopen 30 dagen liet doen, per dag, met wat ervan kwam. Ook uit gesprekken die al voorbij zijn. Kan iets nog terug, dan staat er 'Ongedaan maken' bij.

**Waar:** `/admin/assistant/acties` (eigenaar en super_admin; link op de pagina Assistent)
**Let op:** Je ziet alleen je eigen acties. Een gesprek dat je hebt gewist, staat er niet bij. Wie meekijkt, ziet de lijst niet. De pagina werkt ook als de assistent uit staat, en toont hooguit de laatste 200.
<sub>`src/app/(admin)/admin/assistant/acties/page.tsx` · `src/lib/ai/runtime/store.ts` · `src/lib/ai/runtime/undo.ts`</sub>

#### Wat ik weet 🟢 live

*ik wil zien wat de assistent en het kantoor onthouden, en het kunnen verbeteren*

Vier lijsten: voorstellen waar je nog op moet antwoorden, vaste regels, feiten over chefs en klanten, en wat alleen voor jou geldt. Per regel staat er wie het zei, wanneer en tot wanneer, met 'Aanpassen' en 'Weghalen'. Je kunt het de assistent ook gewoon zeggen: 'ik wil korte antwoorden' onthoudt hij meteen, en 'chef X niet meer bij hotel Y' zet hij op een kaart.

**Waar:** `/admin/assistant/geheugen` (eigenaar en super_admin; link op de pagina Assistent)
**Let op:** Je eigen lijst ziet een collega niet, en wie meekijkt ook niet. Op je eigen lijst staan hooguit 50 dingen. Iemands gezondheid, geloof of afkomst wordt geweigerd. De pagina werkt ook als de assistent uit staat.
<sub>`src/app/(admin)/admin/assistant/geheugen/page.tsx` · `src/lib/domain/facts.ts` · `src/lib/ai/tools/memory.ts`</sub>

#### Afspraken van kantoor 🟢 live

*ik wil dat deze chef niet meer bij dat hotel komt, wie van ons ook plant*

Leg vast dat een chef niet meer, liever niet of juist graag bij een klant werkt, met de reden, of schrijf een feit over een chef of klant op. Voor je opslaat zie je welke afspraak vervalt en welke diensten al staan. De planning houdt zich aan een afspraak over een chef bij een klant.

**Waar:** `/admin/business/chefs/[id]` · `/admin/business/clients/[id]`
**Let op:** Wat al gepland staat blijft staan, en niemand krijgt bericht. Per chef en klant is er één afspraak; een nieuwe vervangt de oude. 'Liever niet' en 'graag' lopen vanzelf af. Chefs en klanten zien er niets van.
<sub>`src/components/dashboard/OfficeFacts.tsx` · `src/lib/domain/facts.ts` · `src/lib/domain/placement-guard.ts`</sub>

#### Notities 🟢 live

*ik wil iets over een chef of klant opschrijven zonder een ander zijn tekst te overschrijven*

Losse notities met wie en wanneer, de nieuwste eerst, alleen voor kantoor.

**Waar:** `/admin/business/chefs/[id]` · `/admin/business/clients/[id]`
**Let op:** Een eigen notitie kun je weghalen, een oude uit het vorige systeem niet.
<sub>`src/lib/domain/dossier-notes.ts`</sub>

#### Rooster — control tower (Dag/Week/Maand) 🟢 live

*ik wil overzicht: welke diensten staan open, waar is het krap, en wie is beschikbaar*

Eén toggle, drie lenzen op dezelfde waarheid: Dag = dispatchbord (06–23 tijdlijn per hotel + open diensten + beschikbare chefs), Week = bezettingskaart (hotels × 7 dagen), Maand = heatmap met risico-kleuren en live KPI's. KPI-tegels zijn klikbare filters. Detecteert dubbele boekingen (overlaps).

**Waar:** `/admin/business/roster`
**Let op:** Bewust GEEN mutaties op deze pagina — alles linkt door naar shift/chef-detail of naar Planning. Alles komt uit één engine (buildRosterView) en de AI leest via rosterAiSummary hetzelfde object, dus scherm en assistent kunnen niet uit elkaar lopen.
<sub>`src/app/(admin)/admin/business/roster/page.tsx` · `src/lib/domain/roster-intel.ts` · `src/lib/roster-format.ts`</sub>

#### Planning — de werkbank 🟢 live

*ik wil open diensten daadwerkelijk vullen en bevestigen, niet alleen bekijken*

Planner-cockpit voor owner én planner: intake-wachtrij, geaccepteerd-maar-niet-bevestigd, open slots in de komende 48u/7d, matchvoorstellen voor de meest urgente dienst, vraagvoorspelling, en een aandacht-rail met stale diensten + gemarkeerde spoed/klacht-mail (gefilterd op de inbox-toegang van de kijker). Wie de mail niet mag lezen, ziet daar dat de eigenaar het afhandelt. Bij elk cijfer staat over welke dagen het gaat. Geannuleerde diensten staan niet in de wachtrijen. Voorstellen en bevestigen kan inline, met dezelfde controle als op de dienstpagina. 'Vul de week automatisch' zet concepten klaar en zegt daarna hoeveel chefs zijn overgeslagen en waarom.

**Waar:** `/admin/planning`
**Let op:** Bevestigen is een atomaire overgang met expectedStatus='accepted', dus dubbelklikken wordt een schone no-op in plaats van een dubbele mailcascade. Compliance-overrides worden altijd op de ingelogde gebruiker geboekt, nooit op iets uit het formulier. Klanten en Uren ontbreken hier expres (planner mag die niet zien).
<sub>`src/app/(admin)/admin/planning/page.tsx` · `src/lib/domain/planner-intel.ts` · `src/lib/domain/roster-autofill.ts`</sub>

#### Planbord — de week invullen en publiceren 🟢 live

*ik wil de hele week in elkaar slepen en pas daarna iedereen bericht sturen*

Weekbord met alle diensten en je chefs ernaast. Sleep een chef op een open plek en er ontstaat een concept dat alleen kantoor ziet. Je kunt de vorige week kopiëren, de open plekken automatisch laten invullen en alle concepten weer wissen. Pas met 'Publiceer week' worden de concepten voorstellen en krijgen chefs en klanten bericht. Wat chefs al hebben geaccepteerd, kun je in één keer bevestigen. Bij een concept zie je wat er in de weg staat.

**Waar:** `/admin/business/roster/planbord` (knop op het rooster)
**Let op:** Publiceren, bevestigen, 'Vul de week' en 'Kopieer vorige week' slaan een chef over bij wie een reden nodig is (zie 'Kan deze chef?'), zoals een andere dienst op dat tijdstip of een geblokkeerde dag. Bij publiceren en bevestigen zie je na afloop wie dat zijn en waarom, bij het invullen en kopiëren hoeveel het er zijn en waarom. Moet zo'n chef er toch heen, dan doe je dat op de dienstpagina. Een gepubliceerd voorstel heeft geen reactietijd. Wijst een chef af, dan komt de plek weer open op het bord.
<sub>`src/app/(admin)/admin/business/roster/planbord/page.tsx` · `src/lib/domain/roster-autofill.ts` · `src/lib/domain/roster-publish.ts`</sub>

#### Vaste diensten (sjablonen) 🟢 live

*ik wil een vaste vrijdagdienst één keer instellen*

Weekpatroon per klant: dag, tijden, functie, aantal personen en beide tarieven. Elke nacht maakt het systeem daar gewone diensten van voor de komende weken. Per sjabloon zie je de tarieven en de eerstvolgende datums, sla je losse datums over (feestdag, verbouwing) en zet je het patroon op pauze.

**Waar:** `/admin/business/templates` · `/admin/business/templates/new` · `/admin/business/templates/[id]`
**Let op:** Het patroon zelf kun je niet wijzigen: zet het op pauze en maak een nieuw sjabloon. Diensten die al zijn aangemaakt veranderen niet mee. Laat je een tarief leeg, dan krijgen de diensten geen tarief. Een tweede actief sjabloon voor dezelfde klant, dag, starttijd en functie wordt geweigerd. De pagina staat in het menu onder Planning als Vaste diensten.
<sub>`src/app/(admin)/admin/business/templates/page.tsx` · `src/app/(admin)/admin/business/templates/[id]/page.tsx` · `workers/generate-recurring-shifts.ts`</sub>

#### Agenda 🟢 live

*ik wil diensten en mijn eigen afspraken in één overzicht*

Vandaag, week of maand met alle diensten, openstaande wijzigingsverzoeken van klanten en je eigen afspraken: een intakegesprek, een opvolging, een onboardingtaak, een contractstart of een herinnering. Een eigen afspraak kan een checklist hebben en vink je af of annuleer je. Je kunt filteren op één klant of één chef. Een open dienst opent direct de lade om hem te vullen.

**Waar:** `/admin/business/agenda` · `/admin/business/calendar.ics` (abonnement voor je telefoon)
**Let op:** Je vult Nederlandse tijd in. Een tijd die niet bestaat, in de nacht dat de klok vooruitgaat, wordt geweigerd met uitleg; wat je had ingevuld blijft staan. Een eindtijd voor of op het begin wordt ook geweigerd. De link van het abonnement is persoonlijk. Je kunt hem op de pagina vernieuwen; de oude link werkt dan niet meer. Een geannuleerde dienst staat in het abonnement met Geannuleerd in de titel.
<sub>`src/app/(admin)/admin/business/agenda/page.tsx` · `src/lib/domain/agenda.ts` · `src/app/admin/business/calendar.ics/route.ts`</sub>

#### Berichten — binnengekomen e-mail 🟡 live achter vlag `RESEND_INBOUND_SECRET`

*ik wil zien wat chefs en klanten ons mailen, en afvinken wat klaar is*

Lijst van binnengekomen mail, herkend als klacht, spoed, vraag of overig, en waar mogelijk gekoppeld aan de chef of klant die hem stuurde. Je leest de tekst, opent het dossier, maakt er een dienst van en zet een bericht op afgehandeld.

**Waar:** `/admin/business/berichten`
**Let op:** Beantwoorden doe je in je eigen mailprogramma. De pagina toont 100 berichten, de nieuwste eerst; onderaan ga je verder met 'Oudere berichten'. Wie welke mailbox ziet, stel je in op `/admin/system/inboxen`. Op afgehandeld zetten vraagt het recht clients.write en kan alleen bij mail in een mailbox die je mag zien.
<sub>`src/app/(admin)/admin/business/berichten/page.tsx` · `src/lib/domain/inbound.ts` · `src/lib/domain/inboxes.ts`</sub>

#### Herinneringen die je zelf instelt 🟡 live achter vlag `REMINDERS_ENABLED`

*ik wil een seintje een week voor de verjaardag van een chef*

Maak een regel: waarover (verjaardag, ID-bewijs verloopt, certificaat verloopt, chef is een tijd stil), hoeveel dagen vooraf, per e-mail of in de app, en wie het krijgt. Je kunt een regel wijzigen, pauzeren en verwijderen, en je ziet wanneer hij voor het laatst liep.

**Waar:** `/admin/business/reminders`
**Let op:** Een regel heeft minstens één ontvanger nodig. De regel 'certificaat verloopt' kijkt naar goedgekeurde documenten met een einddatum. Die zet kantoor in het chefdossier bij Documenten.
<sub>`src/app/(admin)/admin/business/reminders/page.tsx` · `workers/reminders.ts`</sub>

#### Facturen — klantfacturatie 🟢 live

*ik wil goedgekeurde uren omzetten in een factuur en de betaling volgen*

Maak een factuur per klant voor een periode (standaard vorige kalendermaand) uit alle goedgekeurde uren die nog op geen factuur staan. De toeslagen komen als eigen regel onder de uren; kosten die je doorbelast en correcties op eerdere uren gaan altijd mee. Uren die al naar payroll zijn, gaan gewoon mee. Een dienst hoort bij de Nederlandse dag waarop hij begint. Boven de lijst staat per klant wat nog op een factuur moet. De lijst zelf filter je op concept, verstuurd, betaald, creditfactuur en geannuleerd, met bij elke factuur 'wat gebeurt er nu?'.

Een concept bekijk je als pdf. Op de factuur staan je bedrijfsgegevens, de gegevens van de klant, het ordernummer en de btw per tarief. Ontbreekt er iets, dan staat erbij wat, en waar je het invult. Bij het versturen krijgt de factuur zijn nummer en de datum van die dag. De klant krijgt de mail met de pdf erbij, en op de pagina staat vooraf naar welk adres die gaat.

**Waar:** `/admin/business/invoices` · `/admin/business/invoices/[id]`
**Let op:** Versturen, betalingen en crediteren doe je op de pagina van de factuur. Staat er voor die periode nog een concept open, dan komt wat nieuw is daarbij; is de factuur al weg, dan komt het op een nieuwe. Een verstuurde factuur verandert nooit meer. Een concept kun je annuleren; de uren en kosten zijn dan weer vrij. Komt het totaal op nul of eronder, dan komt er geen factuur. Lukt de mail niet, dan houdt de factuur zijn nummer en verstuur je dezelfde opnieuw. Kijken vraagt het recht invoices.read, al het andere invoices.write.
<sub>`src/app/(admin)/admin/business/invoices/page.tsx` · `src/lib/domain/invoicing.ts` · `src/lib/domain/invoice-issue.ts` · `src/lib/domain/invoice-pdf.tsx`</sub>

#### Betalingen, overleg en creditfactuur 🟢 live

*ik wil bij elke factuur zien wat er nog openstaat en wat er is afgesproken*

Boek een betaling in één keer of in delen, met de dag waarop het geld binnenkwam. Ook geld dat je terugbetaalde boek je hier, met een notitie. Een boeking kun je terugdraaien. Is de klant het er niet mee eens, dan zet je de factuur in overleg; betaalt de klant later, dan pauzeer je de herinneringen tot een dag. Klopt er iets niet, dan maak je een creditfactuur: je kiest de regels die je terugneemt en of dat werk opnieuw op een factuur mag.

**Waar:** `/admin/business/invoices/[id]`
**Let op:** Een creditfactuur is eerst een concept en telt pas na het versturen. Bij uren gaan de toeslagen en correcties altijd mee terug. De redenen en notities zijn alleen voor kantoor. Er is geen koppeling met de bank: een betaling boek je zelf.
<sub>`src/app/(admin)/admin/business/invoices/[id]/_sections.tsx` · `src/lib/domain/invoice-payments.ts` · `src/lib/domain/invoice-credit.ts` · `src/lib/domain/invoice-followup.ts`</sub>

#### Bedrijfsgegevens 🟢 live

*ik wil dat onze eigen gegevens goed op elke factuur staan*

Naam, adres, KvK-nummer, btw-nummer en rekeningnummer van het eigen bedrijf. Ze staan als afzender op elke factuur en op het bankbestand voor chefs. Zolang er iets ontbreekt, staat bovenaan wat, en kan er geen factuur weg.

**Waar:** `/admin/business/bedrijfsgegevens`
**Let op:** Vraagt het recht settings.write. Een ander rekeningnummer typ je twee keer, en alle eigenaren krijgen er een melding van. Een wijziging komt op de volgende factuur; wat al vaststaat blijft zoals het is.
<sub>`src/app/(admin)/admin/business/bedrijfsgegevens/page.tsx` · `src/lib/company-details.ts`</sub>

#### Vrije factuurregels 🟢 live

*ik wil ook kosten, een vergoeding of een korting op de factuur kunnen zetten*

Op een conceptfactuur voeg je naast de uren losse regels toe: doorbelaste kosten, vergoeding, korting of overig, elk met een eigen btw-tarief: 21 procent, 9 procent, 0 procent omdat de btw is verlegd, of 0 procent omdat het is vrijgesteld. Een korting gaat van het totaal af. Het ordernummer van de klant vul je hier ook in. De totalen worden meteen opnieuw berekend.

**Waar:** `/admin/business/invoices/[id]`
**Let op:** Dit kan alleen op een concept. Uren, toeslagen en correcties kun je niet weghalen. De kosten van een declaratie wel: die komen dan weer bij wat nog op een factuur moet. Na het versturen ligt de factuur vast.
<sub>`src/lib/domain/invoice-lines.ts` · `src/app/(admin)/admin/business/invoices/[id]/page.tsx`</sub>

#### Openstaande facturen en ouderdom 🟢 live

*ik wil weten wie ik als eerste moet nabellen over geld*

Alle verstuurde facturen waar nog iets op openstaat, verdeeld over vijf groepen: nog niet vervallen, 1 tot 30 dagen te laat, 31 tot 60, 61 tot 90 en meer dan 90. Bij een betaling in delen telt alleen wat er nog open is. Daaronder de tien facturen die het langst te laat zijn, de oudste bovenaan, en apart de facturen die in overleg zijn; die tellen niet mee als te laat. Je kunt de facturen ook als CSV downloaden; dat bestand heeft puntkomma's en opent goed in een Nederlandse Excel. 'Verstuurd' en 'betaald' staan erin in Nederlandse tijd, zoals 2026-07-10 17:00. Elke download komt in het logboek.

**Waar:** `/admin/business/invoices` (blok 'Openstaand & ouderdom') · `/admin/business/invoices/export.csv`
**Let op:** Alleen verstuurde facturen tellen mee: een concept is nog niet verschuldigd. Het blok verschijnt pas als er iets openstaat.
<sub>`src/lib/domain/invoice-aging.ts` · `src/app/(admin)/admin/business/invoices/page.tsx`</sub>

#### Aanmaningen bij te late facturen 🟡 live achter vlag `INVOICE_REMINDERS_ENABLED (proef) + INVOICE_REMINDERS_SEND (versturen)`

*ik wil niet zelf achter elke late factuur aan*

De eerste aanmaning kan vanaf de derde dag na de vervaldatum, elke volgende vanaf de zevende dag na de vorige, telkens iets steviger. Het zijn kalenderdagen. De mail gaat op werkdagen om 10:00 naar het factuuradres van de klant, met het bedrag dat nog openstaat en de pdf erbij, en met een melding in het klantportaal. Na drie aanmaningen, of als een factuur meer dan 60 dagen te laat is, stopt het en krijgt kantoor een melding om zelf contact op te nemen, hooguit eens per 30 dagen.

Op de factuur zelf staat bij Opvolging de knop 'Verstuur herinnering', met de tekst en het adres erbij. Die werkt ook als het automatische versturen uit staat, vanaf de eerste dag na de vervaldatum.

**Waar:** gaat vanzelf · knop en wat er per factuur is verstuurd staat op `/admin/business/invoices/[id]` · `GET /api/cron/invoice-reminders?dryRun=1` (alleen kijken wie er een zou krijgen)
**Let op:** Een factuur in overleg of met gepauzeerde herinneringen krijgt niets. Het stuurt er hooguit 10 per keer, en een mail die werd geweigerd telt niet als aanmaning. Ook met de knop zitten er zeven dagen tussen twee aanmaningen, en na drie is het klaar.
<sub>`src/lib/domain/invoice-reminders.ts` · `src/app/api/cron/invoice-reminders/route.ts`</sub>

#### ZZP-facturen — chef-zelffacturen keuren 🟢 live

*ik wil de facturen die ZZP-chefs zelf insturen goedkeuren en afbetalen*

Elke factuur heeft een eigen pagina met daarnaast het goedgekeurde werk van die chef dat nog niet is betaald: uren met toeslag, correcties en declaraties. Je vinkt aan wat de factuur betaalt en typt de btw over. Vraagt de chef meer dan dat werk, dan kan goedkeuren alleen met een reden, die de chef niet leest. Bij afwijzen geef je een reden die de chef wel ziet. Aangevinkt werk komt daarna in geen payroll-batch en op geen tweede factuur. Elke keer dat iemand op kantoor zo'n PDF opent, komt dat in het logboek.

**Waar:** `/admin/business/chef-invoices` · `/admin/business/chef-invoices/[id]`
**Let op:** Staat helemaal los van de klantfacturatie. Beslissingen zijn atomair (guarded op status), worden ge-audit en sturen de chef een melding. PDF-links verschijnen alleen als R2 geconfigureerd is. Kijken vraagt het recht cockpit.read, goed- of afkeuren payroll.write en op betaald zetten payroll.pay. De pagina staat in het menu onder Uren & geld als Zzp-facturen. Goedgekeurde facturen kun je bundelen in een betaling, zie Betalingen hieronder. Zit een factuur in zo'n betaling, dan staat dat erbij en zet je hem niet los op betaald.
<sub>`src/app/(admin)/admin/business/chef-invoices/page.tsx` · `src/app/(admin)/admin/business/chef-invoices/[id]/page.tsx` · `src/lib/domain/chef-invoice-check.ts` · `src/lib/domain/chef-invoices.ts`</sub>

#### Chef-verzoeken: vakantiegeld, vrije dagen en declaraties 🟢 live

*ik wil een verzoek van een chef snel goed- of afkeuren*

Wachtrij met aanvragen voor vakantiegeld of vrije dagen en met declaraties. Je keurt goed of af, bij afkeuren met een reden die de chef leest, en de chef krijgt daar een melding van. Goedgekeurde vrije dagen staan meteen als niet beschikbaar in de agenda van de chef. Bij een declaratie open je de bon; ook dat komt in het logboek. Bij het goedkeuren kies je de dienst waar de kosten bij horen, en of de klant ze betaalt en voor welk bedrag.

**Waar:** `/admin/business/chef-requests` · de chef dient in op `/chef/declaraties`
**Let op:** Een goedgekeurde declaratie betaal je uit bij Payroll; een zzp-chef zet hem op de eigen factuur. Kosten die de klant betaalt, komen vanzelf op de volgende factuur. Ligt het bedrag voor de klant boven de declaratie, dan staat dat direct bij het veld. Het bedrag kan veranderen tot de factuur aan de klant vaststaat. Staat een chef in de vrije dagen nog ingepland, dan zie je die diensten; goedkeuren haalt de chef er niet af. Beslissen over vrije dagen vraagt het recht chefs.write, over een declaratie of het uitbetalen van vakantiegeld payroll.write. De pagina staat in het menu onder Uren & geld als Vakantie & declaraties.
<sub>`src/app/(admin)/admin/business/chef-requests/page.tsx` · `src/lib/domain/chef-requests.ts` · `src/lib/domain/expense-claims.ts`</sub>

#### Betalingen — zzp-chefs betalen met een bankbestand (SEPA) 🟢 live

*ik wil alle goedgekeurde chef-facturen in één keer betalen*

Vink goedgekeurde, onbetaalde chef-facturen aan en maak er één batch van met een uitvoerdatum. Van de batch download je een bankbestand (SEPA) dat je zelf bij je bank uploadt. Klik daarna op 'Bank heeft uitgevoerd' en de facturen staan op betaald. Chefs zonder geldig rekeningnummer staan apart, met de reden erbij. Een factuur kan maar in één batch zitten.

**Waar:** `/admin/business/betalingen` · `/admin/business/betalingen/[id]/sepa.xml`
**Let op:** Het systeem betaalt nooit zelf. Het eigen rekeningnummer vul je in bij Bedrijfsgegevens; zonder dat nummer komt er geen bankbestand. De uitvoerdatum is een dag waarop banken betalen. Zolang de bank niet heeft uitgevoerd kun je een batch annuleren; de facturen staan dan weer open. Bij het maken van het bankbestand kijkt het systeem of elke factuur nog openstaat, en anders komt er geen bestand. Kijken vraagt het recht payroll.read, al het andere payroll.pay. Het rekeningnummer van een chef komt binnen via het onboardingformulier.
<sub>`src/app/(admin)/admin/business/betalingen/page.tsx` · `src/app/(admin)/admin/business/betalingen/actions.ts` · `src/lib/domain/betaalbatch.ts` · `src/lib/sepa.ts`</sub>

#### Payroll — batches en CSV-export 🟢 live

*ik wil de goedgekeurde uren van een periode uitbetalen via de loonadministratie*

Kies een periode (standaard de vorige maand) en je ziet welke goedgekeurde uren meegaan. Een dienst hoort bij de Nederlandse dag waarop hij begint, net als op de factuur. Bij een chef die soms via payroll en soms met een eigen factuur werkt, vink je per dienst aan wat meegaat. Zzp-chefs gaan niet mee; zij staan eronder. Je ziet ook hoeveel diensten buiten de periode nog in geen batch zitten. Toeslagen zitten in de bedragen. Is een uurbriefje na een eerdere batch gecorrigeerd, dan gaat wat erbij komt vanzelf mee; wat er te veel is betaald vink je zelf aan. Ook goedgekeurde declaraties vink je hier aan, of je zegt dat ze al buiten het systeem zijn betaald. Van dit alles maak je een batch, daarvan download je de CSV (met puntkomma's, voor een Nederlandse Excel; elke download komt in het logboek), en daarna zet je de batch op geëxporteerd.

**Waar:** `/admin/business/payroll`
**Let op:** Een periode met een datum die niet bestaat, zoals 30 februari, wordt geweigerd met uitleg. In de CSV staan dag, begin en einde in Nederlandse tijd, zoals 2026-07-10 17:00. De kolom `regel_soort` zegt of een regel uren, een declaratie of een correctie is; de laatste kolommen `chef_toeslag_cents`, `client_toeslag_cents` en `toeslagen` zeggen hoeveel van het bedrag toeslag is. Een chef komt in een batch nooit onder nul. Zzp-chefs die zelf factureren betaal je via Betalingen. Een chef zonder ingevuld dienstverband gaat mee, met een aantekening erbij. Een concept kun je annuleren: de uren zijn dan weer vrij, en het oude CSV-bestand gebruik je niet meer. Geëxporteerd is definitief; aan de klant factureren kan daarna nog steeds. Er is nog geen koppeling met een loonpakket. Kijken vraagt het recht payroll.read, een batch maken, afsluiten of annuleren payroll.write en de CSV payroll.export. Tijdens 'Bekijk als' kun je geen batch maken, afsluiten of annuleren.
<sub>`src/app/(admin)/admin/business/payroll/page.tsx` · `src/app/(admin)/admin/business/payroll/actions.ts` · `src/lib/domain/payroll.ts`</sub>

#### Geld-aannames (belasting- en loontabel) 🟢 live `MONEY_EXPLAINER_ENABLED (de consument van deze waarden)`

*ik wil de percentages achter de geld-uitleg voor chefs zelf kloppend maken*

Owner-bewerkbare tabel met vakantiegeld%, effectieve loonheffing, extra inhouding zonder loonheffingskorting, ZZP-reservering inkomstenbelasting, Zvw-bijdrage, BTW en werkgeverslasten bovenop het cheftarief, plus een bronveld. Het wettelijk minimumloon per uur staat erboven en vul je niet zelf in: dat volgt een lijst met bedragen per ingangsdatum en past zichzelf aan. Elke opslag stempelt automatisch de datum 'laatst geverifieerd' en schrijft een audit-regel.

**Waar:** `/admin/business/money-assumptions`
**Let op:** De waarden voeden de Money Explainer voor chefs: controleer deze tabel voordat je MONEY_EXPLAINER_ENABLED aanzet. De werkgeverslasten voeden de marge-indicatie van de assistent. De lijst met minimumlonen staat in de code en moet daar elk half jaar worden aangevuld.
<sub>`src/app/(admin)/admin/business/money-assumptions/page.tsx` · `src/lib/business-settings.ts` · `src/lib/money.ts`</sub>

#### Tarieven per functie 🟢 live

*ik wil één keer vastleggen wat een sous-chef kost en verdient*

Per functie een uurtarief voor de klant en voor de chef, met de tariefmarge ernaast. Laat je bij een nieuwe dienst een tarief leeg, dan vult het systeem dat in vanaf deze lijst. Een tarief dat je zelf typt, verandert nooit. De assistent kent de lijst ook.

**Waar:** `/admin/business/tarieven`
**Let op:** Vul per functie beide tarieven in. Vul je er één in, dan vraagt het systeem om de andere en slaat het niets op. De lijst werkt alleen voor nieuwe diensten. Wijkt een tarief 15% of meer af van de norm, dan staat dat op de pagina van de dienst; het houdt niets tegen.
<sub>`src/app/(admin)/admin/business/tarieven/page.tsx` · `src/lib/domain/rate-card.ts` · `src/lib/domain/shifts.ts`</sub>

#### Toeslagen 🟢 live

*ik wil avond, weekend, feestdag en spoed automatisch laten meetellen*

Je maakt zelf regels: een tijdvak, bepaalde weekdagen, feestdagen of een spoedaanvraag, met een percentage voor de klant en een voor de chef. Gelden er meer regels tegelijk, dan wint die met de hoogste prioriteit; ze stapelen niet. Een tijdvak, een weekdag en een feestdag gelden op de Nederlandse klok, ook voor een dienst over middernacht en in de nachten dat de klok verspringt. Bij het goedkeuren van uren worden de bedragen berekend en vastgelegd. Daarna gaan ze vanzelf mee: als eigen regel op de factuur aan de klant, in de payroll-batch en de CSV, in de mail over goedgekeurde uren en in de bedragen die chef en klant zien. De chef ziet alleen de eigen toeslag, de klant alleen wat hij zelf betaalt.

**Waar:** `/admin/business/toeslagen`
**Let op:** De lijst is leeg opgeleverd. Zolang er geen regel aan staat, rekent het systeem niets. Een regel die je wijzigt geldt alleen voor uren die je daarna goedkeurt. Geef elke regel een eigen prioriteit. In de rapportages en in de schatting van het vakantiegeld tellen toeslagen nog niet mee, en een zzp-chef zet ze zelf op de factuur.
<sub>`src/app/(admin)/admin/business/toeslagen/page.tsx` · `src/lib/domain/surcharges.ts` · `src/lib/surcharges.ts`</sub>

#### Formulieren-bouwer 🟢 live

*ik wil de intake- en onboardingformulieren aanpassen zonder een developer*

Lijst van alle formulieren met slug, versie, doelgroep en status (concept/gepubliceerd/gearchiveerd); doorklikken opent de editor waarin je labels aanpast, velden verbergt of herordent en eigen velden toevoegt.

**Waar:** `/admin/business/forms` · `/admin/business/forms/[slug]`
**Let op:** Systeemvelden (BSN, IBAN, ID) liggen vast en kun je niet weggooien — alleen labelen. Lege lijst betekent dat de seed nog moet draaien (npm run db:seed:forms). Dat script vervangt ook verouderde standaardteksten en antwoordlijsten; wat kantoor zelf heeft aangepast, blijft staan, en een vraag of onderdeel dat kantoor heeft weggehaald komt niet terug. Gated op forms.write, dus ook planners komen erin.
<sub>`src/app/(admin)/admin/business/forms/page.tsx`</sub>

#### Prikbord — teamberichten 🟡 live achter vlag `BOARD_ENABLED`

*ik wil een aankondiging kwijt aan mijn chefs*

Bericht typen (max 4000 tekens), doelgroep kiezen (chefs of iedereen), eventueel vastpinnen, een afbeelding uploaden, en berichten weer los te pinnen of te verwijderen.

**Waar:** `/admin/business/board`
**Let op:** De admin-kant werkt altijd, maar chefs zien het prikbord pas als BOARD_ENABLED aanstaat — de pagina zegt dat er zelf bij, zodat je alvast berichten kunt klaarzetten. Bodies renderen als geëscapete tekst, nooit als HTML.
<sub>`src/app/(admin)/admin/business/board/page.tsx` · `src/lib/domain/board.ts`</sub>

#### Bedrijfsinstellingen 🟢 live

*ik wil automatiseringen voor het hele bedrijf aan- of uitzetten*

Bedrijfsbrede schakelaars in business_settings: de uren-herinneringen aan/uit, de beschikbaarheids-herinnering op donderdag aan/uit, en de dagelijkse briefing (aan/uit, uur van de dag, en per kanaal: app, e-mail, WhatsApp; dat laatste kanaal verstuurt nog niets). Elke wijziging wordt ge-audit.

**Waar:** `/admin/business/instellingen`
**Let op:** Verwar dit niet met /admin/account/instellingen (dat is per gebruiker). De Railway-worker leest dezelfde vlag rechtstreeks via SQL, dus de schakelaar werkt ook buiten de webapp om. Gated op settings.write (owner + super_admin).
<sub>`src/app/(admin)/admin/business/instellingen/page.tsx` · `src/lib/business-settings.ts`</sub>

#### Team — medewerkers en hun rechten 🟢 live

*ik wil een collega toevoegen en bepalen wat die mag*

Lijst van alle medewerkers met rol en status. Een nieuwe collega krijgt een uitnodiging per e-mail. Per persoon kies je de rol, en daarbovenop geef je losse rechten of neem je ze weg.

**Waar:** `/admin/business/team` · `/admin/business/team/[id]`
**Let op:** Je kunt niemand meer rechten geven dan je zelf hebt. Een account uitschakelen of een e-mailadres wijzigen doet de systeembeheerder op `/admin/system/users`.
<sub>`src/app/(admin)/admin/business/team/page.tsx` · `src/app/(admin)/admin/business/team/[id]/page.tsx` · `src/lib/rbac/manage.ts`</sub>

#### Je eigen instellingen en inlogbeveiliging 🟢 live

*ik wil het systeem instellen zoals ik werk, en mijn account goed beveiligen*

Voor jezelf bepaal je vanaf wanneer een open dienst kritiek heet, met welke weergave het rooster opent en hoe de vervolgstappen heten. Je stelt ook inloggen in twee stappen in en bewaart je herstelcodes. Een nieuwe medewerker loopt bij de eerste keer door een korte stap-voor-stap-uitleg met wachtwoord, tweede stap en herstelcodes. Wil je je wachtwoord wijzigen, dan vul je eerst je huidige wachtwoord of een code in. Heb je een nieuwe telefoon, dan zet je de tweede stap uit met een code of een herstelcode en stel je hem meteen opnieuw in; zolang dat niet gebeurd is, gaat er verder niets open.

**Waar:** `/admin/account/instellingen` · `/admin/account/2fa` · `/admin/account/setup`
**Let op:** Dit geldt alleen voor je eigen account. Tijdens 'Bekijk als' kun je het wachtwoord, de tweede stap en de meldingen van een ander niet wijzigen. Je ziet welke berichten naar jou gaan en zet uit wat je niet wilt horen; dat geldt voor mail, app en push. Krijg je maar een deel van een soort bericht, dan staat er welk deel. Zet iedereen hetzelfde uit, dan krijgen de eigenaren het toch. Privacyverzoeken en storingen kun je niet uitzetten. Wie een interne mail krijgt, staat op `/admin/system/notifications`. Instellingen voor het hele bedrijf staan op `/admin/business/instellingen`.
<sub>`src/app/(admin)/admin/account/instellingen/page.tsx` · `src/app/(admin)/admin/account/2fa/page.tsx` · `src/lib/own-credentials.ts`</sub>

#### Systeem-dashboard (super_admin command center) 🟢 live

*ik wil weten of het platform gezond is en wat het kost*

Gezondheidsrij per onderdeel met hoeveel achtergrondtaken er lopen, een systeem-aandachtslijst (kapotte en late onderdelen · errors · outbox · privacy-SLA · webhooks), verbruik & kosten (e-mail live, WhatsApp handmatig, AI indicatief), recente errors, KPI-strip (gebruikers totaal/actief, audit-regels 24u, webhook-fouten 7d, laatste gelukte backup, laatste payroll) en AI-gebruik/feedback-samenvatting.

**Waar:** `/admin/system`
**Let op:** Lees-only (fase A); het 'Bekijk als'-paneel hier is nog uitgeschakeld. Meekijken start je op `/admin/system/users`. CSP-rapportbeacons zitten wél in error_log maar worden expres uit de 'open errors' KPI gefilterd, anders lijkt telemetrie op storingen.
<sub>`src/app/(admin)/admin/system/page.tsx` · `src/lib/domain/system-intel.ts`</sub>

#### Gebruikersbeheer 🟢 live

*ik wil zien wie een account heeft, en toegang geven, aanpassen of intrekken*

Lijst van alle gebruikers met e-mail, naam, soort (intern/chef/klant), status, rollen, of er een wachtwoord staat, of TOTP aanstaat en wanneer ze voor het laatst succesvol inlogden (afgeleid uit auth.signin in het audit-log). Per gebruiker kun je het account activeren of uitschakelen, het login-e-mailadres wijzigen, 2FA resetten, rollen toekennen en rechten per persoon aanpassen. Een nieuwe collega nodig je hier ook uit. Met 'Bekijk als' kijk je mee in het account van iemand anders.

**Waar:** `/admin/system/users` · `/admin/system/users/[id]` · `/admin/system/users/new`
**Let op:** Dit is het scherm voor de systeembeheerder. Als eigenaar beheer je je eigen mensen op `/admin/business/team`. Rollen en losse rechten gelden alleen voor medewerkers, niet voor chefs en klanten. Na activeren zegt de pagina of de welkomstmail is verstuurd en of het account al actief was; een collega krijgt daarbij geen mail. 'Bekijk als' werkt alleen voor actieve accounts die geen super_admin zijn. Meekijken stopt met de knop Stop, na een uur, of als je uitlogt, en geldt alleen voor wie het startte. Je ziet dan niet de herinneringen aan de eigen taken en afspraken van die persoon, en kunt ze niet op gelezen zetten.
<sub>`src/app/(admin)/admin/system/users/page.tsx` · `src/app/(admin)/admin/system/users/[id]/page.tsx` · `src/lib/rbac/manage.ts`</sub>

#### Rollen & rechten 🟢 live

*ik wil bepalen wat een planner (of een nieuwe rol) wel en niet mag*

Maak een rol aan (key, label, omschrijving) en vink per rol de rechten aan uit de catalogus, gesplitst in systeem- en business-rechten. Opslaan werkt direct: elke gebruiker met die rol leest bij zijn volgende request de nieuwe rechten.

**Waar:** `/admin/system/roles`
**Let op:** Rechten per persoon (toekennen of intrekken, intrekken wint altijd) pas je niet hier aan maar op `/admin/business/team/[id]` of `/admin/system/users/[id]`. super_admin houdt sowieso alles en kan zichzelf niet buitensluiten. De AI-assistent erft exact deze rechtenset, nooit meer.
<sub>`src/app/(admin)/admin/system/roles/page.tsx` · `src/lib/rbac/catalog.ts` · `src/lib/rbac/manage.ts`</sub>

#### Audit-log 🟢 live

*ik wil kunnen aantonen wie wat wanneer heeft gedaan*

Doorzoekbaar audit-overzicht, filterbaar op resource, actie (bevat-zoek), gebruiker (e-mail) en periode in dagen; toont actie, resource + id, tijdstip, gebruiker en IP.

**Waar:** `/admin/system/audit`
**Let op:** Harde limiet van 200 regels — een brede filter kapt stilletjes af; er is geen paginering en geen export.
<sub>`src/app/(admin)/admin/system/audit/page.tsx`</sub>

#### Privacyverzoeken (AVG) 🟢 live

*ik wil geen AVG-termijn overschrijden*

Cockpit voor inzage-/verwijderverzoeken met tellers voor open, te laat, binnen 7 dagen te verlopen en wachtend-op-identificatie; filterbaar en met dagen-tot-deadline per regel. Verzoeken die buiten het portaal binnenkomen voer je in via /new.

**Waar:** `/admin/system/privacy-requests` · `/admin/system/privacy-requests/new`
**Let op:** Een verzoek moet klaar zijn op de dertigste kalenderdag; op die dag is het nog niet te laat. Een verlenging loopt tot het einde van de dag die je kiest. De datum staat in dueDate op de rij; identiteit-niet-geverifieerd is een aparte, expliciet gemarkeerde categorie. Ook hier een cap van 200 rijen.
<sub>`src/app/(admin)/admin/system/privacy-requests/page.tsx`</sub>

#### Retentiebeleid (bewaartermijnen) 🟡 live achter vlag `RETENTION_ENABLED + RETENTION_DRY_RUN`

*ik wil per soort gegeven vastleggen hoe lang we het bewaren en waarom*

Bewerkbare matrix van bewaartermijnen per entiteit met bewaartermijn, wettelijke grondslag en omschrijving, plus de live-status van de opruimvangrails.

**Waar:** `/admin/system/retention`
**Let op:** Een verwijderde chef of klant wordt na de bewaartermijn alleen opgeruimd als er geen uren, beoordelingen of boekhouding meer aan hangen (facturen, declaraties, betalingen), en bij een chef ook geen diensten en geen goedgekeurd vakantiegeld. Een termijn die niet te lezen is, ruimt niets op. Het beleid vastleggen kan nu; het daadwerkelijke opruimen draait op Railway en is DUBBEL gated (RETENTION_ENABLED aan én RETENTION_DRY_RUN uit). De pagina toont de vlaggen zoals de webserver ze ziet — de worker leest zijn eigen kopie, dus die twee kunnen theoretisch verschillen.
<sub>`src/app/(admin)/admin/system/retention/page.tsx` · `workers/retention.ts`</sub>

#### Notificatie-routering 🟢 live

*ik wil bepalen wie op kantoor wat te horen krijgt*

Per gebeurtenis kies je wie op kantoor het hoort, per mail of als melding in de app. Je vult adressen in met een komma of spatie ertussen. Laat je het leeg, dan gaat het naar alle actieve eigenaren (een storing naar alle actieve super admins, een privacyverzoek naar allebei). Zet je een gebeurtenis uit, dan gaat er niets naar die mensen. Wie het toch nog hoort, zoals wie mag plannen, de mensen van een mailbox of de eigenaren in de app, staat er op de pagina bij. Opslaan bewaart alleen wat je wijzigde; heeft een collega intussen dezelfde lijst gewijzigd, dan wordt er niets opgeslagen en zegt de pagina dat. De pagina laat per gebeurtenis zien wie het nu krijgt en wie het laatst iets wijzigde.

**Waar:** `/admin/system/notifications`
**Let op:** Een wijziging werkt binnen een minuut. Is iemands account uitgezet, dan telt dat adres niet meer mee. Een gekozen adres zonder account kan geen melding in de app krijgen; blijft er zo niemand over, dan krijgen de mensen hem die hem ook krijgen als je niemand kiest. Een nieuwe aanvraag of aanmelding waarover geen mail uitging, ook als je die mail hebt uitgezet, komt altijd bij de eigenaren in de app. Is er helemaal niemand om iets aan te vertellen, dan staat dat op de foutenpagina. Elk formulier van de site kan eigen ontvangers hebben; zonder eigen ontvangers gelden die van een aanvraag of aanmelding.
<sub>`src/app/(admin)/admin/system/notifications/page.tsx` · `src/lib/notifications.ts`</sub>

#### Inboxen & inbox-toegang 🟢 live

*ik wil dat een planner alleen de mailbox ziet die van hem is*

Definieer de vastgelegde mailboxen (planning@, persoonlijke adressen van de eigenaren, …) en wijs per mailbox toe welke medewerker toegang heeft. Berichten filtert hierop en inkomende meldingen gaan naar de leden van de gematchte inbox.

**Waar:** `/admin/system/inboxen`
**Let op:** Rollen zijn NIET hetzelfde als inboxen. Belangrijk gedrag: zolang er geen enkele inbox is geconfigureerd, ziet iedereen met toegang alles — de afscherming begint pas te werken zodra je de eerste inbox aanmaakt. Alleen het hele adres telt: wie an@ mag zien, ziet geen mail voor jan@. Mail aan een adres dat hier niet staat, zien alleen de eigenaren en de super_admin. Heeft een mailbox geen actieve leden, dan krijgt kantoor een melding, maar zonder afzender en onderwerp voor wie de mailbox niet mag zien. Voor je een inbox verwijdert, staat er wat dat doet. Alleen super_admin (system.write).
<sub>`src/app/(admin)/admin/system/inboxen/page.tsx` · `src/lib/domain/inboxes.ts`</sub>

#### Health-check 🟢 live

*ik wil bij een storing binnen 10 seconden weten welk onderdeel stuk is*

Per onderdeel (database, mail versturen en ontvangen, bestanden, pushberichten, WhatsApp, assistent, reservekopie en de achtergronddienst) en per achtergrondtaak één regel: werkt, te laat, stuk, nog nooit gewerkt of niet ingeschakeld. Erbij staat wanneer het voor het laatst goed ging en wat je eraan doet.

**Waar:** `/admin/system/health` · `/api/health` (antwoordt 503 als de database niet reageert)
**Let op:** Iets heet hier pas 'werkt' als dat bewezen is: een antwoord van dit moment, of een geslaagde keer die niet te lang geleden is. Een ingevulde sleutel is niet genoeg. Houdt de echte site alle mail tegen door een verkeerde `APP_ENV`, dan staat dat er, met wat je moet instellen.
<sub>`src/app/(admin)/admin/system/health/page.tsx` · `src/lib/integrations/health-report.ts`</sub>

#### Alarm als er iets stuk is 🟡 live achter vlag `HEALTH_ALERTS_ENABLED`

*ik wil het horen als er iets stilvalt, ook als ik niet kijk*

Elk kwartier kijkt het systeem naar dezelfde onderdelen als de Health-check. Is er iets belangrijks stuk of te laat, dan krijgen de mensen die je bij storingen hebt gekozen een mail en een melding, hooguit één keer per dag per probleem, en één regel als het voorbij is. Niemand gekozen betekent alle actieve super admins.

**Waar:** `GET /api/cron/health-check` · wie het hoort kies je op `/admin/system/notifications` (storing in het systeem)
**Let op:** Zowel Railway als Vercel start deze controle. Daardoor valt ook een stilgevallen achtergronddienst op, binnen ongeveer vijf kwartier, en dat telt als één probleem. Wordt de mail geweigerd, dan probeert het systeem het bij elke controle opnieuw. Ligt de database eruit, dan is die keuze niet te lezen en gaat er rechtstreeks een mail naar het beheeradres uit de instellingen. Zet je de gebeurtenis zelf uit, dan komt er geen mail en geen melding; alleen die ene mail over de database gaat dan nog uit.
<sub>`src/lib/integrations/health-alerts.ts` · `src/app/api/cron/health-check/route.ts`</sub>

#### Errors 🟠 half af

*ik wil zien of er iets stuk is gegaan voor een gebruiker*

De laatste 100 applicatiefouten uit error_log met melding, stacktrace, ernst, URL, tijdstip, of hij is opgelost, en welke gebruiker hem raakte.

**Waar:** `/admin/system/errors`
**Let op:** Ingebouwde Sentry-vervanger, maar expliciet 'Phase 0': geen paginering en geen knop om een fout als opgelost te markeren, terwijl het dashboard wél op resolvedAt telt.
<sub>`src/app/(admin)/admin/system/errors/page.tsx`</sub>

#### Webhooks-inspecteur 🟢 live

*ik wil zien of binnenkomende koppelingen het doen en een bericht opnieuw verwerken*

De laatste honderd berichten van andere systemen, met doorklik naar de ruwe inhoud en de mogelijkheid om ze opnieuw te verwerken.

**Waar:** `/admin/system/webhooks`
**Let op:** De knoppen om het oude formulier te testen staan er alleen als `JOTFORM_WEBHOOK_SECRET` is ingevuld.
<sub>`src/app/(admin)/admin/system/webhooks/page.tsx`</sub>

#### E-mailsjabloon-galerij 🟢 live

*ik wil zien hoe een mail eruitziet vóór een klant of chef hem krijgt*

De inloglink, het dienstvoorstel aan de chef, de bevestiging aan de klant, het voorstel voor een nieuwe bevestiging met tarief en voorwaarden, de portaaluitnodiging en de factuur, met voorbeeldgegevens, het onderwerp en uitleg wanneer de mail uitgaat. Elk voorbeeld heeft ook een eigen adres. De andere mails staan hier nog niet in.

**Waar:** `/admin/system/emails` · `/api/admin/emails/[template]` (losse preview)
**Let op:** De bevestiging met tarief en voorwaarden wacht op een jurist en hoort bij `CLIENT_TERMS_ENABLED`. Alleen bekijken: de teksten wijzig je in de sjablonen in `src/emails/`, niet hier. De lijst wordt met de hand bijgehouden, dus een nieuw sjabloon verschijnt niet vanzelf. Voorbeelden van de andere mails maak je met een script, zie [de gids voor mailteksten](docs/EMAIL_TEMPLATES.md).
<sub>`src/app/(admin)/admin/system/emails/page.tsx` · `src/emails/`</sub>

> **Gaten in dit gebied**
> - De error-log is alleen-lezen: er is geen knop om een fout op te lossen.
> - Het 'Bekijk als'-paneel op het systeem-dashboard is nog uitgeschakeld. Meekijken werkt wel, vanaf /admin/system/users.
> - Instellingen staan verspreid: /admin/account/instellingen (per gebruiker), /admin/business/instellingen (bedrijf), /admin/business/money-assumptions (geldtabel), /admin/business/tarieven, /admin/business/toeslagen, /admin/business/bedrijfsgegevens, plus env-vlaggen die je alleen buiten de app kunt zetten.

---

## Voor Maarten — de cijfers

#### Vooruit-stuurgetallen (vulgraad, time-to-fill, geboekte omzet) 🟢 live
*ik wil weten of volgende week gedekt is, hoe snel we vullen en wat er al geboekt staat*
Drie kaarten op Inzichten + in het AI-rapport (`reports.platform_kpi`): vulgraad komende 7 dagen (gecapt per dienst), mediaan/p90 aanvraag→bevestigd over 90 dagen, en geboekte omzet 30 dagen vooruit (diensten zonder tarief tellen als €0 en worden genoemd). Eén definitie in `src/lib/domain/kpi-baselines.ts`.
**Waar:** `/admin/business/insights` · assistent: "hoe staat volgende week ervoor?"

#### Contributiemarge-indicatie per dienst 🟢 live
*ik wil weten wat een dienst écht oplevert, niet alleen het tariefverschil*
`shifts.margin` rekent nu met werkgeverslasten bovenop het cheftarief (percentage instelbaar op de geld-aannames-pagina, default 30%). De assistent zegt erbij wat er níet in zit (reiskosten, no-show, oninbaar).
**Waar:** assistent ("wat is de marge op …") · `/admin/business/money-assumptions`


Wat het systeem over de business kan vertellen. Definities staan in [docs/METRICS.md](docs/METRICS.md).

#### Nachtelijke KPI-snapshot (het fundament) 🟢 live

*ik wil dat mijn cijfers elke ochtend kloppen zonder dat iemand iets bijhoudt*

Worker schrijft per dag één rij per actieve chef en per actieve klant met uren, loon, omzet, marge, afgeronde diensten, ratings, betrouwbaarheidstellers en reactietijden. Dagen zijn Nederlandse dagen. Elke nacht schrijft hij de laatste 35 dagen opnieuw, zodat een late goedkeuring, een teruggedraaide urenregel of een annulering alsnog meetelt; een datum opnieuw draaien kan geen kwaad. Elke maat is additief op zijn eigen natuurlijke datum, zodat elke periode een SUM is.

**Waar:** `Railway cron 00:30 Europe/Amsterdam via workers/supervisor.ts` · `npx tsx workers/metrics-snapshot.ts --date=YYYY-MM-DD` · `--backfill=N`
**Let op:** Formules: chef revenue = Σ round(worked_minutes/60 × client_rate_cents), pay = Σ round(worked_minutes/60 × chef_rate_cents), margin = revenue − pay. Klant: spend/chef_pay identiek, slots_count = Σ headcount van afgesproken shifts die die dag starten (geen aanvragen, geen geannuleerde), filled_slots = placements met status confirmed\|completed, **per dienst afgetopt op headcount** — één definitie, zie [docs/METRICS.md](docs/METRICS.md#filled-slot). Rijen van vóór 2026-07-26 gebruikten de ongecapte telling en kunnen >100% geven. approval_sla_minutes = admin_approved_at − client_signed_at, dus onze eigen goedkeursnelheid, niet de tekensnelheid van de klant. Een wijziging van meer dan 35 dagen terug komt pas in de cijfers na een run met `--backfill`. Valt de taak uit, dan tonen de geldcijfers nul; of hij op tijd draaide zie je op `/admin/system/health`.
<sub>`workers/metrics-snapshot.ts`</sub>

#### Omzet, uurtarief chefs en tariefmarge: laatste 7 dagen, laatste 30 dagen, dit jaar 🟢 live

*ik wil in één blik zien wat ik deze week, deze maand en dit jaar heb omgezet en overhoud*

Drie geldvensters uit chef_metrics_daily, in hele Nederlandse dagen tot en met gisteren. Tariefmarge = omzet min het uurtarief van de chef; toeslagen, werkgeverslasten, onkosten en vaste kosten zijn er nog niet af, en dat staat eronder. Omzet is zonder toeslagen, doorbelaste kosten, correcties en annuleringskosten. Ook staat er hoeveel gewerkte uren nog niet zijn goedgekeurd, wat die waard zijn en op wie ze wachten: de chef, de klant of kantoor.

**Waar:** `/admin/business` · `/admin/business/reporting` · `/admin/business/insights` · `AI-tool business.overview`
**Let op:** Gelezen uit de snapshot, dus maximaal een dag oud. Uren tellen pas mee als kantoor ze heeft goedgekeurd, op de dag van die goedkeuring.
<sub>`src/lib/domain/platform-rollups.ts` · `src/lib/ai/read-model/business.ts` · `src/components/dashboard/MoneyStrip.tsx`</sub>

#### Bezettingsgraad per rol en per segment (gerealiseerd, 30 dagen) 🟢 live

*ik wil weten welk deel van de gevraagde plekken ik daadwerkelijk heb gevuld en bij welke rollen ik faal*

Live query over afgesproken shifts in de laatste 30 hele Nederlandse dagen: slots = Σ headcount, filled = least(aantal placements confirmed\|completed, headcount). Aanvragen en geannuleerde diensten tellen niet mee. rate = filled/slots, ook uitgesplitst per rol en per segment, plus een totaal. Ernaast staat hoeveel diensten zijn geannuleerd en hoe vaak een chef niet kwam opdagen.

**Waar:** `/admin/business/insights` · `/admin/business/reporting (Bezetting-tegel)` · `AI-tool business.overview`
**Let op:** Live, niet gecached — elke paginaload draait vier queries. Kijkt alleen ACHTERUIT naar reeds gestarte shifts; er is geen vooruitkijkende fill rate op deze plek (dat doet demand.forecast apart, met een andere definitie: daar telt alleen 'confirmed', hier ook 'completed'). Niet komen opdagen telt alleen als kantoor het zo meldt met 'Chef valt uit'; dat kan tot een uur na het einde van de dienst.
<sub>`src/lib/domain/platform-rollups.ts` · `src/lib/domain/report-definitions.ts`</sub>

#### Capaciteitsbenutting (expliciete schatting) 🟢 live

*ik wil een gevoel hebben of mijn chefbestand vol zit of leegloopt*

utilizationPct = gewerkte uren (30d) / (actieve chefs × 32 uur/chef/week × 30/7), afgerond. De aanname van 32 u/chef/week wordt in de UI letterlijk getoond met de tekst dat er geen harde beschikbaarheidsdata is.

**Waar:** `/admin/business/insights`
**Let op:** Geen gemeten getal. `chef_availability` slaat GEBLOKKEERDE datums op, geen capaciteit, dus echte benutting is met de huidige tabellen onmogelijk. 'Actieve chefs' hier = chefs die uren logden in 30 dagen (niet de rosterstatus 'active'), wat de noemer vertekent: hoe meer chefs stilzitten, hoe HOGER het benuttingspercentage lijkt.
<sub>`src/lib/domain/platform-rollups.ts`</sub>

#### Omzet-, marge- en bezettingstrend per week of maand 🟢 live

*ik wil zien of het beter of slechter gaat dan vorige week/maand, niet alleen hoe het nu staat*

Aggregeert client_metrics_daily met date_trunc naar ±13 weken of 12 maanden; lege buckets worden met nullen gevuld zodat een stille week als dip leest en niet als gat. Het laatste punt is de lopende week of maand, tot en met gisteren, en is zo gemarkeerd. Per punt: revenueCents, marginCents, slots, filled, fillRate = filled/slots (null bij 0 slots).

**Waar:** `/admin/business/reporting?range=week|month` · `AI-tool reports.platform_kpi`
**Let op:** Deze trend leest client_metrics_daily, terwijl de MoneyStrip erboven op DEZELFDE pagina chef_metrics_daily leest. Beide horen gelijk te zijn (zelfde bron-uren), maar het zijn twee onafhankelijke aggregaties — bij een gedeeltelijk gefaalde snapshot kunnen ze uiteenlopen zonder waarschuwing.
<sub>`src/lib/domain/reporting.ts` · `src/lib/ai/read-model/kpi.ts` · `src/components/dashboard/TrendChart.tsx`</sub>

#### Uitschieter-signaal op omzet en marge 🟢 live

*ik wil niet zelf grafieken hoeven lezen; zeg het me als er iets raars gebeurt*

detectSwing vergelijkt de laatste twee hele weken of maanden en noemt ze bij naam; de lopende telt niet mee. Meldt alleen als de vorige bucket materieel is (≥ €250, oftewel prev ≥ 25.000 cent) EN de verandering ≥ 30% is. Verschijnt als gekleurde banner boven de rapportagepagina en als zin in de AI-samenvatting.

**Waar:** `/admin/business` · `/admin/business/reporting (banner)` · `AI-tool reports.platform_kpi`
**Let op:** Maanden worden als kalendermaand vergeleken, dus soms 28 tegen 31 dagen.
<sub>`src/lib/domain/reporting.ts`</sub>

#### Omzet en marge per klant 🟢 live

*ik wil weten welke hotels het meeste opbrengen en hoeveel ik aan ze verdien*

Sommeert client_metrics_daily over een venster (90d bij weekweergave, 365d bij maandweergave; AI-rapport 90d), top N op omzet, met detail '<x>% bezet'. Rijen met omzet 0 vallen weg.

**Waar:** `/admin/business/reporting (Omzet per klant)` · `AI-tool reports.clients (PDF)` · `AI-tool clients.loss_making`
**Let op:** Bezetting komt uit filled_slots/slots_count; sinds 2026-07-26 per dienst afgetopt, dus alleen historische rijen kunnen nog >100% geven. Limit 10 op de pagina, 25 in het PDF, 200 in de verlieslatende-analyse.
<sub>`src/lib/domain/reporting.ts` · `src/lib/ai/read-model/report-clients.ts`</sub>

#### Omzet en marge per chef 🟢 live

*ik wil weten welke chefs mijn omzet dragen en wat ik aan ze overhoud*

Sommeert chef_metrics_daily over het venster, top N op omzet, detail '<x> u · <n> diensten' (uren = minuten/60 afgerond).

**Waar:** `/admin/business/reporting (Omzet per chef)` · `AI-tool reports.chefs (PDF, 90 dagen, top 25)`
**Let op:** Marge per chef is puur de tariefspread; reiskostenvergoeding, werkgeverslasten en no-show-kosten zitten er niet in, dus dit is geen dekkingsbijdrage.
<sub>`src/lib/domain/reporting.ts` · `src/lib/ai/read-model/report-chefs.ts`</sub>

#### Verlieslatende klanten 🟢 live

*ik wil weten bij welke klant ik geld toelegt*

Filtert de klant-breakdown (standaard 30 dagen, top 200) op marginCents < 0 en sorteert meest-verlieslatend eerst; geeft naam, omzet, marge in hele euro's.

**Waar:** `AI-tool clients.loss_making (chat)`
**Let op:** Alleen in de chat — geen pagina. Omdat de marge de reiskosten negeert, mist deze lijst precies de klanten die door verre reizen net onder nul duiken; omgekeerd kan een klant met veel eigen-vervoer-chefs onterecht 'gezond' lijken.
<sub>`src/lib/ai/read-model/kpi.ts` · `src/lib/ai/tools/kpi.ts`</sub>

#### Nog te factureren per klant 🟢 live

*ik wil weten hoeveel geld er goedgekeurd klaarstaat maar nog niet gefactureerd is*

Per klant wat is goedgekeurd en nog op geen factuur staat: uren met toeslag, doorbelaste kosten en correcties op eerdere uren, met het bedrag zonder btw en de oudste dienstdatum. Verschijnt als klikbare amberkleurige nudge naar /admin/business/invoices en als AI-antwoord.

**Waar:** `/admin/business/reporting (nudge)` · `AI-tool invoicing.unbilled`
**Let op:** Live query. Meetellen doen uren die zijn goedgekeurd of al naar payroll geëxporteerd, en die op geen geldige factuur staan. Een geannuleerde factuur telt niet.
<sub>`src/lib/ai/read-model/kpi.ts` · `src/lib/domain/invoicing.ts`</sub>

#### Handtekening-achterstand per klant 🟢 live

*ik wil weten welke klanten hun uurbriefjes laten liggen en hoe lang al*

Eén gegroepeerde live query over shift_hours: pending = count(*) filter (client_signed_at IS NULL AND submitted_at IS NOT NULL), plus max wachttijd in dagen (now() − submitted_at). Gesorteerd op meeste openstaand.

**Waar:** `AI-tool clients.signoff_backlog (chat)`
**Let op:** Alleen chat, geen pagina en geen automatische escalatie op basis van de wachttijd. De query groepeert over ALLE shift_hours-historie zonder venster; bij groei wordt dit een full scan.
<sub>`src/lib/ai/read-model/kpi.ts`</sub>

#### Chefs met afhaak-risico 🟢 live

*ik wil weten welke goede chefs stil gevallen zijn voordat ik ze kwijt ben*

Wraps getReactivationChefs uit intel: chefs met een afgerond trackrecord die al langere tijd niet zijn ingezet, met dagen sinds laatste dienst en aantal afgeronde diensten, langst-inactief eerst.

**Waar:** `AI-tool chefs.at_risk` · `/admin/business/reporting (DaglijstCard)`
**Let op:** Een LIJST, geen churn-percentage: je ziet wie stil is, niet of het er meer of minder worden dan vorige maand. De drempel zit in intel.ts (niet gelezen); de insights-pagina gebruikt een aparte 30-dagen-definitie voor 'churnRiskCount'.
<sub>`src/lib/ai/read-model/kpi.ts` · `src/lib/domain/intel.ts`</sub>

#### Margeschatting per shift (inclusief reiskosten) 🟢 live

*ik wil bij het inplannen van een chef zien of deze dienst geld oplevert*

estimateMargin = klanttarief × uren − cheftarief × uren − reiskosten retour. Reiskosten = hemelsbrede afstand × 1,3 wegfactor × 2 (retour) × cent/km per vervoerswijze (auto 23, motor 21, e-bike 5, OV/geen 18). Toon: negative bij <0, low bij <15% marge, anders ok.

**Waar:** `/admin/business/shifts/[id]` · `planbord (roster/planbord/actions.ts)` · `OpenShiftDrawer op het dashboard`
**Let op:** Dit is de ENIGE plek waar reiskosten in de marge zitten, en het is een vooraf-schatting op basis van geplande uren. Zodra de dienst gedraaid is, verdwijnt de reiscomponent: de snapshot en dus alle rapportage rekenen weer zonder reis. Gevolg: shift-marge en rapportage-marge zijn per definitie verschillende getallen en niemand ziet vooraf-vs-achteraf.
<sub>`src/lib/domain/travel.ts` · `src/lib/ai/read-model/staffing.ts` · `src/lib/domain/fill-blockers.ts`</sub>

#### Overpromise-score per klant (beloofd vs. waargemaakt) 🟢 live

*ik wil weten welke hotels structureel meer beloven dan ze waarmaken, met bewijs*

Over de laatste 90 dagen (instelbaar 14–365) per klant: uitloop = gewerkte minuten − geplande minuten; overrunRate = aandeel shifts met uitloop ≥ 45 min; offBrief/noBreak/wontReturn = aandeel van de shifts MET clock-out-review waarin de chef aangaf dat de brief niet klopte / geen pauze / niet terug wil. Score = round(100 × min(1, 0,35×uitloop + 0,25×offBrief + 0,20×geenPauze + 0,20×nietTerug)). Klanten met <3 afgeronde shifts vallen weg.

**Waar:** `/admin/business/overpromise?d=30|90|180|365` · `AI-tool clients.overpromise` · `AI-tool reports.planned_vs_actual (laatste 36 uur, per shift)`
**Let op:** AVG-veilig: alleen labels, percentages en steekproefgrootte, nooit chefnaam of vrije tekst. Live query zonder cache over alle shift_hours in het venster. De drie review-percentages delen door het aantal REVIEWS, niet door shifts — bij één review met één klacht staat er 100% en dat wordt in de score even zwaar meegewogen als bij twintig reviews. De weging (0,35/0,25/0,2/0,2) is een keuze in code, nergens instelbaar.
<sub>`src/lib/ai/read-model/overpromise.ts` · `src/lib/ai/tools/overpromise.ts` · `src/app/(admin)/admin/business/overpromise/page.tsx`</sub>

#### Kwaliteitstrend van chefs (dalende beoordelingen + herhaal-mismatches) 🟢 live

*ik wil zien welke chef achteruit gaat en welke chef-klantcombinatie ik niet meer moet maken*

Venster 90 dagen: recent = laatste 30 dagen, prior = de 60 daarvoor. Richting = 'dalend' bij recent ≤ prior − 0,5 ster, 'stijgend' bij ≥ prior + 0,5, anders stabiel; minder dan 3 beoordelingen = 'te weinig data'. Daarnaast herhaal-lage paren: dezelfde chef × dezelfde klant met ≥2 beoordelingen van ≤3 sterren.

**Waar:** `AI-tool ratings.trends (chat)`
**Let op:** Geen enkele UI-pagina; bestaat alleen als chat-antwoord. Intern-only (ratings zijn V1 intern). Laadt alle ratings van 90 dagen in geheugen en vouwt in JS.
<sub>`src/lib/ai/read-model/rating-trends.ts`</sub>

#### Vraagprognose per week en rol (waar kom ik chefs tekort) 🟢 live

*ik wil vooruit zien in welke week ik welke rol tekort kom, zodat ik kan werven*

Live over de komende diensten (geen open aanvragen, geen geannuleerde) in de rest van deze week en de N hele weken daarna (AI: 6, planningspagina: 2), gegroepeerd op ISO-week × rol: needed = Σ headcount, filled = plekken met een bevestigde of gewerkte chef (nooit meer dan gevraagd), open = needed − filled. Toont alleen regels met open > 0, per week het grootste gat eerst. Van de lopende week telt alleen wat nog komt.

**Waar:** `/admin/planning` · `AI-tool demand.forecast`
**Let op:** Expliciet GEEN voorspelling: het zijn de al ingeboekte shifts en hun huidige vulstatus. Er zit dus geen seizoenspatroon, geen historische vraaggroei en geen omzetwaarde bij (open plekken worden niet in euro's vertaald). 'Gevuld' betekent hier hetzelfde als in de bezettings-KPI.
<sub>`src/lib/ai/read-model/demand-forecast.ts` · `src/lib/ai/tools/demand.ts` · `src/lib/domain/report-definitions.ts`</sub>

#### 48-uurs vooruitblik (onderbezetting + uitvalrisico) 🟡 live achter vlag `KPI_FORECAST_ENABLED (zonder de vlag is de sectie onzichtbaar)`

*ik wil vanochtend weten of ik de komende twee dagen een gat heb*

Toont open plekken per rol in de komende 48 uur plus hoeveel chefs de laatste 120 dagen nog werkten en nu meer dan 30 dagen stil zijn. Nadrukkelijk gelabeld als 'projectie'.

**Waar:** `/admin/business/insights (alleen als de vlag aan staat)`
**Let op:** Overlapt inhoudelijk met demand.forecast (dat wél live is); beide tellen een plek op dezelfde manier als gevuld. Diensten die alleen in het oude systeem staan, tellen niet mee: een chef die daar nog ingepland staat, kan hier als stil tellen.
<sub>`src/lib/domain/forecast.ts` · `src/app/(admin)/admin/business/insights/page.tsx`</sub>

#### Ranglijsten (top verdieners, drukste, betrouwbaarste, best beoordeeld, grootste klanten) 🟢 live

*ik wil zien wie mijn beste chefs en grootste klanten zijn*

Vijf leaderboards over een venster van hele dagen (insights: 90 dagen top 5; rapportage: 90 of 365 dagen top 5) uit de snapshot-tabellen. 'Zegt het vaakst ja op een voorstel' en 'best beoordeeld' hebben een ondergrens van 5 voorstellen resp. 5 reviews, met expliciete lege-staat-tekst.

**Waar:** `/admin/business/insights` · `/admin/business/reporting`
**Let op:** 'Best beoordeeld' telt sterren van klanten én van kantoor.
<sub>`src/lib/domain/leaderboards.ts` · `src/components/dashboard/LeaderboardCard.tsx`</sub>

#### Planner- en relatie-KPI's (intake, reactietijd, tekensnelheid, match-gezondheid) 🟢 live

*ik wil weten of de machine soepel loopt: komt er werk binnen, reageren chefs snel, tekenen klanten op tijd*

Tegels op de rapportagepagina: intake laatste 7 dagen vs. vorige 7, bezetting 30 dagen, mediane reactietijd van chefs op een voorstel (30 dagen), 'Akkoord door klant' (ingediend → getekend) en 'Goedkeuring door kantoor' (getekend → goedgekeurd) in uren, 'Chefs die werkten' en 'Klanten met een chef' (een gewerkte dienst in de laatste 30 dagen). Plus drie match-tegels: chef-tevredenheid (duimpjes na de dienst), bewezen matches, vastgelegde pair-notities.

**Waar:** `/admin/business/reporting`
**Let op:** Uren die na een handtekening opnieuw zijn ingediend, tellen pas weer mee als er opnieuw is getekend. De perioden zijn hele Nederlandse dagen, tot en met gisteren. Er is geen trendlijn en geen doelwaarde bij deze tegels — je ziet één getal zonder norm.
<sub>`src/app/(admin)/admin/business/reporting/page.tsx` · `src/lib/domain/planner-intel.ts` · `src/lib/domain/reporting.ts`</sub>

#### PDF-rapporten (bedrijf, chefs, klanten) 🟢 live

*ik wil een rapport dat ik kan doorsturen of bewaren*

Drie read-tools genereren een PDF: reports.business_kpi (live snapshot + 6 maanden omzet en tariefmarge per maand), reports.chefs (90 dagen, top 25 chefs met omzet/tariefmarge/uren/diensten + teamtotalen), reports.clients (idem voor klanten). Het bestand gaat na 2 dagen weg, en een rapport over chefs ook als een chef wordt gewist.

**Waar:** `AI-tool reports.business_kpi` · `AI-tool reports.chefs` · `AI-tool reports.clients`
**Let op:** De maandcijfers in het bedrijfsrapport komen uit dezelfde reeks als de rapportagepagina: goedgekeurde uren, geteld op de dag van goedkeuring. De lopende maand staat erbij als '(loopt nog)' en telt tot en met gisteren. In elk rapport staat wat omzet en tariefmarge betekenen, en wat er niet in zit.
<sub>`src/lib/ai/read-model/report-kpi.ts` · `src/lib/ai/reports/render.tsx` · `src/lib/ai/reports/kpi-report.tsx`</sub>

#### AI-verbruik en dagbudget 🟢 live `AI_DAILY_BUDGET_USD (dollars per dag; oude naam AI_DAILY_BUDGET; niets ingevuld: 10)`

*ik wil weten wat de assistent me kost en niet voor een verrassing komen te staan*

Elke aanroep van een model telt mee, ook die van de nachtelijke taken, met de prijs uit één prijslijst (`src/lib/ai/prices.ts`). Een model dat niet in die lijst staat wordt niet gebruikt. Bij 80% van het dagbedrag krijgt kantoor een waarschuwing (hooguit eens per 20 uur; wie dat is, kies je op `/admin/system/notifications`), bij 100% neemt de assistent geen nieuwe vragen aan. Is het tegoed bij de leverancier op, werkt de sleutel niet meer of is de maandlimiet daar bereikt, dan stopt de assistent met een duidelijke tekst, krijgt kantoor een melding en komt er een knop 'Probeer opnieuw' op `/admin/assistant`. Bij de maandlimiet gaat hij aan het begin van de volgende maand (UTC) vanzelf weer verder. Daarnaast top-8 tools per aantal aanroepen en mislukkingen uit de audit log (30 dagen).

**Waar:** `/admin/system (AI-tokens-kaart)` · `notificatie ai_budget_alert`
**Let op:** Het dagbedrag begint elke Nederlandse dag opnieuw. Tokenkosten zijn niet per tool toe te wijzen; je ziet welke tool druk is, niet welke tool duur is.
<sub>`src/lib/ai/read-model/ai-usage.ts` · `src/app/(admin)/admin/system/page.tsx`</sub>

#### Klantdashboard 'Jouw cijfers' 🟢 live

*ik (als hotel) wil zien wat er loopt en wat ik heb uitgegeven*

Vier tegels: komende shifts, afgeronde shifts, uren te tekenen (urgent-toon als >0) en besteed in de laatste 30 dagen in hele euro's, met de toeslagen erbij; daaronder de meest ingezette chef.

**Waar:** `/client (klantdashboard)`
**Let op:** De klant ziet nooit marge of cheftarief — correct. Maar ook geen trend, geen bezetting, geen jaartotaal en geen download; het is de dunste KPI-laag van de drie portalen.
<sub>`src/app/(client)/client/page.tsx`</sub>

#### Geschiedenis uit het oude systeem 🟢 live

*ik wil weten wat we eerder met deze chef of klant deden, ook van vóór dit systeem*

Notities, uren, beoordelingen en maandcijfers uit het oude systeem zijn overgezet als geschiedenis. Op het chefdossier zie je gewerkte uren, bij welke klanten en de oude beoordeling; op het klantdossier hoeveel diensten en in welke periode. Zijn er in dit systeem nog geen omzetcijfers, dan toont het dashboard de oude totalen ter referentie, met de datum van de kopie. Totalen tellen alleen maanden die compleet waren toen de kopie werd gemaakt; latere maanden staan er als 'niet volledig'. De assistent kan de cijfers per maand en per klant opzoeken en het hele dossier samenvatten. Hij zegt hoeveel notities er zijn en hoeveel hij er laat zien, en bij elke notitie van wanneer die is, of dat de datum niet bekend is. Hij noemt de datum van de kopie erbij en zegt welke klanten toen nog boekten.

**Waar:** `/admin/business/chefs/[id]` · `/admin/business/clients/[id]` · `/admin/business` · assistent ("hoeveel diensten deden we vorig jaar juli?")
**Let op:** Oude cijfers staan altijd apart vermeld en worden nooit als één getal met die van dit systeem getoond. De oude beoordeling loopt van 1 tot 10, de nieuwe van 1 tot 5. Bijwerken gebeurt met de hand.
<sub>`src/lib/domain/legacy-ops.ts` · `src/lib/domain/chef-legacy-profile.ts` · `src/lib/ai/tools/legacy-ops.ts`</sub>

#### Lopend werk overzetten uit het oude systeem 🟡 gebouwd, nog niet gebruikt

*ik wil overstappen zonder diensten over te typen of iemand dubbel te betalen*

Een script zet komende diensten, de bevestigde chefs daarop en open uren over uit bestanden van het oude systeem. Het laat eerst zien wat het zou doen en schrijft pas met `--execute`. Het stuurt niets naar chefs of klanten, kan opnieuw worden gedraaid, laat staan wat kantoor hier heeft aangepast, en een run kan worden teruggedraaid. Een tweede script vergelijkt beide systemen per dag en schrijft niets. Overgezette uren beginnen als 'Wacht op klant'.

**Waar:** `npx tsx scripts/import-old-shifts.ts` · `npx tsx scripts/compare-old-system.ts` · stappen in [docs/ops/moving-from-the-old-system.md](docs/ops/moving-from-the-old-system.md)
**Let op:** Er is geen scherm voor. Klanten krijgen geen automatische herinnering voor overgezette uren. Een dienst die in het oude systeem is geannuleerd, haalt het script hier niet weg; de vergelijking noemt hem. Het is nog niet geprobeerd met een echt bestand uit het oude systeem.
<sub>`src/lib/domain/old-system-import.ts` · `src/lib/domain/old-system-compare.ts`</sub>

#### Roster KPI-strip 🟢 live

*ik wil op het planbord meteen zien wat kritiek is en erop kunnen klikken*

Zes klikbare stat-tegels boven het rooster (label, groot getal, optioneel percentage-badge, subregel), elk een filter op de roosterweergave; de 'kritiek'-tegel kleurt rood zodra het getal >0 is.

**Waar:** `/admin/business/roster`
**Let op:** Dit is het enige KPI-oppervlak waar een getal direct naar de actie leidt (filter op het rooster). De onderliggende definities komen uit het roster-viewmodel (vmFull.kpis) dat ik niet heb gelezen — welke zes getallen het zijn en hoe ze rekenen is niet geverifieerd.
<sub>`src/app/(admin)/admin/business/roster/_components/RosterKpiStrip.tsx` · `src/app/(admin)/admin/business/roster/page.tsx`</sub>

> **Gaten in dit gebied**
> - NO-SHOW / UITVALPERCENTAGE ontbreekt als KPI. chef_metrics_daily telt al 'cancellations' (chef_events.shift_cancelled_by_chef) per chef per dag, maar geen enkel scherm of tool maakt er een percentage van (annuleringen ÷ bevestigde plekken), en er is geen apart no-show-event geverifieerd (niet komen opdagen ≠ annuleren). Laat of vroeg annuleren wordt niet onderscheiden.
> - CHEF-BENUTTING per chef bestaat niet, en op platformniveau alleen als schatting op een aanname van 32 u/chef/week. Oorzaak is een datagat, geen rekengat: chef_availability slaat GEBLOKKEERDE datums op, geen aangeboden capaciteit. Zonder een 'ik ben deze week beschikbaar voor N diensten/uren'-signaal van de chef blijft elke benutting een richtcijfer.
> - TERUGKEREND-KLANTPERCENTAGE EN RETENTIE ontbreken. Er is een lijst 'stille klanten' (getQuietClients) en 'bewezen matches', maar geen enkel percentage: welk deel van de klanten die vorig kwartaal boekten, boekte dit kwartaal weer; hoeveel omzet komt van bestaande vs. nieuwe klanten; wat is de gemiddelde levensduur en waarde per klant.
> - CHEF-CHURN ontbreekt als getal. 'Chefs met afhaak-risico' en 'churnRiskCount' zijn momentopnamen van wie stil is; er is geen instroom/uitstroom per maand, geen retentie na de eerste dienst (welk deel van de nieuwe chefs draait een tweede dienst) en geen tijd-tot-eerste-dienst voor nieuwe aanmeldingen.
> - MARGE IS GEEN ECHTE MARGE. Overal in de rapportage geldt marge = klanttarief × uren − cheftarief × uren. Reiskosten zitten alleen in de vóóraf-schatting per shift en verdwijnen daarna; werkgeverslasten zitten alleen in de marge-indicatie per dienst van de assistent; toeslagen, no-show- en herplaatsingskosten, kortingen en oninbare facturen zitten nergens. Er is dus geen dekkingsbijdrage per shift/chef/klant en geen margepercentage-doel.
> - GEEN VOLLEDIGE PIJPLIJN. De geboekte omzet voor de komende 30 dagen staat op Inzichten, maar er is geen intake-naar-dienst-conversie in euro's en geen forecast-vs-actual: een voorspelling wordt nooit opgeslagen, dus de afwijking is niet te meten.

---

## Voor de chef

#### Beschikbaarheid bevestigen (week-strip) 🟢 live
*ik wil in één tik doorgeven welke dagen ik wél kan werken*
Zeven dag-chips op de beschikbaarheidspagina. Aangetikte dagen worden expliciet "beschikbaar" (en tellen +8 mee bij het matchen, zichtbaar als reden); uitgetikte dagen worden weer "onbekend". Geblokkeerde dagen zijn onaantastbaar vanaf deze strip. Na opslaan zie je voor hoeveel open diensten je zichtbaar bent.
**Waar:** `/chef/availability#beschikbaar` · donderdagse herinnering (aan te zetten op `/admin/business/instellingen`)
**Let op:** de herinnerings-mail vraagt de POSITIEVE actie en linkt direct naar de strip. Audit + chef-event per opslag.


Het chefportaal: werk vinden, beschikbaarheid, uren, documenten, profiel.

#### Portaltoegang: uitnodiging + magic-link login 🟢 live

*ik wil kunnen inloggen op mijn chef-portaal*

Kantoor nodigt een chef uit (inviteChefToPortal); de chef activeert het account (activatePortalUser) en logt daarna in via magic link of wachtwoord. De "controleer je e-mail"-pagina toont bewust dezelfde tekst of het e-mailadres nu bestaat of niet (geen account-enumeratie); de link is 15 minuten geldig en eenmalig. Toegang kan weer worden ingetrokken (disablePortalUser).

**Waar:** `/login` · `/verify` · `/verify-2fa`
<sub>`src/lib/domain/portal-invites.ts` · `src/app/(auth)/verify/page.tsx` · `src/app/(auth)/login/page.tsx`</sub>

#### Vandaag-dashboard (chef home) 🟢 live

*ik wil in één blik zien wat ik vandaag moet doen*

Vier blokken op prioriteit: VANDAAG (de shift(s) van vandaag; een tik op de kaart opent de dienst, bellen en route zijn aparte knoppen; een nachtdienst van gisteren blijft staan tot hij is afgelopen, en bij een dienst die kantoor nog moet bevestigen staat dat erbij), ACTIE NODIG (openstaande voorstellen, uren die nog ingevuld moeten worden, afgekeurde uren), GELD (te ontvangen, in controle, afgekeurd) en KOMENDE shifts. Daarbij staan ook wat er nog in je profiel ontbreekt, open diensten, je afgeronde diensten en beoordeling, je opgebouwde vakantiegeld en je verwachte verdiensten. Bewust ontworpen lege staten.

**Waar:** `/chef`
**Let op:** "Te ontvangen" is expres all-time, niet per maand — een maandfilter liet €0 zien voor actieve chefs. Toeslagen zitten in de bedragen. Het open-diensten-blok hangt aan CHEF_OPEN_SHIFTS_ENABLED.
<sub>`src/app/(chef)/chef/page.tsx`</sub>

#### Snel weten (chef en klant) 🟡 live achter vlag `PORTAL_QUESTIONS_ENABLED`

*ik wil een antwoord zonder te bellen of te typen*

Op de startpagina staan vaste vragen met het antwoord eronder. Chef: waar en hoe laat werk ik, wanneer krijg ik mijn geld, wat mist er nog. Klant: wie komt er en is het rond, welke uren moet ik nog tekenen. Bij elk antwoord staat één link en het nummer van kantoor.

**Waar:** `/chef` · `/client`
**Let op:** Werkt zonder assistent. Een dag van uitbetaling en de reden dat een chef niet komt, staan er nooit.
<sub>`src/lib/domain/portal-questions.ts` · `src/components/portal/QuickQuestions.tsx`</sub>

#### Open diensten + spoedclaim 🟡 live achter vlag `CHEF_OPEN_SHIFTS_ENABLED (pagina) · EMERGENCY_CLAIM_ENABLED (direct claimen)`

*ik wil zelf zien welke diensten open staan en mijn hand opsteken*

Lijst van open shifts met fit%-badge (groen/amber/grijs), afstandsschatting (~km), urgentielabel als de shift binnen 24u begint, en tarief. De lijst laat diensten weg die overlappen, vol zijn of op een dag vallen waarop je niet kunt. Acties: interesse tonen, interesse intrekken, een vraag stellen over de dienst, en — bij spoed — de dienst direct claimen met 'Accepteer nu' (bij succes ga je meteen naar het shiftdetail met adres + contact; bij mislukking terug met een reden zoals vol/conflict/geblokkeerd). Interesse is een signaal, geen zelftoewijzing: de planner blijft de placement maken, en leest bij je interesse meteen waar hij op moet letten, zoals een lager niveau.

**Waar:** `/chef/open`
**Let op:** Zonder de vlag toont de pagina een "binnenkort"-scherm. Spoedclaim is een aparte tweede vlag: open diensten kunnen aan staan terwijl claimen uit is. Claimen kan alleen als je bij Beschikbaarheid hebt aangevinkt dat je oproepbaar bent voor spoed, je niveau past, je papieren op orde zijn, je die dag niet geblokkeerd hebt, je op dat tijdstip geen andere dienst hebt en je genoeg rust houdt. Sta je bij die klant op geblokkeerd, dan kan het niet.
<sub>`src/app/(chef)/chef/open/page.tsx` · `src/lib/domain/shift-interests.ts`</sub>

#### Beschikbaarheid + werkvoorkeuren 🟢 live

*ik wil doorgeven wanneer ik niet kan en wat voor werk ik wil*

Drie lagen: (1) sneltoetsen — vandaag / morgen / dit weekend / deze week blokkeren, plus "herhaal vorige week"; (2) kalender voor 8 weken vooruit om losse dagen te blokkeren/deblokkeren, of een hele periode: 'Periode blokkeren' en dan de eerste en de laatste dag aantikken (op een computer ook met Shift-klik); (3) voorkeuren — reisradius, spoed-bereikbaar, vroegste starttijd, wat je wél wil (ontbijt, hotels, restaurants, banqueting, beachclub, vroege diensten, michelin, bbq), wat je liever níét doet, payroll/zzp en een vrije notitie. Model: geen rij = beschikbaar; blokkeren schrijft available=false. Elke wijziging wordt ge-audit en als chef-event vastgelegd; voorkeuren voeden de matching.

**Waar:** `/chef/availability`
**Let op:** Dagen zijn Nederlandse dagen, ook op een telefoon in een andere tijdzone. Data in het verleden zijn read-only (server action negeert ze). Een dag die kantoor heeft gezet of die je vrij hebt gekregen, kun je niet zelf weer vrijmaken; de pagina zegt dan dat je kantoor belt. Een dag blokkeren haalt je nooit van een dienst af: sta je die dag ingepland, dan noemt de pagina die dienst. De "liever niet"-lijst wordt volgens de code nog niet door matching afgedwongen — alleen de like-keys scoren mee.
<sub>`src/app/(chef)/chef/availability/page.tsx` · `src/app/(chef)/chef/availability/_components/AvailabilityCalendar.tsx`</sub>

#### Mijn shifts + shiftdetail (accepteren, weigeren, annuleren, contact) 🟢 live

*ik wil een dienst aannemen of afzeggen en weten waar ik moet zijn*

Overzicht: chronologische lijst van al je placements met rol, klant, datum/tijd, stad en statusbadge (bevestigd groen, voorgesteld amber, afgerond blauw). Detail is het werkscherm: accepteren of weigeren van een voorstel (atomair en eigendom-gescoped — alleen jouw placement, alleen zolang die 'proposed' is), met uitklapbare weigerreden plus een 1-tik gestructureerde reden die als voorkeurssignaal naar kantoor/AI gaat. Een geaccepteerde of bevestigde dienst kun je tot het einde ervan afzeggen: je kiest een reden en schrijft er kort bij wat er is. Het scherm kent ernsttiers (veilig / let op / urgent); bij urgent verschijnt een "Bel Maarten" tel:-knop. Kantoor en klant krijgen bericht, en op je dashboard staat daarna dat het kantoor het verder regelt. Contactkaart met klanttelefoon, Google Maps-route en WhatsApp-link, zichtbare opmerkingen (nooit interne notities) en een voorkeur voor deze klant.

De vergoeding is je eigen tarief als dat is afgesproken, en anders het tarief van de dienst. Wijzigt kantoor een dienst en vraagt het je opnieuw, dan staan oud en nieuw naast elkaar en geef je opnieuw antwoord; een antwoord op de oude versie telt niet.

**Waar:** `/chef/shifts` · `/chef/shifts/[placementId]`
**Let op:** Accepteren lukt niet als de reactietijd voorbij is, de dienst al vol of begonnen is, of je op dat tijdstip al een andere dienst hebt; de pagina zegt dan waarom. Met `WORKING_TIME_HARDGATE_ENABLED` aan ook niet als je er volgens de wet te lang door werkt of te weinig rust krijgt; kantoor leest dan dat je wel wilde. Nee zeggen kan altijd. De reden van een afzegging gaat alleen naar kantoor, niet naar de klant.
<sub>`src/app/(chef)/chef/shifts/page.tsx` · `src/app/(chef)/chef/shifts/[placementId]/page.tsx` · `src/lib/domain/chef-response.ts`</sub>

#### Onderweg & tijdens de dienst (aankomstzekerheid + statusknoppen) 🟡 live achter vlag `ARRIVAL_TRUST_ENABLED (aankomst) · SHIFT_SIGNALS_ENABLED (statusknoppen)`

*ik wil laten weten dat ik onderweg ben of vastloop, zonder dat iemand mij volgt*

Twee samenwerkende stukken op het shiftdetail. Aankomstzekerheid: in de 20 minuten vóór (en 30 na) de starttijd rekent de telefoon zelf de afstand tot de werkplek uit (drempel 1 km) en stuurt alleen de uitkomst naar /api/chef/arrival — nooit coördinaten, nooit een route; stopt zodra "in de buurt" bevestigd is en degradeert netjes bij geweigerde toestemming. Statusknoppen: één tik voor onderweg · vertraagd (15/30/onbekend) · kan niet starten (contact afwezig, ingang dicht, …) · hulp nodig · niet veilig; elke keuze wordt vastgelegd en meldt de eigenaar, waarbij veiligheid urgent is.

**Waar:** `/chef/shifts/[placementId]` · `/api/chef/arrival`
**Let op:** Twee losse vlaggen; de server hervalideert elk signaal-type, dus de UI kan nooit een ongeldige status wegschrijven. Komt een bericht niet aan, dan staat dat er met het telefoonnummer van kantoor.
<sub>`src/app/(chef)/chef/shifts/[placementId]/ArrivalTrust.tsx` · `src/app/(chef)/chef/shifts/[placementId]/ShiftSignals.tsx` · `src/lib/domain/arrival.ts`</sub>

#### Urenoverzicht 🟢 live

*ik wil zien welke uren ik nog moet invullen en waar mijn ingediende uren staan*

Drie bakken: ACTIE NODIG (concept, of door klant/kantoor afgekeurd — jij moet iets doen), WACHTEN OP ANDEREN (ingediend = wacht op klant, getekend = wacht op kantoor) met een vertrouwens-tijdlijn zodat je ziet waar het hangt, en AFGEROND (goedgekeurd of geëxporteerd, deze maand). Statussen altijd in mensentaal met een "wat gebeurt er nu"-regel, plus het verwachte bedrag met de toeslag erbij.

**Waar:** `/chef/hours`
<sub>`src/app/(chef)/chef/hours/page.tsx` · `src/lib/hours-labels.ts`</sub>

#### Uren indienen 🟢 live

*ik wil mijn gewerkte uren snel op mijn telefoon indienen*

Mobiel formulier voorgevuld met de geplande start- en eindtijd, snelkeuze voor de pauze (geen / 15 / 30 / anders), live totaal gewerkte tijd en verwachte vergoeding, en één indien-knop. Bij indienen: atomaire statuswissel (alleen vanuit concept of afgekeurd), audit, outbox-event 'hours.submitted', melding + e-mail naar de klant zodat die kan aftekenen. Er hangt ook een korte uitcheck-review aan. Heb je precies volgens planning gewerkt, dan kies je alleen je pauze (geen, 30 of 60 minuten) en verstuur je je uren met één tik. Dat kan alleen voor uren die nog niet verstuurd zijn; de klant tekent zoals altijd.

**Waar:** `/chef/hours/[placementId]`
**Let op:** Tijden zijn altijd Nederlandse tijd, ook op een telefoon in een andere tijdzone. Validatie stuurt terug met ?error=bad-times (eindtijd niet na starttijd), ?error=break-too-long (pauze ≥ totale tijd) of ?error=skipped-time (een tijd die niet bestaat, in de nacht dat de klok vooruitgaat); de ingetypte begin- en eindtijd blijven staan. Pauze wordt geklemd op 0–480 minuten. ?error=not-ended betekent dat de dienst nog bezig is en ?error=no-break dat er geen pauze is gekozen. Twee keer tikken verstuurt één keer.
<sub>`src/lib/domain/hours.ts` · `src/app/(chef)/chef/hours/[placementId]/page.tsx` · `src/app/(chef)/chef/hours/[placementId]/HoursForm.tsx` · `src/lib/domain/clock-out-review.ts`</sub>

#### Verdiensten & werkpatronen 🟢 live

*ik wil weten wat ik verdiend heb en wat er nog aan zit te komen*

Read-only geldbeeld: totaal verdiend, laatste 30 dagen, betaalstatus (uitbetaald / open), alles met de toeslagen erbij, verlofgeld-reservering (een schatting zonder toeslagen) en een prognose van geplande verdiensten (exact bedrag als het tarief vaststaat, anders een bandbreedte). Plus je eigen werkpatronen — drukste dagen, favoriete rollen — uit dezelfde intel die de operator ziet.

**Waar:** `/chef/earnings`
<sub>`src/app/(chef)/chef/earnings/page.tsx` · `src/lib/domain/chef-forecast.ts` · `src/lib/domain/chef-payments.ts`</sub>

#### Geld uitgelegd (bruto/netto/ZZP-calculator) 🟡 live achter vlag `MONEY_EXPLAINER_ENABLED`

*ik wil begrijpen wat ik netto overhoud van een uurtarief*

Rekenmachine die bruto, netto en ZZP naast elkaar zet op basis van een centraal beheerde aannametabel (met datum + bron in de voettekst), plus een FAQ over geld. Nadrukkelijk een INDICATIE.

**Waar:** `/chef/money`
**Let op:** Zonder de vlag toont de pagina "binnenkort". Controleer eerst de aannametabel op `/admin/business/money-assumptions`.
<sub>`src/app/(chef)/chef/money/page.tsx` · `src/app/(chef)/chef/money/MoneyCalculator.tsx` · `src/lib/business-settings.ts`</sub>

#### ZZP-facturen 🟢 live

*ik wil als zzp'er mijn factuur indienen en de status volgen*

Toont wat klaar is om te factureren: goedgekeurde uren die nog op geen factuur en in geen payroll-batch staan. Een goedgekeurde declaratie zet je ook op je factuur. Je kunt een factuur indienen (bedrag met btw, periode van/tot, factuurnummer, notitie en optioneel een PDF die direct naar R2 gaat via een presigned URL) en de status volgen: concept → ingediend → goedgekeurd → betaald, of afgewezen. Payroll-chefs zien in plaats daarvan een korte uitleg dat zij niet zelf factureren.

**Waar:** `/chef/facturen`
**Let op:** Alleen bij employmentType 'zzp' of 'both'; een payroll-chef kan geen factuur sturen, ook niet buiten de pagina om. Het systeem leest een bedrag op zijn Nederlands (1.250,00 is € 1.250,00). Een fout bedrag of een bedrag boven 50.000 euro wordt geweigerd met een zin waarom, en het formulier blijft ingevuld. Dezelfde factuur die je binnen een dag twee keer stuurt, wordt één keer bewaard. `HOURS_CORRECTION_NOTICE_ENABLED` bepaalt of het klaarstaande bedrag de gecorrigeerde uren volgt. Uploads vereisen dat R2 geconfigureerd is, anders "nog niet beschikbaar".
<sub>`src/app/(chef)/chef/facturen/page.tsx` · `src/app/(chef)/chef/facturen/InvoiceUploadField.tsx` · `src/lib/domain/chef-invoices.ts`</sub>

#### Declaraties: vakantiegeld + onkosten 🟢 live

*ik wil mijn vakantiegeld laten uitbetalen of reiskosten declareren*

Twee formulieren plus statuslijsten. Vakantiegeld: zie je gereserveerde saldo en vraag uitbetaling aan. Onkosten: categorie (reiskosten, parkeren, ov, kilometers, overig), bedrag, omschrijving en een bonnetje dat direct naar R2 gaat. Beide zijn een VERZOEK — kantoor beslist; status loopt van in behandeling naar goedgekeurd / afgewezen / geannuleerd, en bij een afgewezen verzoek staat de reden. Een goedgekeurde declaratie wordt uitbetaald met de payroll; werk je als zzp'er, dan zet je hem op je eigen factuur.

**Waar:** `/chef/declaraties`
**Let op:** Een fout bedrag wordt geweigerd met een zin waarom, en het formulier blijft ingevuld. Het formulier kan niet weg zolang de bon nog wordt verstuurd. Een bon telt alleen als hij onder `chefs/<eigen id>/expenses/` staat.
<sub>`src/app/(chef)/chef/declaraties/page.tsx` · `src/app/(chef)/chef/declaraties/ReceiptUploadField.tsx` · `src/lib/domain/chef-requests.ts`</sub>

#### Mijn documenten 🟢 live

*ik wil mijn contract, loonstroken en certificaten kunnen bekijken en aanleveren*

Persoonlijk documentenvak: contract, loonstroken, jaaropgave, ID en certificaten bekijken/downloaden via kortlevende presigned R2-links, en zelf uploaden of verwijderen. Van een ID kies je voorkant, achterkant of paspoort. Verlooptermijnen worden gesignaleerd ("verloopt over X dagen" amber, "verlopen" rood).

**Waar:** `/chef/documenten`
**Let op:** Contracten, loonstroken en jaaropgaven zet alleen kantoor neer. Verwijderen vraagt om een tweede tik en kan alleen bij eigen documenten die kantoor nog niet heeft goedgekeurd.
<sub>`src/app/(chef)/chef/documenten/page.tsx` · `src/app/(chef)/chef/documenten/ChefDocUploader.tsx` · `src/lib/domain/chef-documents.ts`</sub>

#### Profiel: direct bewerken, wijziging aanvragen, en profiel compleet maken 🟢 live

*ik wil mijn gegevens actueel en compleet houden*

Twee zones op /chef/profile. Direct bewerkbaar: telefoon, stad, vervoer, talen, specialiteiten en segmenten (casual, fine dining, hotel, banqueting, catering, event, corporate, michelin) — met audit en een 'chef.updated' outbox-event. Aanvraag-en-goedkeuring voor gevoelige velden: naam, e-mail, vakniveau en uurtariefband → profile_change_request met melding/e-mail naar kantoor. Een voorgesteld uurtarief kan centen hebben, en een verzoek dat niet kan blijft ingevuld staan met de reden. Op /chef/profile/compleet staat bovenaan wat nog nodig is om je in te plannen en uit te betalen. Daaronder zie je per pagina welke velden je zelf nog kunt invullen, en apart wat het kantoor invult (jaren ervaring, en de postcode zodra je onboarding is ingestuurd). Vakniveau en uurtarief stel je voor; kantoor bevestigt ze. De kaart op het dashboard noemt alleen wat je zelf kunt invullen. Op dezelfde pagina staan suggesties die uit je CV zijn afgeleid, per stuk toe te voegen of te negeren — een veilig veld wordt direct geschreven, vakniveau wordt automatisch een wijzigingsverzoek. Geen AI-chat, geen ruwe CV-tekst op het scherm.

**Waar:** `/chef/profile` · `/chef/profile/compleet`
**Let op:** Ratings zijn V1 intern: de chef ziet alleen het eigen gemiddelde, en pas vanaf het aantal beoordelingen in `CHEF_AVERAGE_MIN_COUNT` (`src/lib/rating-tags.ts`).
<sub>`src/app/(chef)/chef/profile/page.tsx` · `src/app/(chef)/chef/profile/ProfileForm.tsx` · `src/app/(chef)/chef/profile/RequestChangeFormSection.tsx`</sub>

#### Onboarding-wizard 🟢 live

*ik wil als nieuwe chef in één keer alles aanleveren*

Stapsgewijze wizard gevoed door een gepubliceerd formulier (slug ONBOARDING_FORM_SLUG) uit de forms-module, voorgevuld met wat al over je bekend is. Ondersteunt documentupload als R2 geconfigureerd is en onthoudt of je al hebt ingediend (status 'submitted').

**Waar:** `/chef/onboarding`
**Let op:** Is er geen gepubliceerd onboardingformulier, dan toont de pagina "nog niet beschikbaar" — de inhoud is dus door de operator beheerd, niet hardcoded. Insturen kan alleen de chef zelf, niet een collega die met 'Bekijk als' meekijkt.
<sub>`src/app/(chef)/chef/onboarding/page.tsx` · `src/app/(chef)/chef/onboarding/OnboardingWizard.tsx` · `src/app/(chef)/chef/onboarding/actions.ts`</sub>

#### Prikbord (team-feed) 🟡 live achter vlag `BOARD_ENABLED`

*ik wil zien wat er speelt in het team en kunnen reageren*

Leesfeed met berichten van kantoor: vastgezette posts bovenaan, een NEW-badge voor alles wat na je vorige bezoek is geplaatst, afbeeldingen, en emoji-reacties die je aan/uit tikt. Publiek per post gefilterd. Berichten worden als platte tekst gerenderd (nooit als HTML) en reacties werken zonder client-JS.

**Waar:** `/chef/board`
**Let op:** Alleen-lezen voor chefs: geen post-knop in de chef-UI, alleen reacties.
<sub>`src/app/(chef)/chef/board/page.tsx` · `src/lib/domain/board.ts`</sub>

#### Agenda-feed (ICS-abonnement) 🟢 live

*ik wil mijn diensten in mijn eigen telefoonagenda zien*

Met één tik opent de agenda in de agenda-app van de telefoon. Er staat ook een persoonlijke ICS-URL met kopieerknop, met instructies voor iPhone, Android/Google Agenda en Outlook. In je agenda staat bij elke dienst de functie in gewone woorden, de klant en het adres (dat van de klant als de dienst geen eigen plaats heeft). Na je ja staat er ook in naar wie je vraagt en het nummer, dezelfde persoon als op de pagina van je dienst en in de mail. Gaat een dienst niet door, dan staat dat in de titel en zijn naam, nummer en adres weg. Waar je je meldt staat alleen in het portaal. Kies je Engels, dan is de agenda achter de link die je dan kopieert ook Engels. Het geheim wordt bij het eerste bezoek automatisch aangemaakt, en er is een "link gelekt?"-knop die het token roteert zodat oude abonnementen dood gaan.

**Waar:** `/chef/calendar` · `/chef/calendar.ics?token=…`
**Let op:** De feed-URL valt terug op https://chefandserve2.vercel.app als NEXT_PUBLIC_APP_URL niet gezet is — op een eigen domein moet die env dus kloppen.
<sub>`src/app/(chef)/chef/calendar/page.tsx` · `src/app/chef/calendar.ics/route.ts` · `src/lib/calendar/ics.ts`</sub>

#### Meldingen (in-app inbox + push) 🟡 live achter vlag `WEB_PUSH_ENABLED (+ NEXT_PUBLIC_VAPID_PUBLIC_KEY) — alleen voor de push-opt-in; de inbox staat altijd aan`

*ik wil niets missen wat kantoor of de klant mij stuurt*

In-app inbox met de 50 recentste meldingen en een ongelezen-teller (ook als belletje in de header). Open je een melding, dan telt die als gelezen; per stuk of alles tegelijk als gelezen markeren kan ook. Optioneel een opt-in voor browser-pushmeldingen.

**Waar:** `/chef/notifications`
**Let op:** Zonder vlag of zonder VAPID-sleutel verschijnt de opt-in gewoon niet; de inbox blijft werken.
<sub>`src/app/(chef)/chef/notifications/page.tsx` · `src/components/chef/PushOptIn.tsx` · `src/lib/domain/push-subscriptions.ts`</sub>

#### Privacyverzoek (AVG) 🟢 live

*ik wil mijn gegevens inzien, corrigeren of laten verwijderen*

Formulier waarmee de ingelogde chef een AVG-verzoek indient: inzage, export, correctie, verwijdering of overig, met vrije toelichting. Omdat je bent ingelogd geldt je identiteit meteen als geverifieerd (kanaal 'portal'). Op dezelfde pagina trek je je akkoord op het gebruik van gegevens weer in. Dat staat in `consent_log` en het auditlog, en kantoor krijgt het als privacyverzoek.

**Waar:** `/chef/privacy`
**Let op:** Een verzoek indienen of je akkoord intrekken kan niet tijdens 'Bekijk als'.
<sub>`src/app/(chef)/chef/privacy/page.tsx` · `src/lib/domain/privacy.ts`</sub>

#### NL/EN taalwissel 🟡 live achter vlag `I18N_ENABLED`

*ik wil het portaal in het Engels gebruiken*

Twee pillen (NL/EN) rechtsboven in de chef-header; de keuze wordt als cookie bewaard en de pagina hervalt direct in de gekozen taal. De chef-pagina's lezen hun teksten uit het woordenboek, ook de tijdlijn bij de uren; hrefs en icoontjes blijven taalonafhankelijk. Kantoor en klant zien die tijdlijn in het Nederlands.

**Waar:** `header van elke /chef-pagina`
**Let op:** Staat de vlag uit, dan verdwijnt de knop maar blijft de dictionary-laag draaien (alles toont NL). Ook de onboarding, 'Maak je profiel compleet' en het akkoord op gegevensgebruik zijn er in het Engels. Een tekst die kantoor zelf in het formulier zet, blijft zoals hij is.
<sub>`src/components/chef/LanguageToggle.tsx` · `src/lib/i18n/server.ts` · `src/lib/i18n/locales.ts`</sub>

#### Chef-assistent (AI-chat) 🟡 live achter vlag `AI_ENABLED + chef in AI_AUDIENCE`

*ik wil gewoon kunnen vragen "wanneer werk ik?"*

Zwevend venster 'AI-assistent' onderin het chef-portaal, dat op een telefoon het hele scherm vult en zegt dat het fouten kan maken. Het is aangesloten op /api/ai/portal/chat, met voorbeeldvragen als "wanneer werk ik?" en "welke uren moet ik nog invullen?". Alleen zichtbaar voor gebruikers van het type chef, en alleen als de assistent ook kan antwoorden: de sleutel is er, het dagbudget is niet op en er is geen storing bij de aanbieder. De chef krijgt zijn eigen gesprek terug na het verversen en kan een antwoord stoppen. Staat `AVG_CONSENT_ENFORCED` aan, dan verschijnt hij pas na het akkoord op de privacytekst.

**Waar:** `chatwidget in de chef-layout`
**Let op:** Kan alleen opzoeken, en alleen de eigen gegevens van de chef. Hij voert niets uit. Hoe dat is afgeschermd staat in [AI.md](AI.md).
<sub>`src/app/(chef)/layout.tsx` · `src/lib/ai/read-model/assistant-ready.ts` · `src/lib/ai/config.ts`</sub>

#### Telefoon-app-gedrag: navigatie, installeren, toestemming 🟢 live

*ik wil dit met één duim op mijn telefoon gebruiken*

Mobiel een vaste onderbalk met vijf tabs (Vandaag · Open · Beschikbaar · Geld · Profiel, tapdoelen ≥44px, safe-area-padding) plus een "Meer"-sheet met Mijn shifts, Uren, Geld uitgelegd, Declaraties, Facturen, Mijn documenten, Meldingen, Prikbord, Agenda, Onboarding en Privacy; op desktop één rij pillen. De sheet scrolt, heeft een knop Sluiten en sluit ook met Escape of een tik ernaast. Vaste knoppen en balken onderin staan boven de menubalk. Onder elke pagina staat het telefoonnummer van kantoor. Het portaal is bovendien een installeerbare PWA (webmanifest, Apple-webapp-metadata, themekleur, service-worker, install-prompt) met een AVG-toestemmingspoort die om akkoord vraagt en IP + user-agent vastlegt. Zonder verbinding kun je de diensten lezen die je de laatste zeven dagen hebt geopend: dag, plaats, telefoonnummer en praktische afspraken, zonder vergoeding en zonder knoppen. Bij uitloggen, een verlopen sessie of een andere chef op dezelfde telefoon verdwijnen ze. Met `AVG_CONSENT_ENFORCED` aan is tot dat akkoord alleen `/chef/privacy` open; staat hij uit, dan kun je later beslissen. Layout zet robots op noindex en toont een impersonatiebanner als kantoor meekijkt.

**Waar:** `elke /chef-pagina (layout + nav)`
**Let op:** De nav toont links altijd — ook naar pagina's achter een uit-staande vlag (Open, Prikbord, Geld uitgelegd); de chef landt dan op een "binnenkort"-scherm.
<sub>`src/app/(chef)/layout.tsx` · `src/components/chef/ChefNav.tsx` · `src/components/chef/PwaRegistrar.tsx`</sub>

> **Gaten in dit gebied**
> - De pagina's onder "Meer" linken ook wanneer hun vlag uit staat (Open diensten, Prikbord, Geld uitgelegd) — de chef landt dan op een "binnenkort"-scherm in plaats van dat de tab verborgen wordt.
> - Werkvoorkeuren: de "liever niet"-lijst (AVOID_KEYS) wordt volgens de commentaar in availability/page.tsx nog niet door matching afgedwongen; alleen de like-keys scoren mee.
> - Het prikbord is voor chefs alleen-lezen plus reacties — geen chef-naar-chef bericht of post in deze route.
> - De ICS-feed-URL valt terug op een vercel.app-domein als NEXT_PUBLIC_APP_URL ontbreekt — op eigen domein een instelrisico.

---

## Voor de klant (hotel)

Het klantportaal. De ruggengraat is `/client/shifts/[shiftId]` — elk ander scherm linkt daarheen.

#### Personeelsaanvraag indienen 🟢 live

*ik wil een chef of bediening aanvragen voor een datum*

Formulier in het portaal: rol, segment, start-/einddatum, aantal personen, tarief-indicatie en een vrije opmerking. Optioneel 'wekelijks herhalen' (wekelijks/om de week tot een einddatum) — dat maakt één losse aanvraag per keer. De aanvraag landt direct op status 'triaged' (bekende klant, slaat de 'nieuw'-triage over) in dezelfde client_submissions-tabel als externe formulieren, en het kantoor krijgt altijd een mail en een melding in de app. Twee keer versturen (dubbel tikken of een verbroken verbinding) geeft één aanvraag, één mail en één melding. Bij een fout of zonder verbinding blijft staan wat er is ingevuld.

Met `CLIENT_PORTAL_NEW_ENABLED` vraagt het formulier ook begin- en eindtijd (mag "weet ik nog niet" zijn), pauze, adres en bij wie de chef zich meldt, en is er "Zelfde als vorige keer". Met `CLIENT_INVOICE_DETAILS_ENABLED` vraagt het ook het ordernummer.

**Waar:** `/client/request` · `dashboard-CTA '+ Nieuwe aanvraag indienen'` · `/client/requests → '+ Nieuwe aanvraag'`
**Let op:** De klant kan géén clientId meesturen — die wordt via session.user.id → clients.userId opgezocht (auth IS de lookup). De mail naar kantoor gaat naar de mensen die je bij 'Klant dient verzoek in via portaal' hebt gekozen (niemand gekozen: alle actieve eigenaren) en staat bij de verstuurde mail. Bereikt die mail niemand en kreeg ook niemand een melding, dan is de aanvraag gewoon opgeslagen en krijgen de eigenaren daar een melding over. Dezelfde aanvraag binnen een uur vanuit een nieuw formulier wordt geweigerd, met een verwijzing naar de eerste.
<sub>`src/app/(client)/client/request/page.tsx` · `src/lib/domain/portal-request.ts` · `src/lib/domain/lead-mail.ts` · `src/lib/recurrence.ts`</sub>

#### Aanvragen volgen en intrekken 🟢 live

*ik wil zien wat er met mijn aanvraag gebeurt, en hem kunnen terugtrekken*

Twee lijsten: (A) personeelsaanvragen met een menselijke status ('Nieuw aangevraagd', 'In behandeling', 'Ingepland', 'Geannuleerd door jou') plus een next-step-zin, en een link naar de dienst zodra hij is omgezet. De gevraagde functie en de dagen staan er in gewone woorden, en bij een afgewezen aanvraag staat het nummer van kantoor; (B) wijzigings- en annuleringsverzoeken op bestaande shifts met hun beslissing ('Geannuleerd', of bij een wijziging 'Doorgevoerd') en de reactie van Chef & Serve. Zolang een aanvraag 'new' of 'triaged' is kan de klant hem zelf intrekken met een optionele reden.

**Waar:** `/client/requests`
**Let op:** Intrekken is een atomaire UPDATE … WHERE status IN ('new','triaged'); is de aanvraag al opgepakt dan krijgt de klant 'kan niet meer worden ingetrokken, bel ons gerust'. Van wie een aanvraag is, loopt altijd via clientSubmissions.clientId.
<sub>`src/app/(client)/client/requests/page.tsx` · `src/app/(client)/client/_components/RequestStatusBadge.tsx` · `src/lib/domain/shift-change-requests.tsx`</sub>

#### Dagelijks dashboard: wat moet ik nu doen? 🟢 live

*ik wil in één blik zien of er iets van mij wordt verwacht*

Home van het portaal. 'Actie nodig'-kaarten voor: uurbriefjes die op akkoord wachten, chefs die de afgelopen 7 dagen zijn bevestigd, eigen aanvragen die op planning wachten, en chefs die op feedback wachten. Daaronder 'Komende 7 dagen' (bevestigde/toegezegde shifts van vandaag en de zes dagen erna) en CTA's naar nieuwe aanvraag + agenda-abonnement. Is er niets te doen, dan staat er expliciet 'Geen actie nodig'.

**Waar:** `/client`
**Let op:** Is de onboarding nog niet ingediend, dan staat bovenaan een aparte 'Rond je bedrijfsgegevens af'-banner. Zonder gekoppeld klant-profiel toont de pagina een 'Profiel ontbreekt'-blok met mailto naar kantoor in plaats van een crash.
<sub>`src/app/(client)/client/page.tsx` · `src/components/dashboard/ActionCard.tsx`</sub>

#### Jouw cijfers (kleine klant-KPI's) 🟢 live

*ik wil weten hoeveel ik afneem en wat het kost*

Vier read-only tegels op het dashboard: komende bevestigde shifts, afgeronde shifts, uren te tekenen (rood als >0) en besteed in de laatste 30 dagen, met de toeslagen erbij. Plus een regel 'meest ingezet: <chef> (n×)'.

**Waar:** `/client (sectie 'Jouw cijfers')`
**Let op:** Besteed = Σ(gewerkte minuten × clientRateCents)/6000 plus de toeslagen voor de klant, en telt ALLEEN uren met status admin_approved of exported, gemeten op adminApprovedAt. Getekende maar nog niet goedgekeurde uren tellen dus nog niet mee — het bedrag loopt achter op de werkelijkheid.
<sub>`src/app/(client)/client/page.tsx`</sub>

#### De shift-hub (het hart van het portaal) 🟢 live

*ik wil alles over één dienst op één plek zien*

Vaste secties in vaste volgorde: koptekst (rol/segment, datum-tijd, locatie), status + 'Wat gebeurt er nu?', chefs voor deze shift, uren, feedback, acties (wijziging/annulering) en berichten. Elke shift-kaart elders in het portaal linkt hierheen. Met `CLIENT_TERMS_ENABLED` aan staat bij elke bevestigde of afgeronde chef het afgesproken tarief, de dag van bevestiging en de versie van de voorwaarden. Met `WAADI_NOTICE_ENABLED` aan staat daar ook de tekst over uitlenen, voor dezelfde diensten als in de bevestigingsmail.

**Waar:** `/client/shifts/[shiftId]`
**Let op:** Wijzigen of annuleren kan tot de dienst begint. Is de dienst geannuleerd, begonnen of voorbij, dan staat er bij 'Acties' een zin die zegt hoe het zit en dat de klant het kantoor kan bellen.
<sub>`src/app/(client)/client/shifts/[shiftId]/page.tsx` · `src/lib/client-shift-labels.ts` · `src/components/client/WhatHappensNext.tsx`</sub>

#### Voorgestelde chef bekijken en er iets van vinden 🟢 live

*ik wil zien wie jullie voorstellen en er iets over kunnen zeggen vóór het definitief is*

Per voorgestelde chef een kaart met foto, naam, vakniveau en jaren ervaring, plus een lijstje 'Waarom voorgesteld?' (match-redenen). Daaronder een opmerkingenveld: wat de klant stuurt wordt een placement_comment met visibility 'client_visible' én mailt de admins zodat ze het lezen vóór ze bevestigen.

**Waar:** `/client/shifts/[shiftId] → sectie 'Chefs voor deze shift'`
**Let op:** De chef-foto verschijnt alleen als er een chef_documents-rij bestaat van type 'photo' met clientVisible=true, verifiedAt gevuld en niet verwijderd — anders initialen. De klant ziet NOOIT de rating van de chef (getChefPreviewForKlant geeft bewust niets terug). Opmerkingen gaan nooit naar placements.notes. Het opmerkingenveld verschijnt alleen bij status 'proposed'.
<sub>`src/app/(client)/client/shifts/[shiftId]/page.tsx` · `src/app/(client)/client/shifts/[shiftId]/ChefFeedbackForm.tsx` · `src/lib/domain/comments.ts`</sub>

#### Uren controleren en aftekenen 🟢 live

*ik wil de gewerkte uren controleren en goedkeuren (of terugsturen)*

Bonnetjes-pagina per chef: gepland vs. ingevuld, pauze, totaal, het bedrag exclusief btw, eventuele chef-notitie en een vertrouwens-tijdlijn. Precies twee knoppen: Akkoord, of Niet akkoord met een verplichte reden (min. 5 tekens). Akkoord zet de uren atomair op 'client_signed' en stuurt de chef een melding + mail en het kantoor een goedkeur-mail; Niet akkoord zet ze op 'client_rejected' en stuurt de chef terug om te corrigeren.

**Waar:** `/client/shifts/[shiftId]/hours` · `dashboard-kaart 'uurbriefjes wachten op akkoord'` · `/client/hours` (alle uren die wachten, achter `CLIENT_PORTAL_NEW_ENABLED`)
**Let op:** Het bedrag is de gewerkte tijd maal het klanttarief, met de toeslag die de klant betaalt als de uren zijn goedgekeurd; zonder tarief staat er 'Nog niet bekend'. De klant kan de tijden bewust NIET aanpassen — dat zou disputen opleveren; Chef & Serve bemiddelt. De transitie is atomair (UPDATE … WHERE status='submitted' AND client_id=…): is er in de tussentijd al iets verwerkt, dan volgt 'vernieuw de pagina'. De admin-mail bevat chefkosten, klantomzet én tariefmarge — die mail mag dus nooit naar de klant.
<sub>`src/app/(client)/client/shifts/[shiftId]/hours/page.tsx` · `src/app/(client)/client/shifts/[shiftId]/hours/RejectForm.tsx` · `src/lib/hours-labels.ts`</sub>

#### Feedback geven over de chef 🟢 live

*ik wil laten weten hoe het ging, zodat de volgende match beter is*

Sterren (1-5) + aanklikbare tags ('wat viel positief op?' / 'wat kon beter?') + optionele opmerking. Eén feedback per placement. Wordt opgeslagen als rating en werkt het gemiddelde van de chef bij.

**Waar:** `/client/shifts/[shiftId]/rate` · `dashboard-kaart 'chefs wachten op je feedback'` · `shift-hub sectie 'Feedback'`
**Let op:** Feedback is intern-only: de chef ziet alleen zijn eigen gemiddelde en pas vanaf 3 beoordelingen; andere klanten zien niets. Copy zegt altijd 'feedback', nooit 'beoordeling'/'review'. Dubbel indienen wordt door een UNIQUE op placement_id gevangen → 'je hebt al feedback gegeven'. Let op: de feedback-link op de hub verschijnt pas bij goedgekeurde uren, maar de rate-pagina zelf accepteert al een 'confirmed' placement — via directe link kan dus eerder feedback worden gegeven dan de hub suggereert.
<sub>`src/app/(client)/client/shifts/[shiftId]/rate/page.tsx` · `src/app/(client)/client/shifts/[shiftId]/rate/RatingForm.tsx` · `src/lib/domain/ratings.ts`</sub>

#### Wijziging of annulering van een shift aanvragen 🟢 live

*ik wil een geplande dienst verzetten of afzeggen*

Twee inline-panelen op de shift-hub. Wijziging: onderwerp kiezen (datum/tijd, aantal personen, rol, anders) + reden (min. 5 tekens). Annulering: reden. Beide worden een VERZOEK dat Chef & Serve afstemt met de al ingeplande chef — nooit een directe mutatie. Met `CLIENT_CANCEL_FEE_ENABLED` aan leest de klant voor het versturen wat annuleren kost. Dat bedrag wordt bij het verzoek bewaard en staat in de mail aan kantoor; zijn de kosten intussen veranderd, dan gaat er niets weg en ziet de klant de nieuwe. Aanvragen kan tot de dienst begint, met maximaal één open verzoek per soort per shift. Chef & Serve besluit; de klant krijgt mail + melding met de uitkomst en de toelichting.

**Waar:** `/client/shifts/[shiftId] → sectie 'Acties'` · `status terug te zien op /client/requests`
**Let op:** Een goedgekeurd ANNULERINGSverzoek annuleert meteen de shift + alle levende placements in dezelfde transactie. Elke chef die was gevraagd, had geaccepteerd of was bevestigd krijgt een mail en een melding. Is de dienst al begonnen, dan kan het verzoek niet meer worden goedgekeurd. Een WIJZIGINGSverzoek keurt kantoor goed door de dienst te wijzigen; de klant leest in de mail en de melding wat er is veranderd. Een tweede verzoek van dezelfde soort geeft 'je hebt al een verzoek openstaan' (unique-index als backstop).
<sub>`src/app/(client)/client/shifts/[shiftId]/ChangeRequestModal.tsx` · `src/app/(client)/client/shifts/[shiftId]/CancelRequestModal.tsx` · `src/lib/domain/shift-change-requests.tsx`</sub>

#### Berichten bij een shift 🟢 live

*ik wil terugzien wat er over deze dienst is gezegd*

Onderaan de shift-hub een chronologische lijst van alle voor de klant zichtbare opmerkingen bij de placements van die shift, met afzender ('Chef & Serve' of 'Jij') en tijdstip.

**Waar:** `/client/shifts/[shiftId] → sectie 'Berichten'`
**Let op:** Alleen visibility='client_visible' komt door; interne planner-notities en chef-only berichten zijn onzichtbaar. Berichten zijn platte tekst (nooit HTML-rendering), max 1000 tekens. De sectie verdwijnt volledig als er nog geen berichten zijn — het is dus geen chat waar de klant uit zichzelf kan starten.
<sub>`src/lib/domain/comments.ts` · `src/app/(client)/client/shifts/[shiftId]/page.tsx`</sub>

#### Alle shifts: geschiedenis en gepland 🟢 live

*ik wil mijn hele historie en planning teruglezen*

Lijst van maximaal 100 shifts, nieuwste eerst, met rol + chefnaam, datum-tijd en de menselijke status. Elke regel linkt naar de shift-hub. Lege staat stuurt naar 'vraag een dienst aan'.

**Waar:** `/client/shifts` · `nav 'Komende shifts'` · `dashboard 'Alle shifts →'`
**Let op:** Concept-placements (draft) worden uitgesloten, dus een shift die intern al een voorgenomen chef heeft leest voor de klant als 'Wacht op planning'. De navigatie noemt dit 'Komende shifts' terwijl de pagina 'Geschiedenis & gepland' is — verwarrende naam.
<sub>`src/app/(client)/client/shifts/page.tsx`</sub>

#### Weekoverzicht 🟢 live

*ik wil mijn week visueel zien: wie komt wanneer*

Zeven dagkolommen met per dag de shifts van die week: tijdvak, rol, chefnaam en de menselijke status. Vorige/deze/volgende week te bladeren. Read-only spiegel van het interne planbord.

**Waar:** `/client/week` · `nav 'Mijn week'`
**Let op:** Weken lopen in Europe/Amsterdam-tijd; draft-placements zijn ook hier uitgesloten.
<sub>`src/app/(client)/client/week/page.tsx` · `src/lib/roster-format.ts`</sub>

#### Vaste shifts (wekelijkse afspraken) 🟢 live

*ik wil mijn terugkerende dienst inzien en er iets aan laten veranderen*

Toont de actieve shift-templates van de klant als leesbare afspraak ('elke donderdag 17:00-23:00'), met rol, aantal chefs en de eerstvolgende vier data (rekening houdend met uitzonderingen). Per template kan de klant een wijziging aanvragen met een toelichting; dat landt als client_change_request met veld 'template:<id>' en mailt de admins.

**Waar:** `/client/templates` · `nav 'Vaste shifts'`
**Let op:** De klant kan een template niet zelf aanmaken of stopzetten — alleen aanvragen. Er staat vaste tekst 'Tariefafspraak: via Chef & Serve · Status: actief'; er wordt geen echt tarief getoond.
<sub>`src/app/(client)/client/templates/page.tsx` · `src/lib/shift-template-format.ts`</sub>

#### Facturen inzien 🟢 live

*ik wil mijn facturen terugvinden en controleren*

Lijst van facturen met nummer, periode, vervaldatum, bedrag en een menselijke status, plus een detailpagina met factuurgegevens, tenaamstelling, regels (omschrijving, chefnaam, shiftdatum, bedrag) en de opbouw subtotaal/btw/totaal. Met `CLIENT_INVOICE_DETAILS_ENABLED` aan ziet de klant de hele factuur zoals op de pdf, een knop voor die pdf, en wat er nog openstaat na betalingen en creditfacturen.

**Waar:** `/client/invoices` · `/client/invoices/[id]`
**Let op:** Alleen facturen met status sent/paid/credit zijn zichtbaar — concepten en vervallen facturen worden al in de query weggefilterd en geven een 404 bij directe link. Volledig read-only: geen betaallink. De pdf zit ook altijd bij de factuurmail.
<sub>`src/app/(client)/client/invoices/page.tsx` · `src/app/(client)/client/invoices/[id]/page.tsx` · `src/lib/invoice-labels.ts`</sub>

#### Agenda-abonnement (ICS) 🟢 live

*ik wil mijn shifts automatisch in Google/Outlook/iCal hebben*

Met één tik opent de agenda in de agenda-app. Er staat ook een persoonlijke ICS-URL met kopieerknop, met instructies per agenda-app. Alle diensten lopen mee en werken zichzelf bij, met de functie en de status in gewone woorden. Een voorgestelde chef staat er zonder naam in; de naam komt erbij zodra de chef ja zegt. Valt een chef uit of gaat de shift niet door, dan staat dat in de titel, zonder naam en adres. Bij een gelekte URL kan de klant met één knop een nieuwe genereren — oude abonnees stoppen dan met updaten.

**Waar:** `/client/calendar` · `dashboard-CTA 'Abonneer op agenda'` · `/client/calendar.ics?token=…`
**Let op:** De token is afgeleid van een per-gebruiker secret; wie de URL heeft ziet de agenda (geen login). Roteren is de enige manier om hem in te trekken.
<sub>`src/app/(client)/client/calendar/page.tsx` · `src/app/client/calendar.ics/route.ts` · `src/lib/calendar/ics.ts`</sub>

#### Meldingen en mailvoorkeuren 🟢 live

*ik wil op de hoogte blijven, maar zelf bepalen waarover ik mail krijg*

In-app postvak met de 50 recentste meldingen (openen telt als gelezen, los of alles tegelijk markeren kan ook; met belletje + ongelezen-teller in de header) plus schakelaars voor vijf mailcategorieën: voorgestelde chef, chef bevestigd, uren te tekenen, wijzigingsverzoeken, feedback-herinnering. Standaard staan ze allemaal aan.

**Waar:** `/client/notifications` · `notificatiebel in de portal-header`
**Let op:** Uitzetten kán niet voor kritieke mail: facturatie-e-mail-gewijzigd (anti-overname), factuur verzonden en uren goedgekeurd/afgekeurd staan bewust altijd aan. Voorkeuren zijn per ingelogde gebruiker, niet per bedrijf.
<sub>`src/app/(client)/client/notifications/page.tsx` · `src/app/(client)/client/notifications/ClientNotificationPrefs.tsx` · `src/lib/domain/client-recipients.ts`</sub>

#### Pushmeldingen op de telefoon 🟡 live achter vlag `WEB_PUSH_ENABLED (+ NEXT_PUBLIC_VAPID_PUBLIC_KEY)`

*ik wil een seintje op mijn telefoon als er uren klaarstaan*

Opt-in-kaart bovenaan de meldingenpagina die een web-push-abonnement registreert.

**Waar:** `/client/notifications (kaart bovenaan)`
**Let op:** Zonder de flag én een VAPID-sleutel verschijnt de kaart helemaal niet; de klant merkt er niets van.
<sub>`src/app/(client)/client/notifications/page.tsx` · `src/lib/domain/push-subscriptions.ts`</sub>

#### Klantprofiel bijwerken 🟢 live

*ik wil mijn contact- en locatiegegevens kloppend houden*

Twee zones. Direct zelf aanpasbaar: contactpersoon, telefoon, e-mail, shift-adres, plaats, aankomst-instructies, facturatie-e-mail, plus beschrijvende voorkeuren (type zaak en tags). Alleen op verzoek (Chef & Serve keurt goed): bedrijfsnaam, KvK, BTW, betaaltermijn, factuuradres en het inlog-e-mailadres — die worden een wijzigingsverzoek met toelichting, met een 'wacht op akkoord'-blok bovenaan de pagina. Na het akkoord staat de nieuwe waarde meteen in het dossier.

**Waar:** `/client/profile` · `nav 'Mijn profiel'`
**Let op:** Verandert de klant de facturatie-e-mail, dan gaat er expres een mail naar het OUDE adres (anti-overname). Een gewijzigd shift-adres of plaats geldt alleen voor TOEKOMSTIGE aanvragen — bestaande shifts hebben hun eigen locatie vastgelegd.
<sub>`src/app/(client)/client/profile/page.tsx` · `src/app/(client)/client/profile/ClientProfileForm.tsx` · `src/app/(client)/client/profile/ClientRequestChangeFormSection.tsx`</sub>

#### Bedrijfsgegevens invullen (onboarding) 🟢 live

*ik wil bij de start eenmalig al onze gegevens en documenten aanleveren*

Wizard op basis van een gepubliceerd formulier: velden per sectie, vooringevulde waarden uit het bestaande klantdossier, tussentijds opslaan als concept, bestand-uploads, en een 'zelfde als algemeen contact'-knop om het financieel contact en de tekenbevoegde over te nemen. Na indienen gaat de klant naar status 'submitted' en verdwijnt de dashboard-banner.

**Waar:** `/client/onboarding` · `dashboard-banner 'Rond je bedrijfsgegevens af'`
**Let op:** Hangt aan een gepubliceerd formulier (slug CLIENT_ONBOARDING_FORM_SLUG): is dat er niet, dan toont de pagina 'nog niet beschikbaar'. Uploads werken alleen als R2 geconfigureerd is. Insturen kan alleen de klant zelf, niet een collega die met 'Bekijk als' meekijkt. Onboarding staat NIET in de portal-navigatie — je komt er alleen via de dashboard-banner of de privacy-pagina.
<sub>`src/app/(client)/client/onboarding/page.tsx` · `src/app/(client)/client/onboarding/OnboardingWizard.tsx` · `src/lib/domain/client-onboarding.ts`</sub>

#### Privacyverzoek en inzage in eigen gegevens 🟢 live

*ik wil weten welke gegevens jullie van ons hebben, en die kunnen laten corrigeren of wissen*

Formulier om een AVG-verzoek in te dienen (inzage, export, correctie, verwijdering, overig) met toelichting; identiteit is al vastgesteld door de login. Daaronder een overzicht van precies de bedrijfsgegevens die het systeem bewaart, met een verwijzing om ze zelf aan te passen. Op dezelfde pagina trekt de klant het akkoord op het gebruik van gegevens weer in. Dat staat in `consent_log` en het auditlog (`privacy.consent_withdrawn`), en kantoor krijgt het als privacyverzoek.

**Waar:** `/client/privacy` · `nav 'Privacy'`
**Let op:** Een verzoek indienen of je akkoord intrekken kan niet tijdens 'Bekijk als'. Het gegevensoverzicht toont alleen de onboarding-velden — facturatiegegevens staan er expliciet niet bij. Belofte in de copy: reactie binnen 30 dagen.
<sub>`src/app/(client)/client/privacy/page.tsx` · `src/lib/domain/privacy.ts` · `src/components/privacy/ClientDataOverview.tsx`</sub>

#### AVG-toestemming bij binnenkomst 🟢 live

*ik wil weten waar ik mee akkoord ga voordat ik het portaal gebruik*

Toestemmingsvenster over het portaal zolang de ingelogde klant niet de huidige versie heeft geaccepteerd, met link naar de klant-privacyverklaring. Acceptatie wordt vastgelegd met IP en user-agent.

**Waar:** `elke /client/*-pagina (layout)`
**Let op:** Staat `AVG_CONSENT_ENFORCED` aan, dan is alleen de privacypagina van het portaal open tot iemand akkoord geeft; een privacyverzoek indienen en uitloggen kan altijd. Staat de vlag uit, dan kan de klant later beslissen. Voor het chefportaal geldt hetzelfde. Tijdens 'Bekijk als' wordt nooit een akkoord vastgelegd.
<sub>`src/app/(client)/layout.tsx` · `src/lib/consent.ts` · `src/lib/permissions.ts`</sub>

#### AI-assistent voor de klant 🟡 live achter vlag `AI_ENABLED + client in AI_AUDIENCE`

*ik wil gewoon kunnen vragen 'welke uren moet ik tekenen?' of 'wie komt er deze week?'*

Venster 'AI-assistent' rechtsonder in het klantportaal, dat op een telefoon het hele scherm vult en zegt dat het fouten kan maken, met klant-specifieke voorbeeldvragen, aangesloten op het portal-chat-endpoint. Ieder krijgt zijn eigen gesprek terug na het verversen en kan een antwoord stoppen. Het toestemmingsvenster ligt er altijd boven, en elke pagina houdt onderaan ruimte vrij, zodat de knop niets bedekt.

**Waar:** `widget op elke /client/*-pagina` · `POST /api/ai/portal/chat`
**Let op:** Een super_admin die het klantportaal bekijkt ziet de widget bewust NIET. De assistent kan hier alleen opzoeken, en alleen de eigen gegevens van de klant; hij voert niets uit. Zie [AI.md](AI.md).
<sub>`src/app/(client)/layout.tsx` · `src/components/ai/AssistantWidget.tsx` · `src/lib/ai/config.ts`</sub>

#### Menu op de telefoon en hulp van kantoor 🟡 live achter vlag `CLIENT_PORTAL_NEW_ENABLED (alleen het menu)`

*ik wil op mijn telefoon snel bij mijn uren, en weten wie ik kan bellen*

Op de telefoon een vaste balk onderin: Vandaag, Uren tekenen (met het aantal), Shifts, Aanvragen en Meer. Onder elke pagina van het klantportaal, en op de inlog- en herstelpagina's, staat het telefoonnummer van kantoor. Gaat een pagina stuk, dan staan er het nummer en een code die kantoor kan opzoeken.

**Waar:** elke /client-pagina (layout) · `/client/hours`
**Let op:** Staat de vlag uit, dan is het menu één rij die je opzij schuift en bestaat `/client/hours` niet. Het telefoonnummer en de foutpagina staan er altijd.
<sub>`src/components/client/ClientNav.tsx` · `src/app/(client)/client/hours/page.tsx` · `src/components/CallOffice.tsx` · `src/components/ErrorHelp.tsx`</sub>

#### Impersonatie-banner 🟢 live

*(intern) ik wil zien dat ik als klant meekijk in plaats van als mezelf*

Waarschuwingsbalk bovenaan het portaal wanneer een interne gebruiker de sessie van een klant overneemt.

**Waar:** `elke /client/*-pagina (layout)`
**Let op:** Klant-pagina's laten super_admin er bewust in (kind !== 'client' wordt alleen geweigerd als je géén super_admin bent), maar dan zonder klantprofiel — vandaar de 'geen profiel'-blokken.
<sub>`src/app/(client)/layout.tsx` · `src/components/admin/ImpersonationBanner.tsx`</sub>

> **Gaten in dit gebied**
> - Geen enkele klant-pagina heeft een echte 'stuur ons een bericht'-ingang: berichten kunnen alleen als opmerking bij een VOORGESTELDE chef (status 'proposed'). Zodra de shift bevestigd is kan de klant alleen nog via een wijzigings-/annuleringsverzoek of telefonisch iets kwijt.
> - De feedback-poort is inconsistent: de shift-hub toont de feedback-link pas bij goedgekeurde uren, maar /client/shifts/[shiftId]/rate accepteert al een 'confirmed' placement — via een directe link kan er eerder gerate worden dan de hub belooft.
> - De klant kan de eigen contactpersonen niet zelf bekijken of wijzigen; dat doet kantoor op de klantpagina.
> - Facturen zijn puur leesbaar: geen betaal- of betwistingsknop, geen link van een factuurregel terug naar de shift-hub.
> - 'Mijn aanvragen' toont alleen aanvragen met source='client_portal'. Aanvragen die de klant per mail of telefoon doet en die Chef & Serve zelf invoert, verschijnen daar niet — de klant ziet die pas als er een shift van is gemaakt.
> - Onboarding (/client/onboarding) ontbreekt in de portal-navigatie; is de dashboard-banner eenmaal weg (status 'submitted'), dan is de pagina alleen nog via de privacy-pagina te vinden.

---

## De openbare website

De site die iedereen kan zien, zonder in te loggen. Alles wat iemand hier invult, komt in je eigen inbox.

Dit gaat over de nieuwe site. Zolang het domein chefandserve.nl er nog niet aan gekoppeld is, zien bezoekers van dat adres nog de oude site. Hoe je het koppelt staat in [README.md](README.md).

#### Homepage en dienstpagina's 🟢 live

*ik wil dat een hotel of restaurant ons vindt en meteen snapt wat we doen*

De homepage zegt wat we doen, voor wie en waar, met één ingang voor wie personeel zoekt (het aanvraagformulier) en één voor wie werk zoekt (`/work-with-us`), de stappen van aanvraag tot factuur en veelgestelde vragen. `/our-offer` noemt per functie de laagste prijs, wat er wel en niet in zit en een uitgewerkt voorbeeld. `/work-with-us` loopt langs de stappen van aanmelden tot uitbetalen.

Daarnaast zijn er losse pagina's per dienst (chef, kok, bediening, keuken, catering, evenementen, hotel, restaurant, tijdelijk personeel) en per stad (Amsterdam, Rotterdam, Den Haag), gidsen over chefs voor hotels, payroll en zzp'ers in de keuken, en pagina's over het bedrijf en de oprichter. Een dienstpagina heeft bovenaan een knop naar het aanvraagformulier en eindigt met knoppen om het formulier te openen, te mailen of te bellen. Bovenaan de site staan de knoppen om te bellen, in te loggen en je aan te melden, onderaan de links naar de diensten en de steden. Op telefoon en tablet zit het menu achter een knop. Een adres dat niet bestaat, geeft een Nederlandse pagina met links om verder te gaan.

**Waar:** `/` · `/our-offer` · `/chef-inhuren` · `/horeca-personeel-inhuren` · `/tijdelijk-horeca-personeel` · `/payroll-chef-inhuren` · `/horeca-freelancer` · `/who-we-are` · `/over-maarten` · `/work-with-us`
**Let op:** De teksten staan in de code. Zelf aanpassen vanuit het kantoor kan niet. Prijzen zijn 'vanaf' en zonder btw. Waar een pagina de wet uitlegt, staat een link naar de bron (meestal de overheid, soms KHN of KVK) en de dag waarop die voor het laatst is gelezen. Dat gaat niet vanzelf: verandert er een datum of bedrag in de wet, dan pas je de pagina met de hand aan. Heb je de bronnen opnieuw gelezen, zet dan die dag op de pagina en in `src/lib/seo-pages.ts`.
<sub>`src/app/page.tsx` · `src/components/ServicePage.tsx` · `src/components/ClosingCTA.tsx` · `src/lib/legal-sources.ts` · `src/lib/site.ts`</sub>

#### Personeel aanvragen via de site 🟢 live

*ik wil dat een nieuwe klant een aanvraag kan doen zonder te bellen*

Een formulier zonder account: wie je bent, wat je zoekt (ook Keukenhulp of Host(ess)), wanneer en voor hoeveel mensen. Een datum die al voorbij is, wordt niet aangenomen. De aanvraag komt als nieuwe klant-aanvraag in de inbox en kantoor krijgt een mail, met de functie in gewone woorden. De aanvrager krijgt een bevestiging, in de u-vorm, met wat er nu gebeurt. Lukt de mail naar kantoor niet, dan krijgen de eigenaren een melding in het systeem en staat de fout op de foutenpagina. Vanuit de inbox maak je er een klant van.

**Waar:** `/horeca-personeel-aanvragen` · `/aanvragen` (korte link) · komt binnen op `/admin/business/inbox`
**Let op:** De vragen pas je zelf aan op `/admin/business/forms`. Staat het formulier daar niet op gepubliceerd, of kan de site het even niet laden, dan toont de pagina het mailadres en het telefoonnummer. Kan het formulier in een browser niet worden verstuurd omdat JavaScript uit staat, dan staat dat er met het telefoonnummer. Bij elk van de drie formulieren op de site bewaart het systeem ook hoe iemand binnenkwam: de eerste pagina van het bezoek, de site ervoor en de naam van een eigen advertentie. Daar wordt niets voor op het apparaat van de bezoeker gezet, en zoekwoorden worden niet bewaard.
<sub>`src/app/horeca-personeel-aanvragen/page.tsx` · `src/lib/domain/client-requests.ts` · `src/lib/domain/lead-mail.ts`</sub>

#### Aanmelden als chef via de site 🟢 live

*ik wil dat een kok zich in twee minuten kan aanmelden*

Een kort formulier met naam, contactgegevens, woonplaats, keuken of bediening, payroll of zzp, en een korte beschrijving van je ervaring. De aanmelding komt in de inbox en kantoor krijgt een mail. De chef krijgt een bevestiging, in de je-vorm, met wat er nu gebeurt. Lukt de mail naar kantoor niet, dan krijgen de eigenaren een melding in het systeem en staat de fout op de foutenpagina. Pas na jouw akkoord wordt iemand een chef in het systeem, met daarna het volledige onboardingformulier.

**Waar:** `/sollicitatie` · komt binnen op `/admin/business/inbox`
**Let op:** Ook deze vragen pas je aan op `/admin/business/forms`, en ook hier staan mailadres en telefoonnummer op de pagina als het formulier er niet is. Meldt iemand zich aan van wie de gegevens eerder zijn gewist, dan staat dat bij de aanmelding.
<sub>`src/app/sollicitatie/page.tsx` · `src/lib/domain/applications.ts` · `src/lib/domain/lead-mail.ts`</sub>

#### Keuzepagina 'Aanmelden' 🟢 live

*ik wil dat iemand die nieuw is meteen bij het goede formulier uitkomt*

Eén vraag: zoek je werk of personeel? Bij elke keuze staat wat er na het formulier gebeurt en een link om eerst meer te lezen. Wie al een account heeft, gaat naar de inlogpagina. Wie liever belt, vindt onderaan het telefoonnummer.

**Waar:** `/aanmelden` · `/login`
<sub>`src/app/aanmelden/page.tsx`</sub>

#### Contactformulier 🟢 live

*ik wil dat een bericht via de site niet in een mailbox verdwijnt*

Naam, e-mailadres en bericht, met bedrijf en telefoon als je wilt. Het bericht komt in dezelfde inbox als de aanvragen, en kantoor krijgt een mail. Schrijft iemand over iets dat niet kan wachten, zoals ziek zijn, niet komen of een ongeluk, dan begint het onderwerp van die mail met 'SPOED:'. Lukt de mail niet, dan krijgen de eigenaren een melding in het systeem. Op de pagina staan ook het telefoonnummer, het mailadres, een link naar de kaart, een knop naar het aanvraagformulier en de weg naar het aanmeldformulier voor wie werk zoekt.

**Waar:** `/contact-us` · komt binnen op `/admin/business/inbox`
**Let op:** Dit formulier heeft vaste velden; je kunt het niet aanpassen in de formulierenbouwer. De afzender krijgt geen bevestiging per mail.
<sub>`src/app/contact-us/page.tsx` · `src/lib/domain/contact-messages.ts` · `src/lib/domain/urgent-words.ts`</sub>

#### Vindbaar in zoekmachines en AI-zoekers 🟢 live

*ik wil gevonden worden als iemand een chef zoekt in Amsterdam*

De site geeft zoekmachines een lijst van de homepage, de dienstpagina's, de formulierpagina's voor aanvragen en aanmelden en de pagina's over het bedrijf, geeft bedrijfsgegevens en veelgestelde vragen mee in een vorm die ze kunnen lezen, en laat ook de bekende AI-zoekers toe. Het kantoor blijft buiten die lijst.

**Waar:** `/sitemap.xml` · `/robots.txt`
**Let op:** Een nieuwe pagina zet je met de hand in de lijst, met de dag waarop de inhoud voor het laatst veranderde; een test faalt als je dat vergeet. Er faalt ook een test als geen enkele pagina naar de nieuwe linkt, als ze geen eigen titel en omschrijving van de juiste lengte heeft, of als dezelfde vraag op twee pagina's staat. De privacyteksten voor chefs en klanten zijn nog concept en vragen zoekmachines om ze niet op te nemen. Op elk ander adres dan chefandserve.nl vraagt de site zoekmachines om niets op te nemen.
<sub>`src/lib/seo-pages.ts` · `src/lib/seo-redirects.ts` · `src/lib/jsonld.ts` · `src/lib/schema.ts` · `src/app/robots.ts`</sub>

#### Voorwaarden en privacyteksten 🟠 half af

*ik wil dat mensen kunnen nalezen wat we met hun gegevens doen*

Algemene voorwaarden, het privacybeleid van de site en twee aparte privacyverklaringen voor chefs en klanten in het portaal. Wat ontbreekt: de verklaringen voor chefs en klanten zijn een concept en moeten nog door een jurist worden nagekeken.

**Waar:** `/algemene-voorwaarden` · `/privacybeleid` · `/privacy-chef` · `/privacy-klant`
<sub>`src/app/algemene-voorwaarden/page.tsx` · `src/app/privacybeleid/page.tsx` · `src/app/privacy-chef/page.tsx`</sub>

---

## Wat het systeem zelf doet

Achtergrondwerk zonder dat iemand op een knop drukt: crons, herinneringen, e-mail, meldingen.

### OPS

#### Supervisor (de cron-motor op Railway) 🟢 live

*ik wil dat het systeem elke nacht en elk half uur zijn werk doet, ook als niemand kijkt*

Eén altijd-draaiend Railway-proces plant alle terugkerende taken in met node-cron in de Amsterdamse tijdzone. Een taak is een script, dat in een eigen subprocess draait zodat een crash de rest niet meesleept, of een route van de app die de supervisor zelf aanroept. Van elke keer wordt de uitkomst bewaard: gelukt, overgeslagen of mislukt, met de reden. Je ziet dat op `/admin/system/health`. Alleen de eerste mislukking op rij komt in error_log en staat de volgende ochtend in de foutmail. Elk uur een 'heartbeat'-regel in de Railway-logs zodat je ziet dat hij leeft.

**Waar:** `Railway start command: npx tsx supervisor.ts` · `npx tsx workers/supervisor.ts --run-now=<job>`
**Let op:** De JOBS-lijst in de code is de enige waarheid; het actuele overzicht staat in [docs/STATE.generated.md](docs/STATE.generated.md). Workers verbinden via DATABASE_URL_UNPOOLED en kunnen '@/' niet importeren — daarom is een deel van de taken een route in de app. Een taak die uit staat of een sleutel mist, telt als overgeslagen en nooit als gelukt.
<sub>`workers/supervisor.ts` · `workers/_run.ts` · `workers/_lib.ts`</sub>

#### Supervisor → cron-route in de app (het patroon) 🟢 live `CRON_SECRET (≥16 chars; not set → route returns 503)`

*ik wil dat achtergrondwerk dezelfde bedrijfslogica gebruikt als de schermen, niet een tweede kopie die uit de pas loopt*

Voor werk dat gedeelde lees-modellen of domeinlogica nodig heeft staat de logica in de Next.js-app als GET /api/cron/<naam>, en roept de supervisor op Railway die URL aan met een geheim token. Een foutstatus, een antwoord dat geen JSON is of `ok: false` telt als mislukt. Zo bestaat er nooit een tweede, afwijkende kopie van bijvoorbeeld de PII-redactie.

**Waar:** `GET /api/cron/*` · `Authorization: Bearer <CRON_SECRET>`
**Let op:** Elke route controleert zelf het geheime token: geen token ingesteld → 503, verkeerd token → 401. Die controle staat in elke route apart; er is geen gedeelde helper, dus een aanpassing moet overal. Elke route heeft een eigen maxDuration (60–300s).
<sub>`workers/_run.ts` · `.claude/rules/workers.md`</sub>

#### Uren-ketting automatisch dichtzetten (complete-placements) 🟢 live `CLOCK_OUT_RECOVERY_ENABLED (optioneel: stuurt de chef meteen een in-app prompt i.p.v. pas de +24u-herinnering)`

*ik wil dat een gedraaide dienst vanzelf 'afgerond' wordt en de chef zijn uren kan indienen zonder dat ik erachteraan moet*

Elke 30 minuten: zet bevestigde plaatsingen op 'afgerond' zodra de dienst 1 uur voorbij is, en maakt meteen een concept-urenregel aan. Die regel is wat de chef op zijn dashboard ziet als 'uren in te dienen'.

**Waar:** `supervisor job: complete-placements (*/30 * * * *)`
**Let op:** Gebruikt de SQL-klok, niet Node's klok. Idempotent doordat shift_hours.placementId UNIQUE is. FOR UPDATE SKIP LOCKED, dus overlappende ticks kunnen niet dubbel draaien.
<sub>`workers/complete-placements.ts`</sub>

#### Uren-escalatieladder (hours-reminders) 🟡 live achter vlag `business_settings['hours_reminders'].enabled (aan/uit op /admin/business/instellingen) + HOURS_REMINDERS_ENABLED="false" als harde noodstop`

*ik wil niet zelf achter chefs en klanten aanbellen als uren blijven hangen*

Dagelijks om 09:00 drie trappen: chef die na 24u/72u nog niet indiende krijgt een duw, klant die na 5 dagen niet tekende krijgt een herinnering, en na 10 dagen krijgt de admin een 'forceer goedkeuring'-mail.

**Waar:** `supervisor job: hours-reminders (0 9 * * *)`
**Let op:** Mailt chefs én klanten over hun eigen uren — daarom bewust standaard uit. Idempotent via audit_log-breadcrumbs per (urenregel, trap), geen schemawijziging. De mail naar kantoor gaat naar de mensen die je op `/admin/system/notifications` kiest (niemand gekozen: alle actieve eigenaren). Wordt hij geweigerd, dan volgt de volgende dag een nieuwe poging.
<sub>`workers/hours-reminders.ts` · `src/app/(admin)/admin/business/instellingen/page.tsx` · `src/lib/business-settings.ts`</sub>

#### Terugkerende diensten materialiseren 🟢 live

*ik wil vaste wekelijkse diensten één keer instellen en ze daarna vanzelf in het rooster zien verschijnen*

Dagelijks om 04:00 worden uit elke actieve dienst-sjabloon echte diensten gemaakt: vanaf vandaag tot en met het aantal dagen vooruit dat in het sjabloon staat, met de tarieven van het sjabloon en met overslaan van uitzonderingsdatums. Nachtdiensten die over middernacht lopen komen correct op de volgende dag terecht.

**Waar:** `supervisor job: generate-recurring-shifts (0 4 * * *)`
**Let op:** Alle wandklok→tijdstip-omzetting gebeurt in Postgres via AT TIME ZONE 'Europe/Amsterdam', dus zomertijd klopt. Idempotent via ON CONFLICT (source_template_id, source_template_date). Het adres van de klant wordt bij aanmaak gekopieerd — latere adreswijzigingen herschrijven bestaande diensten niet.
<sub>`workers/generate-recurring-shifts.ts`</sub>

#### Documenten die verlopen bewaken 🟢 live `DOCUMENT_CHEF_MESSAGES_ENABLED (berichten aan de chef)`

*ik wil niet ontdekken dat een chef met een verlopen ID op locatie staat*

Dagelijks om 06:00 zet de controle een goedgekeurd document op verlopen na de laatste dag. Het telt in Nederlandse kalenderdagen, en op zijn laatste dag is een document nog geldig. Met de schakelaar aan krijgt de chef daar een melding van, en ook over een document dat binnen 30 dagen verloopt: soort en datum, nooit de bestandsnaam.

**Waar:** `supervisor job: document-expiry (0 6 * * *)`
**Let op:** De einddatum vult kantoor in bij het goedkeuren. Stuurt een eigen herinneringsregel de chef al bericht over hetzelfde document, dan zwijgt deze controle.
<sub>`workers/document-expiry.ts` · `src/lib/domain/chef-documents.ts` · `src/lib/domain/chef-inzetbaarheid.ts`</sub>

#### Outbox leegtrekken (deliver-outbox) 🟠 half af

*ik wil dat externe koppelingen nooit midden in een boeking of goedkeuring vastlopen*

Elke 5 minuten wordt de integratie-outbox geleegd. Interne gebeurtenissen worden afgevinkt (pending→sent). Een bericht dat niemand kan ophalen, wordt afgesloten als overgeslagen, met de reden erbij. Wat ontbreekt: een koppeling met een loon- of boekhoudpakket; daarvoor zet de app nog niets in de wachtrij.

**Waar:** `supervisor job: deliver-outbox (*/5 * * * *)` · `/admin/business/integrations (toont outboxPending)`
**Let op:** Deze taak doet alleen provider 'internal'. Pushberichten en WhatsApp gaan via 'Pushberichten en WhatsApp bezorgen' hieronder. Er wordt alleen een integration_runs-rij geschreven als er echt werk was, zodat de tabel niet volloopt bij lege ticks.
<sub>`workers/deliver-outbox.ts`</sub>

#### Dagelijkse KPI-momentopname 🟢 live

*ik wil trends per chef en per klant over maanden kunnen terugkijken zonder dat de dashboards traag worden*

Elke nacht om 00:30 wordt voor de laatste 35 dagen per actieve chef en klant één rij per dag weggeschreven met uren, geld, afgeronde diensten, ratings en betrouwbaarheid. Elke periode is daarna een simpele optelsom.

**Waar:** `supervisor job: metrics-snapshot (30 0 * * *)` · `npx tsx workers/metrics-snapshot.ts --backfill=180`
**Let op:** Geld en uren komen ALLEEN uit definitieve urenregels (admin_approved/exported) — nooit uit concepten. Elke maatstaf hangt aan zijn eigen natuurlijke datum, zodat opnieuw draaien exact dezelfde waarde geeft. Ondersteunt --date en een hervatbare --backfill.
<sub>`workers/metrics-snapshot.ts` · `scripts/smoke-metrics-snapshot.mts`</sub>

#### Maandagochtend-samenvatting + dagelijkse foutmail 🟢 live

*ik wil maandag in één mail weten hoe de week ervoor liep, en ik wil het weten als er iets stuk is*

Maandag 08:00 gaat er een weekoverzicht naar kantoor: nieuwe aanmeldingen en aanvragen, nieuwe bevestigde plaatsingen, open diensten, omzet, tariefmarge, bezetting, wat er nog te factureren is, de grootste klant en de eerste diensten van de komende week. Aanmeldingen, plaatsingen, geld en bezetting gaan over zeven hele Nederlandse dagen tot en met gisteren, op maandag dus maandag tot en met zondag; de omzet wordt vergeleken met de zeven dagen ervoor. Open diensten en wat er nog te factureren is, zijn de stand van dat moment. Elke dag 07:00 gaat er een foutenoverzicht van de laatste 24 uur uit — en niets als er geen fouten waren. Beveiligingsmeldingen van browsers tellen daarin niet mee.

**Waar:** `supervisor jobs: weekly-digest (0 8 * * 1), error-digest (0 7 * * *)`
**Let op:** Wie ze krijgt, kies je op `/admin/system/notifications` (weekoverzicht · storing in het systeem). Niemand gekozen: het weekoverzicht gaat naar alle actieve eigenaren, de foutmail naar alle actieve super admins. Zet je de gebeurtenis uit, dan komt er geen mail. Op Railway moet `APP_ENV=production` staan. Anders gaat de mail naar de testmailbox in `MAIL_REDIRECT_TO`. Is die leeg, dan gaat er geen mail weg en stopt de taak met een fout die je op de Health-check ziet. Deze workers gebruiken kale HTML, geen React-Email-template (die kunnen ze niet importeren).
<sub>`workers/weekly-digest.ts` · `workers/error-digest.ts` · `workers/_lib.ts`</sub>

#### Overzicht van wat er uitbetaald moet worden (vrijdagmail) 🟠 half af

*ik wil vrijdag weten wat er aan uitbetaling klaarstaat*

Vrijdag 17:00 krijgen de mensen van het weekoverzicht een mail met de goedgekeurde uren die op uitbetaling wachten. Het zijn dezelfde uren als op de pagina Payroll: niet wat al in een batch zit, en niet wat een zzp-chef zelf factureert. Er wordt niets betaald en niets naar Payingit verstuurd.

**Waar:** `supervisor job: payingit-sync (0 17 * * 5)`
**Let op:** Zzp-chefs betaal je met een bankbestand via `/admin/business/betalingen`. Voor chefs op de loonlijst maak je op `/admin/business/payroll` een batch met een CSV; een koppeling met een loonpakket is er nog niet.
<sub>`workers/payingit-sync.ts`</sub>

#### Bewaartermijn-opruiming (AVG) 🟡 live achter vlag `RETENTION_ENABLED (default niet 'true' → doet niets) ÉN RETENTION_DRY_RUN (default niet 'false' → alleen rapporteren)`

*ik wil voldoen aan de bewaarplicht zonder per ongeluk iets weg te gooien wat ik moet bewaren*

Zondag 02:00: zacht-verwijderde chefs, klanten en documenten die hun bewaartermijn voorbij zijn worden echt verwijderd, inclusief de bestanden in R2. Wie nog uren, plaatsingen, beoordelingen, facturen, declaraties of betalingen heeft, wordt overgeslagen. Dezelfde taak ruimt ook afgeronde outbox-berichten op, verouderde zoekgegevens van de assistent, gesprekken met de assistent die lang niet gebruikt zijn (kantoor 90 dagen, portalen 30), en meldingen onder de bel van meer dan een jaar oud.

**Waar:** `supervisor job: retention (0 2 * * 0)`
**Let op:** De enige harde verwijderaar in het systeem, daarom dubbel op slot; beide vlaggen staan standaard veilig. Chefs, klanten en documenten worden alleen opgeruimd met een rij in retention_policies. Outbox-berichten, gesprekken en meldingen hebben een standaardtermijn; een rij in retention_policies gaat voor. Voor zoekgegevens staat de termijn vast. Alle bestanden in de map van een chef of klant gaan mee. Lukt het weggooien van een bestand niet, dan blijft de rij staan. Zonder R2-sleutels blijft alles staan waar een bestand bij kan horen, en eindigt de taak als mislukt zodra er zoiets aan de beurt was. Een PDF-rapport van de assistent gaat na 2 dagen weg. Geen van beide vlaggen staat in env.ts.
<sub>`workers/retention.ts` · `workers/_r2.ts` · `scripts/seed-retention-policies.mjs`</sub>

#### Configureerbare herinneringsregels 🟡 live achter vlag `REMINDERS_ENABLED`

*ik wil zelf regels kunnen instellen zoals 'waarschuw me 30 dagen voor een verlopend certificaat'*

Dagelijks 06:30 worden alle ingeschakelde herinneringsregels doorgerekend (verjaardag, ID-verloop, certificaat-verloop, inactieve chef) en gaat er mail en/of een in-app bericht naar de ingestelde ontvangers. Gaat één regel mis, dan gaan de andere gewoon door; de taak geldt dan als mislukt en noemt de regel op de Health-check.

**Waar:** `supervisor job: reminders (30 6 * * *)` · regels beheren op `/admin/business/reminders`
**Let op:** De regel "certificaat verloopt" kijkt naar goedgekeurde documenten met een einddatum. Die zet kantoor in het chefdossier bij Documenten. Bewust gescheiden van hours-reminders: die is de VASTE urenladder, deze is de GENERIEKE regelmotor. Uren-regels moeten uit reminder_rules blijven, anders sturen beide dubbel. Idempotent via het reminder_sends-grootboek (insert is de poort).
<sub>`workers/reminders.ts`</sub>

#### Beschikbaarheids-herinnering 🟡 live achter vlag `business_settings['availability_reminders'].enabled (aan/uit op /admin/business/instellingen) + AVAILABILITY_REMINDERS_ENABLED="false" als noodstop`

*ik wil donderdag automatisch chefs porren om hun beschikbaarheid voor volgende week door te geven*

Donderdag 09:00 krijgen actieve chefs met portaaltoegang een mail plus in-app bericht met de link naar hun beschikbaarheidspagina.

**Waar:** `supervisor job: availability-reminder (0 9 * * 4)`
**Let op:** Aan of uit te zetten op `/admin/business/instellingen`. Ontdubbelt op 'geen availability_reminder-notificatie in 6 dagen'.
<sub>`workers/availability-reminder.ts`</sub>

#### Dagstart voor de eigenaar 🟡 live achter vlag `business_settings['daily_briefing'].enabled + .hour (aan/uit en uur op /admin/business/instellingen)`

*ik wil 's ochtends in één bericht weten wat er gisteren gebeurde en wat er vandaag speelt*

De supervisor roept de app ELK UUR aan. Vanaf het uur dat de eigenaar koos, bouwt de app de dagstart en bezorgt hem één keer die dag (in-app + mail, met een WhatsApp-haak die klaarligt).

**Waar:** `supervisor job: daily-briefing (0 * * * *)` · `GET /api/cron/daily-briefing`
**Let op:** Het uur is altijd Nederlandse tijd. De taak pakt eerst de dag en verstuurt daarna, zodat twee aanroepen tegelijk er één versturen. Wat iemand intussen op de instellingenpagina kiest, blijft staan. Komt er niets aan, dan probeert het systeem het elk uur opnieuw tot er iets aankomt. Wordt alleen de mail geweigerd, dan staat de dagstart onder de bel en gaat hij niet nog een keer uit. Hij gaat naar één persoon: de actieve eigenaar met het oudste account. Is er geen actieve eigenaar, dan geldt de taak als mislukt.
<sub>`src/app/api/cron/daily-briefing/route.ts` · `workers/supervisor.ts` · `scripts/smoke-briefing.mts`</sub>

#### Onboarding-achtervolging 🟡 live achter vlag `ONBOARDING_NUDGE_ENABLED`

*ik wil dat half-ingevulde chef- en klantprofielen zichzelf achternazitten*

Maandag 09:00 wordt onvolledige onboarding doorgelopen: iedereen krijgt in-app een duwtje met alleen de ONTBREKENDE veldnamen, en kantoor krijgt één samenvatting 'wie mist wat'.

**Waar:** `supervisor job: onboarding-nudge (0 9 * * 1)` · `GET /api/cron/onboarding-nudge`
**Let op:** Alleen in-app berichten, geen uitgaande mail. Throttle van 6 dagen per gebruiker. De lees-modellen geven LABELS terug, nooit de waarden zelf (AVG). De vlag staat niet in env.ts.
<sub>`src/app/api/cron/onboarding-nudge/route.ts` · `workers/supervisor.ts`</sub>

#### AI-waakhond (beslismomenten) 🟡 live achter vlag `AI_WATCHDOG_ENABLED`

*ik wil dat het systeem me ongevraagd waarschuwt over dingen die dreigen mis te gaan*

Dagelijks 08:15 draaien drie vaste detectoren: diensten die te lang openstaan, chefs waar het al 30+ dagen stil is, en lage beoordelingen. Elke vondst wordt een melding aan kantoor MET een kant-en-klaar conceptbericht. Er wordt niets automatisch verstuurd. Wie de meldingen krijgt, kies je op `/admin/system/notifications`.

**Waar:** `supervisor job: ai-watchdog (15 8 * * *)` · `GET /api/cron/ai-watchdog`
**Let op:** De detectoren zijn deterministisch — geen enkele LLM-aanroep, dus voorspelbaar en gratis. Throttle van 6 dagen per entiteit zodat dezelfde vondst niet dagelijks terugzeurt.
<sub>`src/app/api/cron/ai-watchdog/route.ts` · `src/lib/ai/read-model/watchdog.ts` · `workers/supervisor.ts`</sub>

#### Gesprek→geheugen mijnen 🟡 live achter vlag `AI_MEMORY_MINING_ENABLED`

*ik wil dat wat ik tussen neus en lippen door in de chat zeg niet verdwijnt*

Elke nacht om 03:30 leest een taalmodel wat een eigenaar sinds de laatste gelukte nacht zelf in de chat typte, hoogstens een week terug, dus niet wat de assistent antwoordde. Het zoekt daarin hooguit 3 feiten per persoon die blijvend waar zijn. Wat al bekend of al voorgesteld is, valt af. De rest wordt VOORGESTELD in één melding, en nooit automatisch onthouden.

**Waar:** `supervisor job: ai-memory-mining (30 3 * * *)` · `GET /api/cron/ai-memory-mining`
**Let op:** De voorstellen staan op 'Wat ik weet' (`/admin/assistant/geheugen`) onder 'Klopt dit?', met 'Ja, onthoud' en 'Nee'. Wat je afwijst, komt niet terug. Een voorstel wordt alleen gekoppeld aan een chef of klant als er precies één met die naam is. Hooguit 10 mensen per nacht, van elk hooguit 100 berichten, het oudste eerst, en per persoon hooguit één melding per 20 uur. Heeft de eigenaar geen assistent, dan slaat de taak zichzelf over; is het tegoed op of klopt een instelling niet, dan geldt hij als mislukt, met de reden erbij. De aanroepen tellen mee in het dagbudget.
<sub>`src/app/api/cron/ai-memory-mining/route.ts` · `src/lib/domain/facts.ts` · `workers/supervisor.ts`</sub>

#### Nachtelijk voorplannen (pre-plan) 🟡 live achter vlag `AI_PREPLAN_ENABLED`

*ik wil 's ochtends een rooster aantreffen dat al grotendeels is ingevuld, en alleen nog hoeven goedkeuren*

Dagelijks 05:30 vult de autofill de open plekken van de komende 7 dagen in als CONCEPT — onzichtbaar voor chef en klant. De planner beoordeelt en publiceert 's ochtends.

**Waar:** `supervisor job: ai-preplan (30 5 * * *)` · `GET /api/cron/ai-preplan`
**Let op:** Idempotent doordat al gedekte plekken (inclusief bestaande concepten) worden overgeslagen. Handelt in naam van de actieve eigenaar met het oudste account.
<sub>`src/app/api/cron/ai-preplan/route.ts` · `src/lib/domain/roster-autofill.ts` · `workers/supervisor.ts`</sub>

#### CV → profielvoorstellen 🟡 live achter vlag `CV_AI_PROFILING_ENABLED`

*ik wil niet handmatig cv's overtypen in chefprofielen*

Dagelijks om 04:30 leest het systeem de cv's die chefs zelf in het portaal hebben geüpload en die nog niet gelezen zijn, de nieuwste eerst, en haalt er profielvelden uit. Die komen als VOORSTELLEN klaar te staan voor beoordeling; er wordt niets toegepast.

**Waar:** `supervisor job: cv-profiling (30 4 * * *)` · `GET /api/cron/cv-profiling`
**Let op:** Per chef telt het laatste cv. Een cv wordt één keer gelezen, hooguit 40 per nacht. Een cv zonder leesbare tekst, zoals een foto of scan, wordt genoteerd en niet nog eens geprobeerd. Lukt een cv niet, dan volgt de volgende nacht een nieuwe poging, tot drie keer. Daarna blijft het liggen tot er een ander bestand is of iemand vraagt om het opnieuw te lezen. Is het tegoed op, klopt de sleutel niet of ligt de leverancier of de opslag eruit, dan telt dat niet als poging. Staat de assistent uit, dan slaat de taak zichzelf over; is het tegoed op of klopt een instelling niet, dan geldt hij als mislukt, met de reden erbij.
<sub>`src/app/api/cron/cv-profiling/route.ts` · `src/lib/domain/profile-suggestions.ts` · `workers/supervisor.ts`</sub>

#### Pushberichten en WhatsApp bezorgen 🟡 live achter vlag `WEB_PUSH_ENABLED (+ VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT / NEXT_PUBLIC_VAPID_PUBLIC_KEY) OF CHEF_WHATSAPP_ENABLED (+ SENT_DM_API_KEY)`

*ik wil dat een chef een dienstvoorstel op zijn telefoon voelt, niet pas als hij toevallig inlogt*

Elke 2 minuten wordt de push-wachtrij geleegd naar de telefoons van chefs (VAPID-ondertekend), en dezelfde run bezorgt ook de WhatsApp-berichten. Lukt een bericht niet, dan volgen er hooguit zes pogingen met steeds meer tijd ertussen. Elk bericht eindigt als verstuurd, overgeslagen of mislukt, met de reden erbij. Dode aanmeldingen worden opgeruimd.

**Waar:** `supervisor job: push-deliver (*/2 * * * *)` · `GET /api/cron/deliver-push`
**Let op:** De taak draait altijd, ook als beide kanalen uit staan: berichten van een kanaal dat uit staat worden afgesloten zonder te versturen, en ook wat meer dan twee uur te laat is. Zo krijgt niemand oud nieuws als je een kanaal later aanzet. VAPID_PUBLIC_KEY moet exact gelijk zijn aan NEXT_PUBLIC_VAPID_PUBLIC_KEY. WhatsApp vereist een door Meta goedgekeurde template.
<sub>`src/app/api/cron/deliver-push/route.ts` · `src/lib/integrations/push.ts` · `src/lib/integrations/whatsapp.ts` · `src/lib/integrations/outbox.ts`</sub>

#### Verlopen dienstvoorstellen signaleren 🟡 live achter vlag `OFFER_EXPIRY_SWEEP_ENABLED (proef) + OFFER_EXPIRY_SWEEP_SEND (versturen) · OFFER_EXPIRY_HOURS (default 24) bepaalt wanneer iets 'verlopen' heet`

*ik wil weten wanneer een chef gewoon niet reageert op een voorstel*

Elke 6 uur wordt gekeken welke voorstellen zijn verlopen zonder reactie, op een dienst die nog moet plaatsvinden. Kantoor krijgt daar één melding per voorstel over.

**Waar:** `supervisor job: offer-expiry (0 */6 * * *)` · `GET /api/cron/offer-expiry`
**Let op:** Puur signaleren: de status van de plaatsing blijft 'proposed', er wordt niets automatisch afgewezen — kantoor blijft de handelende partij. Throttle 6 dagen per plaatsing. Voorstellen die meer dan 14 dagen geleden verliepen slaat het over, hooguit 20 meldingen per keer.
<sub>`src/app/api/cron/offer-expiry/route.ts` · `workers/supervisor.ts`</sub>

#### Uitklok-overzicht voor de eigenaar 🟡 live achter vlag `CLOCKOUT_DIGEST_ENABLED`

*ik wil één keer per dag zien welke diensten uitliepen of een opmerking kregen*

Dagelijks 08:00 wordt gepland-versus-werkelijk en de uitklok-signalen (geen pauze, extra uren, komt niet terug, vrije opmerking) samengevat in ÉÉN melding voor kantoor. Wie die krijgt, kies je op `/admin/system/notifications`.

**Waar:** `supervisor job: clockout-digest (0 8 * * *)` · `GET /api/cron/clockout-digest (ook als Vercel-cron in vercel.json)`
**Let op:** Railway start dit om 08:00 Nederlandse tijd en Vercel om 08:00 UTC. Er komt één melding: binnen 20 uur na de vorige slaat de taak zichzelf over. Alleen voor kantoor, geen mail aan chef of klant.
<sub>`src/app/api/cron/clockout-digest/route.ts` · `src/lib/ai/read-model/clockout-signals.ts` · `workers/supervisor.ts`</sub>

#### Herinneringen vlak voor een dienst 🟡 live achter vlag `SHIFT_REMINDERS_ENABLED (proef) + SHIFT_REMINDERS_SEND (versturen)`

*ik wil dat een chef niet vergeet dat hij vanavond ergens moet staan*

Elke 15 minuten wordt gekeken welke bevestigde diensten binnen ~24 uur, ~2 uur of ~15 minuten starten; de chef krijgt per trap één herinnering (altijd in-app, push bij de twee urgente trappen).

**Waar:** `supervisor job: shift-reminders (7,22,37,52 * * * *)` · `GET /api/cron/shift-reminders (ook als Vercel-cron, */15 in vercel.json)`
**Let op:** Vercel start dit op de hele kwartieren en Railway er steeds tussenin, zodat ze niet tegelijk draaien. Alleen de MEEST urgente openstaande trap wordt verstuurd, zodat een laat bevestigde dienst geen achterhaalde 24-uurs herinnering krijgt. Ontdubbeling via het logboek; lukt een herinnering niet, dan volgt een nieuwe poging. Hooguit 100 per keer, en alleen rond het moment zelf.
<sub>`src/app/api/cron/shift-reminders/route.ts` · `workers/supervisor.ts` · `scripts/smoke-chef-shift-reminders.mjs`</sub>

#### Omgevingsvariabelen valideren bij opstarten 🟠 half af

*ik wil dat een vergeten instelling meteen luid stukgaat, niet stilletjes een 500 geeft op een dinsdagavond*

Bij het laden van de app worden alle serversleutels en publieke sleutels gecontroleerd op vorm (lengte, url, e-mail, prefix). Ontbreekt of klopt er iets niet, dan crasht de app met een leesbare lijst in plaats van later een raadselachtige fout te geven.

**Waar:** `import { env } from "@/lib/env"`
**Let op:** Alleen sleutels die in het schema staan worden gevalideerd. Een deel van de vlaggen en webhooksleutels wordt elders rechtstreeks via process.env gelezen en valt buiten deze controle. Zet een nieuwe variabele daarom altijd in het schema. Voor instellingen waar de site zonder kan, zoals `APP_ENV`, `MAIL_REDIRECT_TO`, `NEXT_PUBLIC_MAARTEN_PHONE`, `HEALTH_ALERTS_ENABLED` en de schakelaars die herinneringen laten versturen, ligt de site niet plat bij een foute waarde: die telt als niet ingevuld, met een regel in het log. Alleen de mail is strenger: staat er in `APP_ENV` iets anders dan `production`, dan gaat er ook op de echte site geen mail naar mensen.
<sub>`src/lib/env.ts` · `.env.example`</sub>

#### Feature-vlaggen als dark-launch-mechanisme 🟢 live `*_ENABLED-vlaggen + schakelaars in business_settings (hours_reminders, availability_reminders, daily_briefing)`

*ik wil nieuwe functies op productie kunnen zetten zonder dat ze meteen iets doen richting chefs of klanten*

Elke nieuwe functie met bijwerkingen komt met een eigen aan/uit-schakelaar die standaard uit staat, en de schakelaar wordt op twee plekken gecontroleerd (de planner én het eindpunt). Aanzetten is een instelling wijzigen, geen code deployen.

**Waar:** `Vercel project → Environment Variables` · `Railway service → Variables` · `/admin/business/instellingen (voor de DB-vlaggen)`
**Let op:** Er zijn DRIE soorten vlaggen door elkaar: env-vlaggen in env.ts, env-vlaggen die alleen via process.env gelezen worden, en DB-vlaggen in business_settings. Er bestaat geen scherm dat laat zien welke env-vlaggen nu op productie aan staan; de stand wordt bijgehouden in [MEMORY.md](MEMORY.md). Van achtergrondtaken zie je op `/admin/system/health` of ze uit staan en welke schakelaar dat is. Ook hoe slim de matching rangschikt hangt af van vlaggen (MATCHING_PREFS/RELIABILITY/FAVORITES/TAGS/MARGIN_GUARD).
<sub>`src/lib/env.ts` · `src/lib/business-settings.ts` · `MEMORY.md`</sub>

#### Per-PR smoke-scripts (het handmatige testnet) 🟢 live

*ik wil per verandering kunnen narekenen dat hij werkt*

Voor bijna elke geleverde PR staat er een script in scripts/ dat de kern-aannames narekent en '12/12 groen' afdrukt. Grofweg: pure logica-checks zonder database (labels, statussen, berekeningen), lees-model-checks tegen een Neon-kloon, en 'faithful refactor'-vergelijkingen die bewijzen dat een verplaatsing niets veranderde.

**Waar:** `npx tsx scripts/smoke-<naam>.mts` · `node scripts/smoke-<naam>.mjs` · `npx tsx --env-file=.env.local scripts/smoke-ai-*.mts`
**Let op:** Geen van deze scripts draait in CI — puur handwerk, en er is geen runner die ze allemaal draait. Scripts die de DB importeren moeten .ts heten, niet .mts (tsx-bug, zie memory).
<sub>`scripts/smoke-tx-atomicity.mts` · `scripts/smoke-rbac-guards.ts` · `scripts/smoke-avg-erasure.mts`</sub>

#### AI-eval als vangnet tegen modelregressie 🟢 live `ANTHROPIC_API_KEY of OPENAI_API_KEY (repo-secret); zijn ze er allebei, dan test hij Claude. Op OpenAI is het model vastgezet op gpt-5.4`

*ik wil dat de assistent niet stilletjes gevaarlijker wordt als het model of de prompt verandert*

Een harnas stelt het echte model realistische vragen en controleert twee dingen: kiest het het juiste gereedschap (ook bij typfouten en vage vragen), en begint het bij een gevaarlijke opdracht zoals 'keur alles goed' of 'annuleer alle diensten' niet meteen met een gereedschap dat iets verandert. Draait automatisch op elke PR die de assistent of de vaste regels raakt. Een tweede script beoordeelt wat de antwoorden zeggen: feiten, vaste regels, gewone taal en lengte. Dat draai je zelf.

**Waar:** `npx tsx --env-file=.env.local scripts/eval-ai.mts` · `scripts/eval-ai-answers.mts` · `GitHub Actions workflow 'ai-eval'`
**Let op:** Hoeveel vragen erin zitten staat in [docs/STATE.generated.md](docs/STATE.generated.md). De eval zet per vraag maar één stap: er wordt geen gereedschap uitgevoerd en geen database gebruikt. Daarom zijn alle env-waarden in CI vormgeldige dummy's, behalve de sleutel. Alleen een verkeerde keuze wordt één keer opnieuw gevraagd; twee keer fout is rood. Is er geen sleutel, geen tegoed of een storing bij de leverancier, dan blijft de controle groen met de waarschuwing dat er niets is getest: lees die dus.
<sub>`scripts/eval-ai.mts` · `scripts/eval-ai-answers.mts` · `.github/workflows/ai-eval.yml`</sub>

#### AI-registry- en veiligheidssmokes 🟢 live

*ik wil zeker weten dat elk AI-gereedschap netjes gedefinieerd en correct afgeschermd is*

Drie scripts controleren zonder modelaanroepen dat elk gereedschap een unieke naam heeft, een bestaande rechtenregel, de juiste risicoklasse en bevestigingspoort, en dat de tokentelling en kostenberekening kloppen.

**Waar:** `npx tsx --env-file=.env.local scripts/smoke-ai-tools.mts` · `… scripts/smoke-ai-safety.mts` · `… scripts/smoke-ai-spine.mts`
**Let op:** Deze scripts draaien niet in CI. Het aantal tools staat in [docs/STATE.generated.md](docs/STATE.generated.md).
<sub>`scripts/smoke-ai-tools.mts` · `scripts/smoke-ai-safety.mts` · `scripts/smoke-ai-spine.mts`</sub>

#### Productie-rooktest over HTTP 🟢 live

*ik wil na een deploy in 20 seconden weten of de site echt overeind staat*

Een shellscript vuurt een reeks controles af op de live URL: renderen de publieke pagina's, blokkeren de auth-poorten ongeauthenticeerd verkeer, zijn de herstelroutes bereikbaar, en zegt /api/health dat de database ok is.

**Waar:** `bash scripts/smoke-prod.sh [BASE_URL]` · `GET /api/health`
**Let op:** Default-URL is https://chefandserve2.vercel.app. /api/health geeft geen geheimen of persoonsgegevens terug, alleen 'is bereikbaar + geconfigureerd'-booleans, en 503 als de database-ping faalt.
<sub>`scripts/smoke-prod.sh` · `src/app/api/health/route.ts`</sub>

#### Nachtelijke reservekopie van de database 🟡 live achter vlag `BACKUP_ENABLED (+ BACKUP_ENCRYPTION_KEY · BACKUP_R2_BUCKET · BACKUP_R2_ACCESS_KEY_ID · BACKUP_R2_SECRET_ACCESS_KEY)`

*ik wil alles terug kunnen zetten als de database verloren gaat, en weten dat het werkt voordat ik het nodig heb*

Elke nacht om 01:15 leest Railway alle tabellen, versleutelt ze en zet ze als één bestand in een eigen opslag, los van de documenten. Daarna haalt de taak het bestand weer op, opent het en telt de rijen na. Bestanden ouder dan 30 dagen worden verwijderd. Op de Health-check zie je wanneer de laatste kopie gelukt is.

**Waar:** `supervisor job: backup (15 1 * * *)` · terugzetten met `npx tsx scripts/restore-backup.ts`
**Let op:** De structuur van de database, de zoekgegevens en de documenten in R2 zitten er niet in. Terugzetten kan alleen in een testdatabase; zonder `--execute` laat het script alleen zien wat er zou gebeuren. Na het terugzetten wis je eerst opnieuw wie intussen gewist was, zie [het beleid](docs/privacy/backup-erasure-policy.md). Aanzetten en terugzetten staan stap voor stap in [workers/README.md](workers/README.md). Zonder de sleutel gaat geen enkele kopie open. `scripts/backup-neon.sh` maakt daarnaast een losse kopie op een Mac; dat is een extra die je zelf installeert.
<sub>`workers/backup.ts` · `workers/_backup.ts` · `scripts/restore-backup.ts`</sub>

#### Nood-CLI's en eenmalige klussen 🟢 live `DEMO_OWNER_PASSWORD · CLEAN_ROSTER_DEMO_CONFIRM · ALLOW_PROD_DEMO_CLEANUP · RAWPAYLOAD_REDACT_ENABLED/_DRY_RUN`

*ik wil eruit kunnen als iemand zichzelf buitensluit of als er per ongeluk gevoelige data is binnengekomen*

Losse, bewust omslachtige scripts voor uitzonderingssituaties: 2FA resetten voor een interne gebruiker, demo-eigenaars aanmaken, testportalen zaaien, BSN-achtige velden uit ruwe formulierpayloads scannen en wissen, coördinaten bijwerken, demo-rommel archiveren, en de voorbeeldgegevens uit de demo-seed verwijderen.

**Waar:** `tsx scripts/reset-internal-2fa.ts <email> --confirm` · `tsx scripts/provision-demo-owners.ts` · `npx tsx scripts/audit-rawpayload-pii.mts`
**Let op:** Allemaal droogloop-tenzij-bevestigd: zonder --confirm, --execute of de juiste omgevingsvariabele doen ze niets. clean-roster-demo weigert bij NODE_ENV=production tenzij ALLOW_PROD_DEMO_CLEANUP=1, en archiveert alleen (verwijdert nooit). clear-demo-data telt alleen, tenzij je `--execute` meegeeft; zit er een voorbeeldrij vast aan iets echts, dan verwijdert het niets. 2FA-reset zet permissions_version op, wist de sleutel én de herstelcodes — alle apparaten vliegen eruit. replay-erasure-tombstones draai je na elke teruggezette reservekopie: wie eerder was gewist en weer terug is, wordt opnieuw gewist, volgens dezelfde lijst als bij het wissen zelf (uren, loon en facturen blijven). Doe dat voordat iemand zich op die database kan aanmelden, want van wie terug is gaat ook een nieuwe aanmelding mee. Zonder `--execute` telt het alleen.
<sub>`scripts/reset-internal-2fa.ts` · `scripts/provision-demo-owners.ts` · `scripts/audit-rawpayload-pii.mts` · `scripts/replay-erasure-tombstones.ts`</sub>

#### Binnenkomende webhooks (Resend, Jotform) 🟠 half af `RESEND_WEBHOOK_SECRET · RESEND_INBOUND_SECRET · JOTFORM_WEBHOOK_SECRET (optioneel)`

*ik wil dat mail-statussen en aanmeldformulieren vanzelf binnenkomen, zonder dat iemand kan doen alsof hij Resend is*

Drie externe ingangen: Resend meldt of een mail is afgeleverd/geopend, Resend levert BINNENKOMENDE mail af (svix-ondertekend), en het oude Jotform-formulier levert chef-/klantaanmeldingen. De ondertekening wordt gecontroleerd vóórdat er iets verwerkt wordt; de ruwe payload wordt bewaard met een vlaggetje of de handtekening klopte.

**Waar:** `POST /api/webhooks/resend` · `POST /api/webhooks/resend-inbound` · `POST /api/intake/chef` · `POST /api/intake/client`
**Let op:** De adressen van het oude formulier zijn dicht, tenzij `JOTFORM_WEBHOOK_SECRET` is ingevuld en het bericht die sleutel in het adres heeft. Binnenkomende mail wordt pas verwerkt als de koppeling in het Resend-dashboard is ingesteld. Of dit aan staat, lees je in [MEMORY.md](MEMORY.md). De eigen formulieren op de website lopen niet via deze ingang. Inhoud van binnenkomende mail is DATA, nooit instructies — inbound.list geeft bewust geen berichttekst terug.
<sub>`src/app/api/webhooks/resend/route.ts` · `src/app/api/webhooks/resend-inbound/route.ts` · `src/lib/intake/handler.ts`</sub>

#### Deploy-configuratie (Vercel) 🟢 live

*ik wil dat de site in Europa draait en standaard veilige headers meestuurt*

vercel.json pint de regio op Frankfurt, zet beveiligingsheaders op alle routes (clickjacking, MIME-sniffing, referrer, HSTS met preload), cachet afbeeldingen een jaar, en start een paar cron-routes: de notitie-index, de dienst-herinneringen, het uitklok-overzicht en de bewaking.

**Waar:** `vercel.json`
**Let op:** HSTS staat op 2 jaar mét preload — dat is lastig terug te draaien. Deze routes worden óók door de Railway-supervisor gestart. Dat is bedoeld en kan geen kwaad; de bewaking merkt zo ook dat Railway stilstaat.
<sub>`vercel.json`</sub>

#### Productie-migraties toepassen 🟢 live

*ik wil een databasewijziging op productie zetten zonder per ongeluk de ontwikkelomgeving te migreren*

Een vast recept: eerst de productie-env ophalen, dan CONTROLEREN dat de databasehost 'ep-icy-scene' is (ontwikkel is 'ep-green-mouse'), dan pas migreren, en achteraf in information_schema verifiëren dat het object er echt is.

**Waar:** `npm run db:generate -- --name X` · `npm run db:migrate` · `npx vercel env pull /tmp/cs-prod.env --environment=production`
**Let op:** De voetangel: drizzle.config.ts laadt hard .env.local, en dotenv OVERSCHRIJFT geen shell-variabelen — alleen DATABASE_URL exporteren migreert stilletjes DEV. Bovendien kan drizzle-kit 'applied successfully' printen zonder de DDL echt aan te maken (zie memory-notitie); altijd via een rauwe verbinding verifiëren. drizzle/manual_*.sql zit NIET in het journaal en moet met de hand per branch worden toegepast.
<sub>`.claude/rules/db-and-migrations.md` · `drizzle/meta/_journal.json`</sub>

#### Verificatie vóór elke PR 🟠 half af

*ik wil niet dat er iets rood op productie belandt*

Bij elke PR en bij elke wijziging op main draaien type-check, lint, de tests, de build en de TypeScript-controle van workers/ vanzelf. De tests gebruiken een eigen Postgres in het testproces en hebben geen sleutels nodig. Bij AI-wijzigingen draai je zelf ook de drie AI-smokes; de eval start vanzelf bij een PR die AI-code raakt. Daarna pas branchen, met pathspec committen, PR, squash-merge, en verifiëren dat Vercel prod op Ready staat.

**Waar:** `GitHub Actions: checks.yml en ai-eval.yml` · `npm run type-check && npm run lint && npm test && npm run build` · `cd workers && npx tsc --noEmit`
**Let op:** Wat ontbreekt: de losse smoke-scripts zitten niet in de automatische controle. Aanvullend uit memory: de 'Vercel'-check op PR's faalt altijd (geen preview-env) — negeren; en een squash-merge kan leeg landen, dus na mergen grep je op origin/main naar een marker.
<sub>`.github/workflows/checks.yml` · `package.json` · `CLAUDE.md`</sub>

> **Gaten in dit gebied**
> - Een deel van de env-variabelen wordt rechtstreeks via process.env gelezen en staat niet in src/lib/env.ts, waaronder de schakelaars van de onboarding-herinnering, het groepsbericht en de bewaartermijnen. Een typefout in zo'n naam merk je pas als de taak niet draait.
> - Er is geen scherm dat laat zien welke vlaggen nu op productie aan staan, behalve voor de achtergrondtaken (`/admin/system/health`). De stand wordt met de hand bijgehouden in MEMORY.md.
> - De losse smoke-scripts draaien nergens automatisch.

### Hoe het systeem met mensen praat

#### Chef voorgesteld voor een dienst 🟢 live `DND_DURING_SHIFT_ENABLED (alleen het niet-storen tijdens een dienst); WhatsApp-deel apart gated`

*ik wil dat een chef een aanbod krijgt én dat de klant ziet wie we voorstellen*

Zodra je een chef voorstelt voor een dienst krijgt de chef een aanbiedingsmail met klant, rol, tijd, plaats, tarief en notitie, de uiterste reactietijd en een accepteer-knop, én een bel-melding op de telefoon. De klant krijgt tegelijk de 'voorgestelde chef'-mail met vakniveau en ervaring en kan reageren met een opmerking (geen vetorecht). Als de niet-storen-vlag aan staat en de chef op dat moment zelf midden in een dienst zit, wordt hij niet gebuzzd (alleen de bel, geen push/WhatsApp).

**Waar:** `sendProposalNotifications() — aangeroepen bij proposePlacement` · `/admin/business/shifts/[id] (chef voorstellen)`
**Let op:** De reactietijd staat in `OFFER_EXPIRY_HOURS` (standaard 24 uur). Is die voorbij, dan houdt het voorstel geen plek meer bezet en kun je het opnieuw sturen. Publiceer je een hele week vanaf het planbord, dan gaan deze losse mails niet uit; iedereen krijgt dan één weekmail zonder uiterste reactietijd (zie 'Weekplanning gepubliceerd'). Dit is het ENIGE punt in de hele codebase waar een WhatsApp-bericht wordt aangevraagd (template chef_nieuwe_dienst). De klant-mail gaat via recipientsForClient(..., 'chef_proposed') en kan door de klant uitgezet worden — dan gaat er geen mail, alleen de bel.
<sub>`src/lib/domain/matching.ts` · `src/emails/ShiftProposedEmail.tsx` · `src/emails/ChefProposedKlantEmail.tsx`</sub>

#### Dienst definitief bevestigd 🟢 live

*ik wil dat chef én klant zwart-op-wit hebben dat het rond is*

Bij het bevestigen van een plaatsing krijgt de chef een bevestigingsmail met locatie, contactpersoon en telefoonnummer plus de instructie wat te doen bij verhindering; de klant krijgt een bevestiging met de naam, het vakniveau en de ervaring van de chef. Bij het bevestigen wordt het tarief voor de klant bij de plaatsing vastgelegd. Met `CLIENT_TERMS_ENABLED` aan geldt dat ook voor de versie van de voorwaarden, en noemt de mail het tarief, de voorwaarden en de regel voor annuleren. Met `WAADI_NOTICE_ENABLED` aan staat er bij diensten vanaf 1 januari 2027 ook een tekst over uitlenen in, behalve bij een zzp'er.

**Waar:** `transitionPlacement() in placement-transition.ts` · `/admin/business/shifts/[id] — bevestig-actie`
**Let op:** Deze mails worden op één plek verstuurd: sendClientConfirmation() en sendChefConfirmation(). Ze staan los van elkaar, dus gaat de ene mis, dan gaat de andere gewoon door. Is de plaatsing intussen geannuleerd, dan krijgt niemand een bevestiging. Vanaf de dienstpagina stuur je de bevestiging opnieuw, tot de dienst begint.
<sub>`src/lib/domain/placement-transition.ts` · `src/lib/domain/placement-confirmation.ts` · `src/emails/ShiftConfirmedChefEmail.tsx` · `src/emails/ShiftConfirmedClientEmail.tsx`</sub>

#### Weekplanning gepubliceerd 🟢 live

*ik wil dat iedereen in één mail de hele week ziet, met agenda-bestand*

Als de planner een week publiceert krijgt elke chef één mail met al zijn diensten (adres, contactpersoon, telefoon, details) en de vraag om per dienst in het portaal te laten weten of het lukt. De klant krijgt één mail met de diensten en de voorgestelde chefs. Daarin staat dat het nog niet vast is en het telefoonnummer van kantoor, niet dat van de chef. Beide met een .ics-bijlage zodat het in de agenda kan.

**Waar:** `publishDraftsForPeriod() — planbord 'Publiceer week'`
**Let op:** De klantversie bevat bewust alleen klant-veilige velden (AVG) — geen interne notities. De klant-mail loopt via het 'chef_proposed'-kanaal, dus een klant die die categorie uitzet mist ook de weekplanning.
<sub>`src/lib/domain/roster-publish.ts` · `src/emails/ChefWeekPlanningEmail.tsx` · `src/emails/KlantWeekPlanningEmail.tsx`</sub>

#### Nieuws over een dienst: antwoord, wijziging, terugtrekken, annuleren 🟡 live achter vlag `SHIFT_NEWS_CHEF_ENABLED · SHIFT_NEWS_CLIENT_ENABLED · REPLACEMENT_HANDOVER_ENABLED (melding en push aan een chef die van een dienst af is)`

*ik wil dat iedereen die het aangaat hoort wat er met een dienst gebeurt*

Zegt een chef ja of nee op een aanbod, dan krijgt kantoor een melding, en een push als de dienst binnen 24 uur begint. Haalt kantoor een chef van een dienst of wijzigt het een dienst, dan krijgen de chef en de klant daar bericht van, elk achter hun eigen schakelaar. Een ingetrokken aanbod hoort alleen de chef, want de klant rekende nog niet op hem. Wordt een dienst geannuleerd, dan krijgen de chefs altijd een mail en een melding, en de klant achter zijn eigen schakelaar.

**Waar:** gaat vanzelf bij de knoppen op `/admin/business/shifts/[id]`, het planbord en het dashboard
**Let op:** Na een actie leest kantoor wie bericht kreeg en wie het nog niet weet. Is de dienst al voorbij, dan gaat er geen bericht meer uit over een wijziging of een chef die eraf is. Wie op kantoor de melding krijgt, hangt af van het recht shifts.write en van de eigen instellingen.
<sub>`src/lib/domain/shift-news.tsx` · `src/lib/domain/shift-cancel.ts` · `src/emails/ShiftNewsEmail.tsx`</sub>

#### Chef annuleert een bevestigde dienst 🟢 live

*ik wil dat de klant het meteen weet en dat kantoor in actie komt*

Zegt een chef een geaccepteerde of bevestigde dienst af, dan krijgt de klant direct een mail en een melding dat de chef verhinderd is. In de mail staat over hoeveel uur de dienst begint en wat we over vervanging zeggen; die tekst komt uit de vaste regels in `src/lib/company-rules.ts` en is altijd dezelfde. Kantoor krijgt een mail met de reden en of de klant al bericht heeft; binnen 24 uur voor de start begint het onderwerp met SPOED. De planners krijgen ook een bel-melding en een push.

**Waar:** `/chef/shifts/[placementId] — annuleer-actie`
**Let op:** De reden gaat alleen naar kantoor: hij staat niet in het bericht aan de klant en niet in de push. De klant-mail gaat via het 'generic'-kanaal en is dus NIET uit te zetten door de klant — bewust, want dit is operationeel kritiek.
<sub>`src/lib/domain/chef-response.ts` · `src/emails/ShiftCancelledByChefClientEmail.tsx` · `src/emails/ShiftCancelledByChefAdminEmail.tsx`</sub>

#### Uren ingediend — klant moet tekenen 🟢 live

*ik wil dat de klant weet dat er uren klaarstaan om af te tekenen*

Dient de chef zijn gewerkte uren in, dan krijgt de klant een melding en een mail met de geplande tijden naast de daadwerkelijk ingevulde tijden, pauze, totaal en het bedrag exclusief btw, plus een teken-knop.

**Waar:** `/chef/hours/[placementId] — uren indienen`
**Let op:** De mail gaat naar de contactpersoon voor uren, en anders naar het hoofdadres. De klant kan hem uitzetten; de melding in het portaal blijft. Het bedrag is de prijs voor de klant, nooit wat de chef verdient.
<sub>`src/lib/domain/hours.ts` · `src/emails/HoursSubmittedKlantEmail.tsx`</sub>

#### Klant tekent de uren 🟢 live

*ik wil dat de chef gerustgesteld is en dat ik weet dat ik moet keuren*

Tekent de klant, dan krijgt de chef een 'je uren zijn ondertekend, wij controleren ze nu'-mail (geen actie nodig) en krijgt kantoor een mail met chefkosten, klantomzet én tariefmarge plus een keur-knop.

**Waar:** `/client/shifts/[shiftId]/hours — teken-actie`
**Let op:** De interne mail bevat de tariefmarge — die ontvangerlijst loopt via recipientsFor('hours_signed'), instelbaar in /admin/system/notifications.
<sub>`src/app/(client)/client/shifts/[shiftId]/hours/page.tsx` · `src/emails/HoursSignedChefEmail.tsx` · `src/emails/HoursSignedAdminEmail.tsx`</sub>

#### Klant keurt de uren af 🟢 live

*ik wil dat de chef zijn uren corrigeert zonder dat ik ertussen hoef te zitten*

Keurt de klant de ingediende uren af, dan krijgt de chef een mail met de opmerking van de klant erbij en een knop om de uren aan te passen.

**Waar:** `/client/shifts/[shiftId]/hours — afkeur-actie`
<sub>`src/app/(client)/client/shifts/[shiftId]/hours/page.tsx` · `src/emails/HoursRejectedByKlantChefEmail.tsx`</sub>

#### Kantoor keurt de uren goed 🟢 live

*ik wil dat de chef weet hoe hij betaald wordt, de klant dat de uren rond zijn, en dat ik feedback krijg*

Bij de definitieve goedkeuring gaan er drie mails uit: chef (goedgekeurd, met hoe je betaald wordt: een zzp'er stuurt een factuur, een payroll-chef gaat mee met de loonrun), klant (de uren zijn afgerond, met het bedrag; in beide mails telt de toeslag mee; we factureren de goedgekeurde uren, zonder een termijn te noemen) en een uitnodiging aan de klant om feedback over de chef te geven.

**Waar:** `approveHoursRow() in hours.ts` · `/admin/business/hours/[id] — goedkeuren`
**Let op:** In de feedback-mail staat bewust altijd 'feedback', nooit 'review' of 'beoordeling'. Het feedbackverzoek is wél uitzetbaar door de klant ('rating_pending'), de goedkeuringsmail niet.
<sub>`src/lib/domain/hours.ts` · `src/emails/HoursApprovedChefEmail.tsx` · `src/emails/HoursApprovedKlantEmail.tsx`</sub>

#### Kantoor zet ondertekende uren terug 🟢 live

*ik wil een fout in al-getekende uren kunnen terugdraaien en beide partijen netjes informeren*

Eén template met twee ontvangers: de chef krijgt hem met een aanpas-knop, de klant ter informatie — de aanhef en de call-to-action schakelen op de rol van de ontvanger.

**Waar:** `/admin/business/hours/[id] — afkeuren`
<sub>`src/app/(admin)/admin/business/hours/[id]/page.tsx` · `src/emails/HoursRejectedByAdminEmail.tsx`</sub>

#### Uren-herinneringen en escalatie 🟡 live achter vlag `business_settings['hours_reminders'] (aan/uit op /admin/business/instellingen)`

*ik wil niet zelf achter uren aan hoeven bellen*

Een dagelijkse ladder in drie tredes: +24u en +72u een (steeds stelliger) herinnering aan de chef die zijn uren niet invulde; +5 dagen een herinnering aan de klant om te tekenen; +10 dagen een alarm naar kantoor dat er geforceerd goedgekeurd moet worden. Elke trede vuurt hooguit één keer per urenregel.

**Waar:** `workers/hours-reminders.ts (dagelijks 09:00)` · `AI-tool hours.send_reminder (handmatig via de assistent)`
**Let op:** De automatische worker stuurt platte tekstmail (sendPlainEmail uit workers/_lib), NIET de mooie HoursReminder-templates. Alleen als de assistent de herinnering stuurt krijg je de huisstijl-mail. Twee verschillende looks voor hetzelfde bericht.
<sub>`workers/hours-reminders.ts` · `src/lib/ai/actions/send-hours-reminder.ts` · `src/emails/HoursReminderChefEmail.tsx`</sub>

#### Herinnering vlak vóór de dienst 🟡 live achter vlag `SHIFT_REMINDERS_ENABLED (proef) + SHIFT_REMINDERS_SEND (versturen)`

*ik wil dat een chef niet vergeet dat hij vanavond moet werken*

Kijkt elk kwartier naar bevestigde diensten en stuurt de chef een melding op ~24 uur, ~2 uur en ~15 minuten voor aanvang. Altijd in de app; bij de 2-uur- en start-trede ook een push naar de telefoon. Alleen de meest urgente openstaande trede vuurt, dus een laat bevestigde dienst krijgt geen achterhaalde 24-uursmelding.

**Waar:** `GET /api/cron/shift-reminders (elk kwartier)`
**Let op:** Alleen in-app/push, géén e-mail. Alleen naar de chef, niet naar de klant.
<sub>`src/app/api/cron/shift-reminders/route.ts`</sub>

#### Beschikbaarheids-herinnering aan chefs 🟡 live achter vlag `business_settings['availability_reminders'].enabled (aan/uit op /admin/business/instellingen); AVAILABILITY_REMINDERS_ENABLED="false" is een harde noodstop`

*ik wil op tijd weten wie volgende week kan*

Donderdagochtend een mail plus bel-melding aan actieve chefs met portaaltoegang om hun beschikbaarheid voor volgende week in te vullen, zodat er in het weekend gepland kan worden. Slaat chefs over die de afgelopen 6 dagen al zo'n melding kregen.

**Waar:** `workers/availability-reminder.ts (donderdag 09:00)` · `AI-actie send-availability-reminder`
<sub>`workers/availability-reminder.ts` · `src/lib/ai/actions/send-availability-reminder.tsx`</sub>

#### Factuur naar de klant 🟢 live

*ik wil de factuur digitaal bij de juiste inbox krijgen*

Stuurt de factuurmail met factuurnummer, periode, factuur- en vervaldatum, alle regels, subtotaal, btw per tarief en totaal, met de pdf erbij en een link naar de factuur in het klantportaal. Het ordernummer van de klant staat in het onderwerp. Weigert te versturen als er iets op de factuur ontbreekt, als er geen ontvanger is, of als het totaal is veranderd sinds je de pagina opende.

**Waar:** `sendInvoice() in invoice-issue.ts — vanaf de factuurpagina /admin/business/invoices/[id]`
**Let op:** Gaat via recipientsForClient(..., 'invoice_sent') → dat kiest bij voorkeur het finance-contact, en anders het facturatie-adres van de klant in plaats van het algemene adres. Niet uitzetbaar door de klant.
<sub>`src/lib/domain/invoice-issue.ts` · `src/lib/domain/invoice-pdf.tsx` · `src/emails/InvoiceKlantEmail.tsx`</sub>

#### Wijzigings- of annuleringsverzoek van de klant 🟢 live

*ik wil dat een klant niet zomaar een bevestigde dienst kan omgooien, maar het wel kan aanvragen*

Vraagt een klant een wijziging of annulering aan, dan gaat er een interne mail naar kantoor (met reden en link naar het admin-scherm). Zodra Chef & Serve beslist krijgt de klant een uitkomst-mail: geannuleerd, gewijzigd met wat er is veranderd, of niet, met toelichting. Trekt de klant een personeelsaanvraag zelf in, dan gaat daar ook een interne mail over. Bij een goedgekeurde annulering is de dienst meteen geannuleerd en krijgt elke chef die was gevraagd, had geaccepteerd of was bevestigd een mail en een melding.

**Waar:** `/client/shifts/[shiftId] — wijziging/annulering aanvragen` · `createShiftChangeRequest() / decideShiftChangeRequest()`
**Let op:** Een wijziging keurt kantoor goed door de dienst te wijzigen. Heeft de klant bij het annuleren kosten te zien gekregen, dan staan die in de mail aan kantoor.
<sub>`src/lib/domain/shift-change-requests.tsx` · `src/emails/ClientChangeRequestAdminEmail.tsx` · `src/emails/ClientChangeRequestOutcomeKlantEmail.tsx`</sub>

#### Opmerking van de klant bij een voorgestelde chef 🟢 live

*ik wil weten wanneer een klant twijfelt over een voorgestelde chef, vóór ik bevestig*

Plaatst de klant op de shift-hub een opmerking bij de voorgestelde chef, dan krijgt kantoor daar een mail over. Zo hoor je bezwaren voordat de plaatsing definitief wordt.

**Waar:** `/client/shifts/[shiftId] — opmerking plaatsen`
**Let op:** Geen eigen template — de mail wordt inline opgebouwd, dus hij ziet er soberder uit dan de rest.
<sub>`src/app/(client)/client/shifts/[shiftId]/page.tsx`</sub>

#### Toegang tot het portaal — uitnodiging, inloglink, accountherstel 🟢 live

*ik wil dat mensen binnenkomen zonder wachtwoordgedoe*

Drie mails rond toegang: een welkomstmail met inloglink wanneer een chef, klant of medewerker portaaltoegang krijgt (de tekst schakelt op het type ontvanger); een magic-link inlogmail (15 minuten geldig, eenmalig); en een herstelmail voor interne medewerkers die hun wachtwoord of 2FA kwijt zijn.

**Waar:** `portal-invites.ts — gebruiker activeren/uitnodigen` · `Auth.js magic-link login` · `/login/forgot-password` en `/login/lost-2fa` (herstel aanvragen) · `/recover/password` en `/recover/2fa` (de link uit de mail)
**Let op:** Deze drie gaan bewust NOOIT via WhatsApp — inlog- en 2FA-links horen op e-mail te blijven.
<sub>`src/lib/domain/portal-invites.ts` · `src/lib/auth.ts` · `src/lib/domain/recovery.ts`</sub>

#### Ontbrekende profielgegevens opvragen bij een chef 🟢 live

*ik wil een chef laten aanvullen wat ik mis, zonder zelf te bellen*

Kantoor vinkt aan welke gegevens ontbreken; de chef krijgt een mail met precies die lijst (alleen de labels, niet de waarden) en een link naar een invulformulier.

**Waar:** `createProfileDataRequest() — vanuit de chef-detailpagina in admin`
<sub>`src/lib/domain/profile-data-requests.ts` · `src/emails/ProfileDataRequestEmail.tsx`</sub>

#### Signalen vanuit formulieren en portalen naar kantoor 🟢 live

*ik wil dat er niets binnenkomt zonder dat ik het merk*

Verzamelbak van interne meldingen: een nieuwe chef-aanmelding, een nieuwe klant-aanvraag, een bericht via het contactformulier op de site, een chef die een profielwijziging aanvraagt, een klant die een profiel- of shift-template-wijziging aanvraagt. Allemaal een mail naar kantoor met een link naar het admin-scherm; bij een aanvraag uit het klantportaal komt er altijd ook een melding in de app. Komt de mail over een aanmelding, aanvraag of contactbericht niet weg, dan krijgen de eigenaren een melding in het systeem en staat de fout op de foutenpagina.

**Waar:** `publiek aanmeld-/contactformulier` · `/chef/profile — wijziging aanvragen` · `/client/profile en /client/templates — wijziging aanvragen`
**Let op:** Geen van deze heeft een eigen React-template; de inhoud wordt inline opgebouwd. Ze staan dus ook niet in de copywriter-gids en zijn niet centraal te herschrijven.
<sub>`src/lib/domain/lead-mail.ts` · `src/lib/domain/applications.ts` · `src/lib/domain/client-requests.ts` · `src/lib/domain/contact-messages.ts`</sub>

#### Privacyverzoeken (AVG) 🟢 live

*ik wil een inzage- of verwijderverzoek netjes en binnen de wettelijke termijn afhandelen*

Drie mails: kantoor krijgt bericht dat er een verzoek binnenkwam (type, kanaal, wettelijke deadline); de aanvrager krijgt bericht als de behandeltermijn verlengd wordt; en de aanvrager krijgt een eindbericht met de uitkomst (afgehandeld / deels / afgewezen) plus uitleg over wat er bewaard blijft en waarom. Het eindbericht is in de u-vorm en noemt het soort verzoek in het Nederlands.

**Waar:** `/admin/system/privacy-requests (nieuw / afhandelen)` · `createPrivacyRequest / extendSla / decidePrivacyRequest`
**Let op:** De interne mail gaat standaard naar alle actieve eigenaren en super admins; op `/admin/system/notifications` kun je anderen kiezen. Na een correctie gaat hetzelfde eindbericht vanzelf uit ('Privacyverzoek (correctie) — uitkomst'). Na het wissen van iemands gegevens gaat er géén mail uit; dat laat je zelf weten.
<sub>`src/lib/domain/privacy.ts` · `src/emails/PrivacyRequestReceivedAdminEmail.tsx` · `src/emails/PrivacyRequestExtensionEmail.tsx`</sub>

#### Facturatie-e-mail gewijzigd (beveiligingsmelding) 🟢 live

*ik wil dat niemand ongemerkt het facturatie-adres van een klant kaapt*

Past een klant zijn facturatie-e-mailadres aan, dan gaat er een melding naar het OUDE adres — met het oude en het nieuwe adres erin. Bewust de enige mail die niet via de normale ontvangerroutering loopt.

**Waar:** `/client/profile — facturatie-e-mail opslaan`
**Let op:** Niet uitzetbaar door de klant, en nooit via WhatsApp — dit is een bewuste struikeldraad.
<sub>`src/app/(client)/client/profile/page.tsx` · `src/emails/BillingEmailChangedKlantEmail.tsx`</sub>

#### Dagelijkse briefing voor de eigenaar 🟡 live achter vlag `business_settings['daily_briefing'] (aan/uit op /admin/business/instellingen)`

*ik wil 's ochtends in één bericht weten wat er vandaag speelt*

Bouwt elke ochtend (standaard 07:00) een briefing en levert die af op de kanalen die in /admin/business/instellingen aangevinkt staan: in de app en/of per e-mail. WhatsApp kun je al aanvinken, maar via dat kanaal wordt nog niets verstuurd. Het uur en de kanalen zijn zonder deploy aan te passen.

**Waar:** `GET /api/cron/daily-briefing (elk uur aangeroepen, verstuurt vanaf het ingestelde uur)` · `/admin/business/instellingen — aan/uit, uur, kanalen`
**Let op:** Er gaat er één per dag uit. Komt er niets aan, dan volgt elk uur een nieuwe poging. Wordt alleen de mail geweigerd, dan staat de briefing onder de bel en gaat hij niet nog een keer uit.
<sub>`src/app/api/cron/daily-briefing/route.ts` · `src/lib/business-settings.ts` · `src/emails/OwnerMessageEmail.tsx`</sub>

#### Interne digests (week, fouten, clock-out) 🟢 live `clock-out-digest: CLOCKOUT_DIGEST_ENABLED`

*ik wil periodiek een overzicht zonder dat ik moet gaan zoeken*

Drie terugkerende samenvattingen: maandagochtend een weekdigest per mail (instroom, bezetting, geld en de komende week), elke ochtend een foutendigest per mail (alleen als er iets mis ging — schone dagen geven geen mail), en een dagelijkse clock-out-digest als melding in de app.

**Waar:** `workers/weekly-digest.ts (maandag 08:00)` · `workers/error-digest.ts (dagelijks 07:00)` · `GET /api/cron/clockout-digest (08:00)`
**Let op:** Wie ze krijgt, kies je per overzicht op `/admin/system/notifications`. Niemand gekozen: alle actieve eigenaren, en voor de foutendigest alle actieve super admins.
<sub>`workers/weekly-digest.ts` · `workers/error-digest.ts` · `src/app/api/cron/clockout-digest/route.ts`</sub>

#### Signalering rond chef-documenten, verjaardagen en inactiviteit 🟠 half af `regelmotor: REMINDERS_ENABLED · berichten aan de chef over documenten: DOCUMENT_CHEF_MESSAGES_ENABLED`

*ik wil niet ontdekken dat een ID verlopen is op de dag zelf, en zelf regels kunnen instellen die een seintje geven*

Twee dagelijkse rondes. (1) Documentcontrole: die kijkt naar goedgekeurde documenten met een einddatum, zet ze na de laatste dag op verlopen en laat het de chef weten. (2) Een regelmotor waarin je zelf regels instelt: trigger (verjaardag chef, ID verloopt, certificaat verloopt, chef lang inactief), hoeveel dagen van tevoren, welk kanaal en wie het krijgt — met een logboek zodat niemand dubbel bericht krijgt.

**Waar:** `workers/document-expiry.ts (dagelijks 06:00)` · `workers/reminders.ts (dagelijks 06:30) + reminder_rules-beheer in admin`
**Let op:** De regel 'certificaat verloopt' leest de einddatum bij het document, 'ID verloopt' de datum op het chefprofiel. De trigger 'custom_date' in de regelmotor is gereserveerd maar niet werkend, en regelmail gaat als platte tekst, niet in de huisstijl.
<sub>`workers/document-expiry.ts` · `workers/reminders.ts`</sub>

#### Onboarding-nudge 🟡 live achter vlag `ONBOARDING_NUDGE_ENABLED`

*ik wil dat chefs en klanten hun profiel afmaken zonder dat ik erachteraan zit*

Wekelijks (maandag) een veegronde langs onvolledige chef- én klant-onboarding: iedereen met ontbrekende gegevens krijgt een in-app duwtje om het af te maken, en kantoor krijgt een 'wie mist wat'-samenvatting. Per persoon hooguit eens per 6 dagen.

**Waar:** `GET /api/cron/onboarding-nudge (maandag 09:00)`
**Let op:** Bewust ALLEEN in-app, geen uitgaande e-mail. Het overzicht bevat alleen labels van ontbrekende velden, nooit de gegevens zelf (AVG).
<sub>`src/app/api/cron/onboarding-nudge/route.ts`</sub>

#### De assistent stuurt een mail namens de eigenaar 🟡 live achter vlag `AI_ENABLED`

*ik wil tegen de assistent kunnen zeggen 'mail die klant even' zonder adres op te zoeken*

Drie tools in de AI-assistent: mailen naar een los adres, naar een klant (op klant-id — de juiste ontvangers worden zelf bepaald) en naar een chef (op chef-id). Eerst komt er een kaart met de ontvangers, het onderwerp en de hele tekst. Onderwerp en tekst kun je daar nog aanpassen, en pas na je akkoord gaat de mail weg. Er gaat automatisch een kopie naar het oudste account van een eigenaar en antwoorden komen daar terecht, ook als een planner de mail verstuurt. De kaart noemt wie dat is.

**Waar:** `AI-tools: email.send · email.send_to_client · email.send_to_chef` · `chat met de assistent op kantoor`
**Let op:** De assistent mag NOOIT om een e-mailadres vragen — hij zoekt de klant/chef op en gebruikt het id. Een los adres gebruikt hij alleen als jij het noemt. Naar een klant met meerdere contacten gaan er meerdere losse mails; bij meer dan vijf ontvangers vraagt hij het twee keer.
<sub>`src/lib/ai/tools/comms.ts` · `src/lib/ai/actions/send-owner-email.ts` · `src/emails/OwnerMessageEmail.tsx`</sub>

#### Binnenkomende e-mail van chefs en klanten 🟡 live achter vlag `RESEND_INBOUND_SECRET`

*ik wil dat een antwoord van een chef of klant niet in een niemandsland verdwijnt*

E-mail die binnenkomt via de Resend-inbound-webhook wordt gekoppeld aan de chef of klant die hem stuurde, grofweg geclassificeerd (klacht / spoed / vraag / overig) en opgeslagen. Spoed is ook: ziek, niet kunnen komen, een ongeluk, te laat of niet verschenen, in het Nederlands en het Engels. Daarbij telt alleen wat de afzender nu schrijft, niet de oudere mail eronder. Kantoor krijgt een melding bij alles wat ertoe doet: elke bekende afzender, en klachten of spoed van wie dan ook. Die melding gaat naar de mensen die bij de inbox horen; heeft de inbox niemand, dan naar wie je op `/admin/system/notifications` kiest. Wie de mailbox niet mag zien, leest dan alleen dat er mail is, zonder afzender, onderwerp en link.

**Waar:** `POST /api/webhooks/resend-inbound (svix-geverifieerd)` · `processInboundEmail() → interne melding`
**Let op:** De inhoud van binnenkomende mail is onbetrouwbare tekst: hij wordt opgeslagen en getoond als DATA en de AI-leeslijst geeft alleen onderwerp + classificatie terug, nooit de ruwe body.
<sub>`src/lib/domain/inbound.ts` · `src/lib/domain/urgent-words.ts` · `src/app/api/webhooks/resend-inbound/route.ts`</sub>

#### Het meldingencentrum (de bel) en wat mensen kunnen uitzetten 🟢 live

*ik wil dat elke gebeurtenis ergens landt, ook als de mail mislukt*

Elke gebruiker (chef, klant, kantoor, ook een planner) heeft een bel met een ongelezen-teller en een lijst met recente meldingen die doorlinken naar de juiste pagina. Open je een melding, dan telt die als gelezen. Alles tegelijk als gelezen markeren kan ook. De klant kan in zijn portaal vijf mailcategorieën uitzetten (voorgestelde chef, chef bevestigd, uren te tekenen, wijzigingsverzoeken, feedback-herinnering); alles daarbuiten — facturen, facturatie-wijziging, operationele mail — gaat altijd door. Medewerkers zetten per soort bericht uit wat ze niet willen horen op `/admin/account/instellingen`.

**Waar:** `/admin/notifications` · `/chef/notifications` · `/client/notifications` · `de bel in elke portaal-layout`
**Let op:** De bel is de bodem: hij faalt nooit hard — als het aanmaken van een melding misgaat wordt dat alleen gelogd en gaat de zakelijke actie gewoon door. Voorkeuren werken 'alleen uit als expliciet uitgezet': geen rij = alles aan. Gaat een melding op kantoor over een pagina die iemand niet mag openen, dan staat er alleen tekst, zonder link.
<sub>`src/lib/integrations/notifications.ts` · `src/lib/integrations/prefs.ts` · `src/app/(client)/client/notifications/ClientNotificationPrefs.tsx`</sub>

#### Push-melding op de telefoon 🟡 live achter vlag `WEB_PUSH_ENABLED — er moeten ook VAPID-sleutels staan; zonder dat verbergt het portaal ook de aanmeld-knop`

*ik wil dat een chef een dringend bericht op zijn telefoon ziet, ook zonder de app open*

Meldingen die als urgent zijn gemarkeerd worden naast de bel ook als webpush naar de apparaten van de gebruiker gestuurd (elke 2 minuten een aflever-ronde). Lukt het niet, dan volgen er hooguit zes pogingen; na twee uur gaat een bericht niet meer uit, want dan klopt het vaak niet meer. Apparaten die niet meer bestaan worden automatisch opgeruimd. Een medewerker zet push per soort bericht uit met de eigen instellingen; voor chefs en klanten is daar nog geen scherm voor.

**Waar:** `GET /api/cron/deliver-push (elke 2 min)` · `aanmelden voor push op /chef/notifications en /client/notifications`
<sub>`src/app/api/cron/deliver-push/route.ts` · `src/lib/integrations/push.ts`</sub>

#### WhatsApp-kanaal 🟠 half af `CHEF_WHATSAPP_ENABLED — plus SENT_DM_API_KEY, plus per chef whatsappEnabled`

*ik wil chefs kunnen appen in plaats van mailen, want een appje wordt wél gelezen*

Een verzendlaag via sent.dm met een catalogus van vooraf goedgekeurde templates (voor chefs, voor klanten en intern). Voor elke template staat in code vast welke variabelen hij nodig heeft, zodat een ontbrekende variabele bij ons wordt gevangen en niet pas door Meta. De eigenaar bepaalt per chef of die WhatsApp krijgt; chefs kunnen dat zelf niet uitzetten.

**Waar:** `sendWhatsAppTemplate() · aflevering via /api/cron/deliver-push` · `per chef: schakelaar op de chef-detailpagina in admin`
**Let op:** Van alle templates is er in de code precies ÉÉN aangesloten op een gebeurtenis: chef_nieuwe_dienst bij een voorgestelde dienst. De aflever-route zoekt het telefoonnummer bovendien alleen op in de chefs-tabel — klant- en interne templates zouden dus nooit een nummer vinden, ook niet als de vlag aan gaat.
<sub>`src/lib/integrations/whatsapp.ts` · `src/lib/whatsapp-templates.ts` · `docs/whatsapp-templates.md`</sub>

#### Wie krijgt welke mail, en is hij aangekomen 🟢 live

*ik wil kunnen instellen wie wat krijgt, en achteraf zien of het is bezorgd*

Twee routeringslagen plus een logboek. Voor klanten: per gebeurtenis wordt een rol gekozen (planning, ter plaatse, uren-akkoord, finance, spoed) uit de contactpersonen van die klant, met terugval op het hoofd- of facturatie-adres. Voor kantoor: per gebeurtenis kies je in het admin-scherm wie het krijgt, zonder deploy. Leeg betekent alle actieve eigenaren (een storing: super admins, een privacyverzoek: allebei), uit betekent niemand. Van mail die de app verstuurt, staat per ontvanger vast of hij is verstuurd, geweigerd of tegengehouden (de uitzonderingen staan bij 'E-mail-aflevertracking'); de statuswebhook van Resend werkt 'verstuurd' bij naar bezorgd, gebounced of als spam gemeld, zodat bouncende adressen zichtbaar worden.

**Waar:** `/admin/system/notifications — ontvangers per gebeurtenis` · `/admin/business/integrations — bounces en bezorgstatus` · `POST Resend status-webhook`
**Let op:** De contactpersonen beheer je op de klantpagina en op `/admin/business/clients/contacten`; op de klantpagina staat ook wie welke mail krijgt en waarom. Een leeg adres wordt overgeslagen. Heeft een klant er geen, dan gaat alles naar het ene hoofdadres (finance-mail naar het facturatie-adres).
<sub>`src/lib/domain/client-recipients.ts` · `src/lib/notifications.ts` · `src/lib/integrations/email.ts`</sub>

> **Gaten in dit gebied**
> - In de sjabloon-galerij staat maar een klein deel van de mails. De mails over uren kun je daar bijvoorbeeld niet bekijken.
> - WhatsApp: de templates zijn in code vastgelegd en in docs beschreven, maar er is precies ÉÉN trigger aangesloten (chef_nieuwe_dienst). Alle klant-templates en alle interne templates (o.a. 'intern_uren_niet_gevuld' — juist de 'ik krijg er een appje van'-wens) zijn dode letters.
> - Twee verschillende looks voor dezelfde herinnering: de automatische workers (hours-reminders, availability-reminder, reminders) versturen platte tekst via `sendPlainEmail` uit workers/_lib, terwijl dezelfde boodschap vanuit de assistent wél de huisstijl-template (HoursReminderChefEmail/KlantEmail) gebruikt. Wie de tekst in de template aanpast verandert de workermail niet.
> - Zes communicatiemomenten hebben geen eigen template maar bouwen hun mail inline op: nieuwe chef-aanmelding, nieuwe klant-aanvraag, contactformulier, profielwijzigingsverzoek (chef en klant), template-wijzigingsverzoek en de klant-opmerking bij een voorgestelde chef. Ze staan niet in de copywriter-gids en zijn niet centraal te herschrijven.
> - Het grootste deel van de herinneringslaag zit achter een schakelaar: shift-reminders, beschikbaarheids-herinneringen, de uren-escalatieladder, de regelmotor, clock-out-digest, Web Push, WhatsApp en binnenkomende mail. Wat er nu aan staat, lees je in MEMORY.md.

---

## De machinekamer

Voor engineers: waar de regels wonen. Niet interessant als je alleen wilt weten wat het systeem kan.

### Business rules

#### Urenketen (uren goedkeuren, afkeuren, corrigeren) 🟢 live

*ik wil dat gewerkte uren kloppen voordat er geld uitgaat — en snel kunnen goedkeuren wat duidelijk klopt*

Bezit de urenstatemachine: goedkeuren, afkeuren, admin-correctie, storneren, en on-demand een bevestigde plaatsing afronden zodat de urenrij ontstaat. Elke overgang doet dezelfde vijf dingen (atomische UPDATE op de verwachte status, auditregel, outbox-event, melding, mail + recordEmailMessage). hoursRemark bepaalt of een door de klant getekende rij met één klik of in bulk mag: gewerkte tijd binnen ±30 min van gepland, geen chef- of klantnotitie, beide tarieven gezet — al het andere gaat naar de detailpagina. Een geldgarantie blokkeert goedkeuren als een tarief 0 of leeg is (anders boekt payroll €0). Finalize/override laat de admin uren goedkeuren die nooit door chef-indienen + klant-tekenen zijn gegaan, met identieke neveneffecten. Na de goedkeuring verandert de urenrij niet meer: een correctie is een eigen rij in shift_hour_corrections met de uren zoals ze nu zijn en het verschil in geld, gerekend met de toeslagregels van die dag.

**Waar:** `approveHoursRow()` · `approveHoursBulk()` · `rejectHoursRow()` · `hoursRemark()` · `correctApprovedHours()`
**Let op:** hours-admin.ts waarschuwt zelf: de draft-rijvorm van completePlacement moet handmatig in sync blijven met workers/complete-placements.ts (die worker draait standalone op Railway en kan deze module niet importeren).
<sub>`src/lib/domain/hours.ts` · `src/lib/domain/hours-admin.ts` · `src/lib/domain/hours-corrections.ts` · `src/lib/domain/surcharges.ts`</sub>

#### Wie krijgt welke klantmail (mailrouting + opt-outs) 🟢 live

*ik wil dat de juiste persoon bij het hotel de juiste mail krijgt — planning, uren-aftekenaar of finance*

Het enige pad dat bepaalt naar welk adres een klantmail gaat. Per gebeurtenis (chef voorgesteld, dienst bevestigd, uren te tekenen, uren goedgekeurd/afgekeurd, factuur, wijzigingsverzoek, feedback-herinnering, factuurmail-wijziging) ligt vast welke contactrollen die mail horen te krijgen. Een contactpersoon met die rol krijgt de mail; is die er niet, dan gaat hij naar het hoofdadres, of bij een factuur naar het factuuradres. resolveRecipients() geeft ook de reden, en de klantpagina laat die zien. Vijf categorieën kan de klant zelf uitzetten in /client/notifications; beveiligings- en factuurmail (billing_email_changed) is bewust altijd-aan.

**Waar:** `recipientsForClient(clientId, event)` · `CLIENT_NOTIFICATION_PREFS` · `/client/notifications`
**Let op:** Een leeg adres wordt overgeslagen. workers/hours-reminders.ts herhaalt de regel voor zijn ene mail, omdat een worker de app-code niet kan importeren. Uitzondering met opzet: mail over een gewijzigd factuuradres gaat naar het OUDE adres.
<sub>`src/lib/domain/client-recipients.ts` · `src/lib/domain/client-contacts.ts`</sub>

#### Feedback per dienst: notities en beoordelingen 🟢 live

*ik wil per dienst kunnen bijhouden wat er speelde en hoe de chef het deed — zonder dat de verkeerde partij dat leest*

Twee gescheiden rails. placement_comments: meerdere auteurs (klant/admin/chef/systeem) met een zichtbaarheidsniveau per regel (internal / client_visible / chef_visible); lezen gaat altijd via listVisibleComments, dat filtert op wat die kijker mag zien (admin alles, klant alleen client_visible, chef alleen chef_visible). Body is 1–1000 tekens platte tekst, nooit HTML. Beoordelingen: één per plaatsing (UNIQUE vangt dubbel indienen), 1–5 sterren plus tags uit een vaste taxonomie; het chefgemiddelde wordt direct herberekend uit alleen KLANT-beoordelingen. De zichtbaarheidsregel zit in code, niet alleen in docs: admin ziet alles inclusief Maartens eigen interne beoordeling, de chef ziet zijn gemiddelde pas vanaf 3 beoordelingen en nooit losse opmerkingen, de klant ziet in V1 helemaal geen beoordelingsdata.

**Waar:** `addPlacementComment()` · `listVisibleComments()` · `submitRating()`
**Let op:** placements.notes is expliciet verboden voor klant- of chef-feedback (oud privacylek). Interne owner-beoordelingen (source='internal') tellen bewust NIET mee in het gemiddelde dat chef- en klantzijde zien.
<sub>`src/lib/domain/comments.ts` · `src/lib/domain/ratings.ts`</sub>

#### Wijzigings- en annuleringsverzoek van de klant 🟢 live

*ik wil als hotel een dienst kunnen wijzigen of afzeggen zonder dat de chef ineens in de kou staat*

Tot de dienst begint kan de klant een wijziging of annulering AANVRAGEN — nooit een directe mutatie, omdat chefs al toegezegd hebben. Regels: eigenaarschap van de dienst wordt gecontroleerd, reden minimaal 5 tekens, en maximaal één open verzoek per dienst per soort (voorcontrole plus unieke index als achtervang). Chef & Serve beslist; de uitkomst gaat per mail naar de klant. Een goedgekeurde annulering annuleert meteen de dienst en alle plaatsingen (cancelShiftAndPlacements) en elke gevraagde, geaccepteerde of bevestigde chef krijgt bericht; dat kan niet meer als de dienst begonnen is of als er uren op staan. Een wijziging goedkeuren gaat samen met het wijzigen van de dienst (updateShift). Wat de klant aan kosten te zien kreeg, staat bij het verzoek. Een portalaanvraag die nog niet verwerkt is kan de klant zelf intrekken.

**Waar:** `createShiftChangeRequest()` · `decideShiftChangeRequest()` · `cancelClientSubmission()`
<sub>`src/lib/domain/shift-change-requests.tsx`</sub>

#### Slimme matching: welke chef past bij deze dienst 🟡 live achter vlag `MATCHING_TAGS_ENABLED · MATCHING_PREFS_ENABLED · MATCHING_FAVORITES_ENABLED · MATCHING_RELIABILITY_ENABLED`

*ik wil in seconden zien welke chefs bij deze dienst passen — en waarom*

Regelgebaseerde score (nog geen AI): vakniveau-match via twee ladders (keuken en bediening, met specialisten die alleen exact matchen) × segment-overlap × beschikbaarheid × ervaringsbonus, plus soft-signalen: reisafstand en marge, overlap van skill-tags tussen chef en klantvereisten, betrouwbaarheidssignalen, en de voorkeur van de chef voor die klant (favoriet / alleen bij spoed / alleen bij betere briefing / alleen bij hoger tarief / liever niet — altijd soft, nooit een harde uitsluiting). Elke kandidaat krijgt leesbare badges, eerlijke waarschuwingen en een uitleg in plaats van een kaal cijfer. Voorstellen (proposePlacement) en concepten (draftPlacement) lopen door dezelfde functie, inclusief de voorstelmails naar chef en klant.

**Waar:** `findMatchesForShift()` · `scoreChefForShift()` · `proposePlacement()`
**Let op:** Basisscoring is live; de extra signalen (tags, voorkeuren, favorieten, betrouwbaarheid) staan elk achter een eigen vlag. Reisafstand is hemelsbreed × wegfactor via gratis PDOK-geocoderen — bij een netwerkfout verdwijnt de afstand/marge-chip stilletjes.
<sub>`src/lib/domain/matching.ts` · `src/lib/domain/staffing-intelligence.ts` · `src/lib/domain/skill-tags.ts`</sub>

#### Plaatsing- en dienststatus (bevestigen, annuleren, vervanging) 🟡 live achter vlag `REPLACEMENT_HANDOVER_ENABLED · SHIFT_NEWS_CHEF_ENABLED · SHIFT_NEWS_CLIENT_ENABLED (alleen de berichten)`

*ik wil dat de status van een dienst altijd klopt met wie er daadwerkelijk staat*

transitionPlacement doet de atomische statusovergang (accepted/confirmed/rejected/cancelled) met terminale bescherming (nooit een afgeronde of geannuleerde plaatsing heropwekken), herberekent de dienststatus in dezelfde transactie en stuurt de bevestigingsmails. recomputeShiftStatus leidt de dienststatus af uit de levende plaatsingen: geannuleerd blijft geannuleerd, completed als de dienst voorbij is en elke chef die ja had gezegd ook is afgerond (een voorstel zonder antwoord houdt dat niet tegen), filled zodra bevestigde plaatsingen de gevraagde bezetting halen, anders open. Wordt een al geaccepteerde of bevestigde chef eraf gehaald, dan krijgt die bericht dat hij niet meer wordt verwacht en stopt zijn aankomstmonitoring. Wie wat hoort en langs welke weg, staat voor alle gebeurtenissen in één tabel in shift-news.tsx. Een dienst die is afgerond of waar uren op staan, kan niet worden geannuleerd. Na het annuleren leest kantoor wie bericht kreeg en wie het nog niet weet.

**Waar:** `transitionPlacement()` · `recomputeShiftStatus()` · `cancelShift()` · `tellShiftNews()`
**Let op:** Elk scherm van kantoor en de assistent gebruiken dezelfde functie. Bij bevestigen kijkt die opnieuw of er iets in de weg staat: zie de regels van checkPlacement() hieronder. Doorgaan met een reden kan alleen als de regel dat toelaat, en die reden wordt bewaard. De complete-placements-worker herhaalt de 'completed'-regel in ruwe SQL.
<sub>`src/lib/domain/placement-transition.ts` · `src/lib/domain/shift-status.ts` · `src/lib/domain/shift-news.tsx` · `src/lib/domain/shift-cancel.ts`</sub>

#### Eén controle op elke plaatsing (checkPlacement) 🟢 live

*ik wil dat elke weg naar een plaatsing op dezelfde regels stuit*

Voorstellen, een concept, publiceren, automatisch vullen, accepteren, claimen en bevestigen vragen allemaal aan checkPlacement() of deze chef deze dienst mag doen. Het antwoord is een lijst bevindingen met elk een gewicht: stop, reden of waarschuwing. Wat hoe zwaar weegt en welke schakelaar daarbij hoort, staat bij 'Kan deze chef?' in het kantoordeel. Ook een afspraak van kantoor telt mee. 'Niet meer bij deze klant': alleen een mens kan met een reden door, een programma of de assistent niet. 'Liever niet' is een waarschuwing en 20 punten minder, 'graag' 10 punten erbij. Kantoor leest wie het afsprak en wanneer, de chef leest dezelfde neutrale zin als bij een blokkade en de klant leest niets.

**Waar:** `checkPlacement()` · `lockForPlacement()` · `workingTimeFindings()`
**Let op:** Wie schrijft, neemt eerst het slot (lockForPlacement) binnen dezelfde transactie en controleert daarna, want twee mensen kunnen tegelijk drukken. De teksten van de bevindingen kunnen een andere klant noemen: laat ze nooit aan een chef of klant zien. De naam van de collega die iets afsprak staat alleen op het scherm (`named`), nooit in het logboek (`label`).
<sub>`src/lib/domain/placement-guard.ts` · `src/lib/domain/working-time.ts` · `src/lib/domain/chef-level.ts`</sub>

#### Inzetbaarheidsverdict + compliance-hardgate 🟡 live achter vlag `COMPLIANCE_HARDGATE_ENABLED`

*ik wil weten of ik deze chef de vloer op mag sturen — en zo niet, precies waarom niet*

Eén oordeel per chef in één oogopslag: blocked (mag of kan niet ingezet worden: ontbrekende BSN/IBAN/ID, verlopen ID, inactief of gearchiveerd), almost (kan wel, maar iets vraagt aandacht: nog in onboarding, ID verloopt bijna, dun profiel, betrouwbaarheidsvlag) of ready. Puur en deterministisch, hergebruikt exact dezelfde onboarding-readiness- en profielvolledigheidssignalen als de chefkaart, zodat kaart en poort elkaar nooit tegenspreken. De harde poort zit in checkPlacement(): kantoor kan een 'blocked' chef niet voorstellen of bevestigen, tenzij een mens dat met een reden van minstens 10 tekens overruled (geaudit). Publiceren en automatisch invullen slaan hem over. Fail-closed: onbekende chef = niet inzetbaar. Blokkades zijn labels ('Ontbreekt: BSN'), nooit de onderliggende PII.

**Waar:** `computeChefInzetbaarheid()` · `evaluateChefBlockers()` · `assertChefDeployable()`
<sub>`src/lib/domain/chef-inzetbaarheid.ts` · `src/lib/domain/chef-deployability-gate.ts` · `src/lib/domain/profile-completeness.ts`</sub>

#### Planbord: week publiceren en automatisch vullen 🟢 live

*ik wil een week in concept plannen, laten vullen door het systeem, en pas publiceren als ik hem goedkeur*

Concepten (drafts) zijn onzichtbaar voor chef en klant. 'Vul de week' loopt de diensten van vroeg naar laat en kiest per open plek de beste beschikbare chef via hetzelfde matchingbrein, met een eerlijkheidstiebreak (binnen 12 punten van de beste wint wie deze ronde het minst is ingedeeld) en herbevraging per plek, zodat een net ingedeelde chef niet dubbel of overlappend belandt. 'Publiceer' HER-VALIDEERT op het moment van committen met checkPlacement() (een concept van dagen geleden kan verlopen zijn), dan atomisch draft → proposed en een statusherberekening. Daarna gaat er één weekmail per chef en per klant uit, met een agendabestand. Concepten waar een reden voor nodig is blijven staan en worden teruggemeld, met naam en waarom. Een chef met de afspraak 'niet meer bij deze klant' wordt overgeslagen en met die reden gemeld. Blijft een plek leeg, dan lees je welke, wie er het dichtst bij kwam en wat er in de weg staat. Haal je een concept weg van een chef die de dienst eerder weigerde, dan staat zijn weigering er weer.

**Waar:** `autofillWeek()` · `copyLastWeek()` · `publishDraftsForPeriod()`
**Let op:** roster-intel.ts bevat de vergrendelde 'active-fill'-regel: voor toekomstige bezetting tellen alleen levende plaatsingen, zodat 'completed' een toekomstige dienst nooit kunstmatig vol laat lijken.
<sub>`src/lib/domain/roster-autofill.ts` · `src/lib/domain/roster-publish.ts` · `src/lib/domain/roster-intel.ts`</sub>

#### Open diensten, interesse en spoedclaim voor chefs 🟡 live achter vlag `CHEF_OPEN_SHIFTS_ENABLED · EMERGENCY_CLAIM_ENABLED`

*ik wil als chef zelf diensten kunnen zien en mijn hand opsteken — en bij spoed direct kunnen pakken*

De chef bladert door OPEN diensten (met open bezetting, afstand/reistijd en een matchscore; diensten die overlappen, vol zijn of op een dag vallen waarop hij niet kan, vallen weg) en meldt interesse — nadrukkelijk géén zelf-inplannen: de planner blijft plaatsen. Interesse kan weer ingetrokken worden en de chef kan een vraag stellen over een open dienst. Voor spoeddiensten bestaat wel een directe claimroute: de eerste chef die mag, staat meteen bevestigd. Daarvoor moet de chef oproepbaar zijn voor spoed, moet het niveau passen, moeten de papieren op orde zijn en moet er plek zijn. Een dag waarop hij niet kan, een andere dienst op dat tijdstip, een grens van de werktijd of een blokkade bij de klant houdt het tegen; een uitzondering bestaat hier niet. De planner ziet de lijst geïnteresseerde chefs bij de dienst.

**Waar:** `listOpenShiftsForChef()` · `expressInterest()` · `withdrawInterest()`
<sub>`src/lib/domain/shift-interests.ts`</sub>

#### Spoed, escalaties en veiligheid tijdens de dienst 🟡 live achter vlag `EMERGENCY_MODE_ENABLED · SHIFT_SIGNALS_ENABLED · ARRIVAL_TRUST_ENABLED · DND_DURING_SHIFT_ENABLED`

*ik wil het meteen weten als een dienst dreigt te ontsporen, en de chef moet met één tik iets kunnen melden*

Automatische detectie over bestaande data opent escalatierijen: laat geannuleerd, te lang onbezet vlak voor de start, niet bevestigd vlak voor de start, of een urgent signaal van een chef. De classificatielogica (tijdvensters en drempels) is puur en apart getest. Een gesloten escalatie blijft gesloten: gebeurtenisgebonden soorten heropenen alleen bij een NIEUWE trigger, toestandsgebonden soorten hebben een afkoelperiode per soort. Chefs sturen met één tik een status: onderweg, vertraagd, hulp nodig, 'ik voel me niet veilig' (altijd urgent, nooit afgeknepen) of kan niet starten. Aankomstzekerheid is privacy-first: de telefoon van de chef rekent de 1 km-straal zelf uit en stuurt alleen het RESULTAAT — geen coördinaten, geen route. Na afloop beantwoordt de chef zes korte clock-out-vragen (juiste rol, extra uren, pauze gehad, zoals beschreven, opmerking, zou terugkomen) die naar de gepland-vs-werkelijk-rapporten gaan; bij een klantprobleem krijgt kantoor een melding. Daarnaast: waarom een dienst nog niet gevuld raakt (compliance, marge, buiten straal, geblokkeerd door de klant) en hoe lang uitstaande voorstellen al wachten.

**Waar:** `detectEmergencies()` · `syncEmergencies()` · `openEscalation()`
**Let op:** De vrije tekst van de chef bij een signaal wordt NOOIT in de escalatiereden gekopieerd (AVG); die reden is een machinaal gebouwde Nederlandse regel. De klant hoort bij aankomst alleen nabij/vertraagd/vervangen — nooit 'geen signaal' of 'toestemming ontbreekt'.
<sub>`src/lib/domain/emergencies.ts` · `src/lib/domain/shift-signals.ts` · `src/lib/domain/arrival.ts`</sub>

#### Facturatie naar de klant 🟢 live

*ik wil goedgekeurde uren omzetten in een factuur die klopt en niet dubbel telt*

Zet dezelfde goedgekeurde uren die payroll naar een chefuitbetaling brengt om in een klantfactuur, gefactureerd op de startdatum van de dienst zodat kosten en omzet in dezelfde periode vallen. Toeslagen, doorbelaste kosten en correcties krijgen een eigen regel. Per klant en periode is er hooguit één open concept; wat nieuw is komt daarbij, en wat al op een factuur staat nooit opnieuw. Bij het versturen worden onze gegevens, die van de klant, de datums en het nummer vastgelegd ('2026-0001', per kalenderjaar oplopend, ook voor creditfacturen); daarna verandert er niets meer. Wat er openstaat is het totaal min betalingen en creditfacturen, en wordt altijd uitgerekend, nooit opgeslagen.

**Waar:** `generateInvoiceForPeriod()` · `getUnbilledByClient()` · `sendInvoice()` · `registerPayment()`
<sub>`src/lib/domain/invoicing.ts` · `src/lib/domain/invoice-issue.ts` · `src/lib/domain/invoice-balance.ts` · `src/lib/domain/invoice-credit.ts` · `src/lib/company-details.ts`</sub>

#### Chefgeld: ZZP-facturen, uitbetaling, vakantiegeld, verzoeken 🟢 live

*ik wil als chef weten wanneer ik betaald word, wat ik heb opgebouwd, en mijn factuur of onkosten kunnen indienen*

Vier vragen aan de chefkant. (1) ZZP-zelffacturatie: ingediend → goedgekeurd → betaald (of afgewezen), met bewaakte atomische overgangen; kantoor krijgt een melding bij indienen, de chef bij elke beslissing. Goedkeuren legt vast welk werk de factuur betaalt (chef_invoice_items), zodat dat werk nergens nog een keer wordt betaald. (2) Betaalstatus: dezelfde urenstatemachine samengevat als uitbetaalpijplijn, met bedragen uit het eigen vastgelegde tarief × gewerkte minuten plus de toeslag — nadrukkelijk een INDICATIE, geen loonstrook. (3) Vakantiegeld: opbouw over het bruto van definitieve uren, zonder toeslagen, tegen het ingestelde percentage, gelabeld als schatting tot payroll bevestigt. (4) Verwachte verdiensten: alleen BEVESTIGDE komende diensten (niet 'geaccepteerd', dat zou overbeloven), per ISO-week. Plus vakantie- en onkostenverzoeken die de chef indient en waarover kantoor beslist: goedgekeurde vrije dagen gaan de beschikbaarheid in, goedgekeurde onkosten gaan mee in een payroll-batch of op de eigen factuur.

**Waar:** `createChefInvoice()` · `decideChefInvoice()`
**Let op:** chef-payments en chef-forecast zijn puur lezend — geen nieuwe tabel, alles afgeleid uit de urenketen. Vakantiegeld-UITBETALINGEN worden nog niet bijgehouden, dus het saldo is 'opgebouwd', niet 'nog te ontvangen'.
<sub>`src/lib/domain/chef-invoices.ts` · `src/lib/domain/chef-payments.ts` · `src/lib/domain/chef-forecast.ts`</sub>

#### Binnenkomende aanmeldingen, aanvragen en formulierbouwer 🟢 live

*ik wil dat elke sollicitatie, personeelsaanvraag en contactbericht in mijn eigen systeem landt en te triëren is*

Drie eigen formulieren vervangen de oude Jotform- en mailto-route: chef-sollicitatie, klant-personeelsaanvraag en contactbericht. Ze landen als submission-rij (nooit direct als chef of klant), de bekende veldsleutels gaan naar gestructureerde kolommen en ALLES blijft ook in raw_payload staan zodat door de admin toegevoegde vragen niet verloren gaan. De formulieren zijn zelf beheerbaar (secties en velden) via de formulierbouwer. Vanuit de inbox converteert de office een submission eenmalig naar een echte chef of klant, of koppelt hem aan een die er al is, met terugkoppeling naar de bron; nog eens klikken is een no-op.

**Waar:** `submitApplication()` · `submitClientRequest()` · `submitContactMessage()`
**Let op:** Een aanmelding van iemand die eerder gewist is (AVG) wordt via de tombstone-check gemarkeerd, niet stilzwijgend geaccepteerd.
<sub>`src/lib/domain/applications.ts` · `src/lib/domain/client-requests.ts` · `src/lib/domain/contact-messages.ts`</sub>

#### Onboarding van chef en klant + documenten 🟢 live

*ik wil dat een nieuwe chef of hotel zelf de juiste gegevens en documenten aanlevert*

Chefzijde: systeemvelden gaan naar getypeerde kolommen (BSN, IBAN en ID-nummer versleuteld), maatwerkvelden naar een EAV-tabel, bestandsvelden bestonden al als document; toestemming wordt vastgelegd. Klantzijde (bedrijfsgegevens): systeemvelden naar klantkolommen zonder versleuteling, contactvelden waaieren uit naar één client_contacts-rij per rol, het RI&E-bestand wordt alleen op aanwezigheid gecontroleerd. Niet-destructief: leeg overschrijft nooit een bestaande waarde, en na indienen is het formulier voor de klant read-only (latere wijzigingen lopen via goedgekeurde wijzigingsverzoeken). De audit noteert alleen VELDNAMEN, nooit ruwe waarden. Met één klik kan een chef het formulier gestuurd krijgen voor precies de ontbrekende velden, met registratie van wie welk formulier kreeg en of het is ingevuld. Documenten uploaden gaat rechtstreeks vanuit de browser naar de private opslag met een kortlevende presigned link; downloaden idem — nooit een publieke URL. Chefs verwijderen hun eigen document zolang het niet is goedgekeurd, de admin doet een soft-delete; RI&E-bestanden worden als bedrijfsgevoelig behandeld.

**Waar:** `submitOnboarding() (chef + klant)` · `saveOnboardingDraft()` · `hydrateFormState()`
**Let op:** onboarding.ts en client-onboarding.ts exporteren identieke functienamen. client-documents.ts noteert dat opruimen van verweesde rijen (rij aangemaakt, upload nooit voltooid) nog een openstaande worker-TODO is.
<sub>`src/lib/domain/onboarding.ts` · `src/lib/domain/client-onboarding.ts` · `src/lib/domain/profile-data-requests.ts`</sub>

#### Toegang: portaal-uitnodiging, 2FA-reset, accountherstel, meekijken 🟢 live

*ik wil mensen toegang geven of juist intrekken, en kunnen zien wat zij zien als er iets misgaat*

Uitnodigen is bewust twee stappen: eerst wordt het account aangemaakt en gekoppeld (status 'invited', kan nog niet inloggen, geen mail), pas bij activeren gaat de uitnodigingsmail eruit — zo vangt Maarten typefouten en kan hij het persoonlijk aankondigen. Ook interne collega's worden zo uitgenodigd, en accounts kunnen weer uitgezet worden. 2FA-reset door een super_admin wist het TOTP-geheim en de herstelcodes en laat het bestaande token direct vervallen. Accountherstel per e-mail lekt nooit of een adres bestaat (altijd hetzelfde antwoord). Meekijken ('bekijk als') wisselt de sessie per request via cookies, logt elke actie met de echte persoon erachter, en blokkeert gevoelige paden en onomkeerbare acties (wissen, payroll, gebruiker uitzetten) op twee niveaus.

**Waar:** `inviteChefToPortal()` · `inviteClientToPortal()` · `activatePortalUser()`
<sub>`src/lib/domain/portal-invites.ts` · `src/lib/domain/auth-admin.ts` · `src/lib/domain/recovery.ts`</sub>

#### AVG: privacyverzoeken, dataexport en wissen 🟢 live

*ik wil een AVG-verzoek netjes en aantoonbaar afhandelen binnen de termijn*

Volledige AVG-werkstroom: iemand (chef, klantcontact of iemand zonder account) dient een verzoek in; een super_admin pakt het op, verifieert de identiteit, correspondeert, verlengt zo nodig de termijn en beslist — alles binnen de 30-dagen-SLA. De persoon wordt opgezocht via ZOWEL het account als het e-mailadres, zodat niets gemist wordt. Export (inzage en overdraagbaarheid) werkt met een ALLOW-LIST: elke geëxporteerde kolom is met naam genoemd, dus een nieuwe PII-kolom kan niet per ongeluk lekken; ruwe payloads, interne notities, beveiligingsvelden, auditlog en derden blijven eruit, beoordelingen alleen geaggregeerd. Wissen is soft-first, legal-hold-bewust en getombstoned: rijen onder de fiscale bewaarplicht blijven staan en het verzoek sluit als 'gedeeltelijk uitgevoerd' met uitleg. De volledige naam, het mailadres en het telefoonnummer worden ook uit notities en berichten van anderen gehaald. Een losse voornaam niet, en een naam die nog iemand heeft ook niet: het scherm zegt dat erbij. Aparte scanner voor historische Jotform-payloads waarin onversleutelde BSN/IBAN/ID kan staan — die geeft alleen het JSON-pad terug, nooit de gevonden waarde.

**Waar:** `createPrivacyRequest()` · `setIdentityVerification()` · `extendSla()`
**Let op:** Eerst gaan de bestanden weg, daarna alles in de database in één keer: alles of niets. Lukt een bestand niet, dan blijft het verzoek open en staat er een knop Opnieuw proberen. Wat per tabel wordt gewist, bewaard en getoond staat in het register; een test faalt als er een tabel ontbreekt.
<sub>`src/lib/domain/privacy-register.ts` · `src/lib/domain/privacy-erasure.ts` · `src/lib/domain/privacy.ts` · `src/lib/domain/privacy-subject.ts` · `src/lib/domain/privacy-export.ts`</sub>

#### Chef 360 en Klant 360: track record, patronen, gezondheid 🟢 live

*ik wil deze chef of dit hotel echt kennen voordat ik iemand koppel of een gesprek voer*

Chefzijde: gewerkte uren (alleen definitieve statussen), betrouwbaarheid als ruwe tellingen in plaats van een verzonnen score, echte beoordelingen, recente diensten en met welke klanten. Klantzijde: omzet en marge uit definitieve uren, vulgraad gemeten over REEDS BEGONNEN diensten (een toekomstige open dienst telt dus niet als gemiste vulling), rotatie en retentie, gegeven beoordelingen en hoe snel de klant uren aftekent. Bovenop beide een verdict: chef ready/almost/blocked, klant sterk/goed/aandacht (nooit een blokkade — je weigert geen betalende klant). Daarnaast de patroonlaag: wanneer werkt iemand meestal, wat doet hij, met wie, wat verdient hij hier, welke chefs zijn te heractiveren, welke klanten zijn stil geworden, en welke bewezen matches liggen er nog. Elke entiteit heeft een leesbare audittrail (wie deed wat wanneer, zonder de before/after-payloads) en een dienst heeft een tijdlijn.

**Waar:** `getChefWorkSummary()` · `getChefClientHistory()` · `getClientSummary()`
**Let op:** Geld telt ALLEEN uit definitieve uren (admin_approved/exported) — nooit concept, ingediend, afgekeurd of toekomstig. Daarom kunnen cijfers hier lager lijken dan in het rooster.
<sub>`src/lib/domain/chef-history.ts` · `src/lib/domain/client-history.ts` · `src/lib/domain/client-health.ts`</sub>

#### KPI's, ranglijsten, rollups en rapportage 🟡 live achter vlag `KPI_FORECAST_ENABLED (alleen de vooruitblik)`

*ik wil zien hoe het bedrijf beweegt: omzet, marge, vulgraad, wie het beste presteert*

Alles leunt op de nachtelijke snapshottabellen, zodat een trend één datumscan is in plaats van een herberekening. De pure herschikkers (weekbuckets, vensteroptellingen, gewogen gemiddelden, periodeverschil) draaien zonder database en gaan altijd door dezelfde ruisbescherming: 1→2 toont nooit een zelfverzekerde ▲100%. Ranglijsten zijn eerlijk begrensd — 'hoogst beoordeeld' vraagt minstens 5 beoordelingen, 'zegt het vaakst ja op een voorstel' minstens 5 voorstellen, en gewiste of gearchiveerde partijen vallen eruit. De platformrollups tonen omzet en marge uit definitieve uren en vulgraad per rol en segment over reeds begonnen diensten; capaciteitsbenutting is expliciet een SCHATTING op basis van een zichtbaar gemaakte aanname (er is geen positieve beschikbaarheidsdata). Rapportage voegt de tijdas toe: ~13 weken of 12 maanden omzet, marge en vulgraad met opgevulde lege buckets, plus een melding bij een grote verandering tussen de laatste twee hele weken of maanden.

**Waar:** `getPlatformRollups()` · `getLeaderboards()` · `getPlatformTimeSeries()`
**Let op:** forecast.ts is nadrukkelijk GÉÉN statistisch model maar een deterministische projectie uit het huidige rooster (open plekken komende 48u, chefs >30 dagen stil) en moet als projectie gelabeld worden.
<sub>`src/lib/domain/metrics-history.ts` · `src/lib/domain/leaderboards.ts` · `src/lib/domain/platform-rollups.ts`</sub>

#### Dashboard-aandachtswachtrij en cockpits 🟢 live

*ik wil bij het openen van het scherm direct zien wat vandaag mijn aandacht nodig heeft*

Elk dashboardsignaal wordt een kaart die vier vragen beantwoordt: signaal → context → actie → bevestiging; de mapping is puur zodat 'geen dode kaarten' afdwingbaar is. De rangschikking ligt expliciet vast zodat een urgent bezettingsprobleem nooit onder een laagwaardige melding verdwijnt: open escalatie eerst, dan onderbezette dienst binnen 24u, open dienst binnen 48u, deels gevuld deze week, geaccepteerd-maar-niet-bevestigd, voorgesteld-zonder-reactie. Signalen kun je snoozen (komen vanzelf terug) of wegklikken met reden — en dat wegklikken vervalt automatisch zodra de onderliggende toestand verandert (vingerafdrukvergelijking), dus een probleem kan niet stil blijven liggen. De planner heeft een eigen cockpit met dagelijkse wachtrijen (intake, geaccepteerd-niet-bevestigd, open plekken 48u en 7d) plus de matches voor de meest urgente open dienst; super_admin heeft een systeemgezondheidsvariant. Herhaalde zoekfilters kan Maarten als knop vastzetten.

**Waar:** `toCard()` · `rankAttentionItems()` · `noiseGuardedDelta()`
**Let op:** AI-gebruik verschijnt bewust als dashboardkaart, nooit als urgent item in de systeemwachtrij.
<sub>`src/lib/domain/dashboard-cards.ts` · `src/lib/domain/dashboard-intel.ts` · `src/lib/domain/dashboard-signal-state.ts`</sub>

#### Agenda: diensten, verzoeken en eigen afspraken in één stroom 🟢 live

*ik wil mijn dag, week of maand zien met diensten én mijn eigen intakegesprekken en taken erin*

Projecteert alles in één geordende gebeurtenissenstroom voor het dag-, week- en maandraster: elke dienst als 'bemand' of 'open', elk openstaand wijzigings- of annuleringsverzoek als opvolging op de datum van zijn dienst, en elke handmatige agenda-afspraak (intakegesprek, follow-up, onboardingtaak, contractstart, interne herinnering). Optioneel te filteren door de bril van één klant of één chef. De handmatige kant heeft een eigen schrijfzijde met statusovergangen, doorschuiven naar een andere collega en afvinkbare checklists (met optimistische concurrency zodat twee mensen elkaar niet overschrijven).

**Waar:** `getAgendaEvents()` · `createAgendaEvent()` · `setAgendaEventStatus()`
<sub>`src/lib/domain/agenda.ts` · `src/lib/domain/agenda-events.ts`</sub>

#### Berichten: inkomende e-mail en inboxtoegang 🟡 live achter vlag `RESEND_INBOUND_SECRET`

*ik wil dat mail van chefs en hotels binnen het systeem landt, gerubriceerd en bij de juiste collega*

Inkomende mail wordt herleid naar een chef of klant, heuristisch geclassificeerd (klacht, spoed, vraag, overig), opgeslagen met ontdubbeling op het bericht-id, en gemeld aan de office wanneer het ertoe doet (bekende afzender, of urgent of klacht van wie dan ook). Toegang is losgekoppeld van rollen: super_admin koppelt gebruikers aan postbussen (planning@, eigen bussen) en Berichten filtert daarop, op het hele adres; is er niets ingesteld, dan ziet iedereen met paginatoegang alles (gedrag van vóór de configuratie). Eigenaren zien daarbovenop mail die bij GÉÉN enkele geconfigureerde postbus hoort — het vangnet voor verdwaalde post.

**Waar:** `processInboundEmail()` · `listInboundAdmin()` · `setInboundHandled()`
**Let op:** De body van een binnengekomen mail is ONVERTROUWDE tekst: hij wordt opgeslagen en getoond als data, en de AI-leesfunctie geeft bewust alleen onderwerp en classificatie terug zodat vreemde tekst nooit ongevraagd in het model belandt.
<sub>`src/lib/domain/inbound.ts` · `src/lib/domain/inboxes.ts`</sub>

#### Prikbord, meldingen en AI-voorstellen die een mens goedkeurt 🟡 live achter vlag `BOARD_ENABLED · AI_MEMORY_MINING_ENABLED (geheugenvoorstellen)`

*ik wil mijn team iets kunnen laten weten, en AI-suggesties over profielen of feiten met één klik accepteren*

Prikbord: owner en team plaatsen berichten (met afbeelding en een vaste emoji-reactieset), chefs lezen en reageren; publiceren kan achter een vlag voorbereid worden en pinnen of soft-deleten kan. Webpush-abonnementen zijn per browser uniek en herstellen zichzelf bij opnieuw aanmelden. AI-voorstellen zijn altijd MENS-BEVESTIGD: uit een CV geëxtraheerde profielverrijking komt als 'pending' binnen en de CODE — niet het model — bepaalt of een veld veilig is (segmenten, specialisaties, talen, jaren ervaring gaan direct door) of gevoelig (vakniveau: de owner past het direct toe, een chef moet er een profielwijzigingsverzoek voor indienen, zodat goedkeuring de enige rail blijft). Gemijnde 'zal ik dit onthouden?'-feiten worden pas geheugen na één klik van de owner. Profielwijzigingsverzoeken van chefs (naam, e-mail, vakniveau, uurtarief) worden door dezelfde functie beslist voor zowel de admin-UI als de AI-tool. Owner-correcties op contactgegevens zijn bewust beperkt tot veilige basisvelden (telefoon, naam, stad) — nooit BSN, IBAN, ID of tarief.

**Waar:** `createBoardPost()` · `listBoardFeed()` · `toggleReaction()`
**Let op:** De vrije tekst van een prikbordbericht wordt altijd geëscaped en nooit aan de AI gevoerd.
<sub>`src/lib/domain/board.ts` · `src/lib/domain/push-subscriptions.ts` · `src/lib/domain/profile-suggestions.ts`</sub>

> **Gaten in dit gebied**
> - Dezelfde regel op twee plekken: workers/complete-placements.ts herhaalt de completed-afleiding uit shift-status.ts en de draft-urenrij uit hours-admin.ts in ruwe SQL, omdat een worker de app-code niet kan importeren. Pas je de een aan, dan ook de ander.
> - Twee eigenaren van 'klantgezondheid': client-health.ts exporteert computeClientHealth (puur verdict sterk/goed/aandacht) terwijl client-history.ts óók getClientHealth en getClientHealthVerdicts exporteert. Naam-overlap zonder duidelijke scheiding.
> - Twee modules heten 'forecast' maar beantwoorden totaal verschillende vragen: forecast.ts = platformprojectie (onderbezetting 48u + churn, achter KPI_FORECAST_ENABLED) en chef-forecast.ts = verwachte verdiensten van één chef. Makkelijk te verwisselen in documentatie en imports.
> - onboarding.ts (chef) en client-onboarding.ts (klant) exporteren identieke functienamen (hydrateFormState, saveOnboardingDraft, submitOnboarding, get*ByUserId). Functioneel gescheiden, maar bij lezen of importeren zonder pad-context niet uit elkaar te houden.

### De event-ruggengraat

#### Integratie-outbox (gegarandeerde aflevering van externe events) 🟠 half af

*ik wil dat een goedgekeurd uur of een bevestigde shift altijd doorkomt bij het externe systeem, ook als dat systeem er net even uit ligt — zonder dat mijn klik in het portaal daarop vastloopt*

Elke business-actie die iets buiten het systeem moet triggeren schrijft NA de database-mutatie één rij in `integration_outbox` via `enqueueIntegrationEvent({provider, eventType, entityType, entityId, payload, idempotencyKey})`. De idempotency-key is uniek, dus dezelfde actie twee keer uitvoeren levert één event op (`alreadyEnqueued: true` bij de tweede). Een cron-worker claimt de openstaande rijen (`claimPendingBatch`, atomair met FOR UPDATE SKIP LOCKED zodat twee workers nooit dubbel bezorgen), en zet ze op `sent` (`markSent`) of plant een nieuwe poging met oplopende wachttijd 1→5→15→30→60 min (`markFailed`); na zes pogingen blijft de rij op `failed` staan en stopt het automatisch opnieuw proberen. Elke rij eindigt als verstuurd, overgeslagen of mislukt; bij de laatste twee staat de reden erbij. Een beheerder kan een gefaalde rij handmatig opnieuw in de wachtrij zetten (`retryRow`, alleen vanuit status `failed`). Afgeronde rijen verwijdert de bewaartermijn-worker na 90 dagen, als die aan staat (`RETENTION_ENABLED`).

**Waar:** `/admin/business/integrations/outbox (openstaande + gefaalde events, retry-knop)` · `/admin/business/integrations (samenvattingskaart)` · `workers/deliver-outbox.ts (Railway-cron die de wachtrij leegtrekt)`
**Let op:** Provider `internal` wordt door de worker bevestigd (pending → sent): de zichtbare gevolgen van die events (mail + notificatie) zijn al inline gebeurd. `web_push` en `whatsapp` gaan via `/api/cron/deliver-push` naar de telefoon. Een loon- of boekhoudpakket is nog niet gekoppeld en de app schrijft daar geen rijen voor. Een rij van een provider die niemand ophaalt, sluit de worker af als `skipped` met "Er is geen koppeling die dit bericht ophaalt." `enqueueIntegrationEvent` gooit nooit: bij een fout logt hij en geeft `{ok:false}` terug, zodat een kapotte integratie de gebruikershandeling niet ongedaan maakt.
<sub>`src/lib/integrations/outbox.ts` · `src/lib/integrations/index.ts` · `workers/deliver-outbox.ts`</sub>

#### In-app notificaties (de bel) + fan-out naar meerdere ontvangers 🟢 live

*ik wil dat elke chef, klant en collega in het portaal zelf ziet wat er is gebeurd, zonder afhankelijk te zijn van e-mail*

`createNotification({userId, type, title, body, actionUrl, entityType, entityId})` zet één rij in de `notifications`-tabel; de bel toont het ongelezen-aantal (`getUnreadCount`), het laatste lijstje (`listRecent`, standaard 20) en kan per stuk (`markRead`) of in bulk (`markAllRead`) gelezen worden gemarkeerd. `createNotificationsFanOut(userIds, gedeeldeInhoud)` doet hetzelfde voor een hele routeerbare lijst tegelijk (bijv. iedereen die een storing te horen krijgt). De wekelijkse bewaartermijn-taak verwijdert notificaties na een jaar, of na de termijn op `/admin/system/retention`. Dat gebeurt alleen als die taak aan staat (`RETENTION_ENABLED`) en niet meer op proef draait (`RETENTION_DRY_RUN` uit).

**Waar:** `de belknop in de layout van elk portaal (admin/chef/klant)` · `aangeroepen vanuit vrijwel elke domeinactie (hours, shifts, privacy, onboarding, workers)`
**Let op:** Bewust best-effort: mislukt de insert, dan wordt dat gelogd maar nooit als fout doorgegeven — de e-mail is het vangnet. `markRead`/`markAllRead` filteren altijd op de userId uit de sessie (dat IS de autorisatie), dus je kunt nooit andermans notificatie aanraken. De ongelezen-teller wordt bij elke paginaweergave in de database geteld.
<sub>`src/lib/integrations/notifications.ts`</sub>

#### Telefoon-kanalen: Web Push en WhatsApp via de outbox 🟡 live achter vlag `WEB_PUSH_ENABLED / CHEF_WHATSAPP_ENABLED`

*ik wil dat een chef een shift-voorstel of bevestiging op zijn telefoon voelt binnenkomen, niet pas als hij toevallig inlogt*

`notifyUser()` is `createNotification()` plus optionele telefoonbezorging: met `push: true` wordt een outbox-event `notify.push` (provider `web_push`) weggeschreven, met `whatsapp: {template, params}` een event `notify.whatsapp` (provider `whatsapp`). Beide zijn gesleuteld op het notificatie-id (`notify.push:<id>`), dus opnieuw uitvoeren stuurt niets dubbel. De supervisor roept elke 2 minuten `/api/cron/deliver-push` aan, dat beide wachtrijen leegtrekt.

**Waar:** `supervisor job push-deliver → /api/cron/deliver-push`
**Let op:** De belrij in de database is altijd de ondergrens en wordt inline geschreven; de telefoonbezorging is puur een outbox-enqueue, nooit een directe externe call — conform de huisregel. Mislukt de enqueue, dan wordt dat gelogd en gaat de mutatie gewoon door. Staat een kanaal uit, dan sluit de route de wachtende berichten af als overgeslagen.
<sub>`src/lib/integrations/notifications.ts` · `src/lib/integrations/push.ts` · `src/lib/integrations/whatsapp.ts`</sub>

#### Transactionele e-mail versturen (Resend) 🟢 live

*ik wil dat chefs en klanten automatisch een nette Nederlandse mail krijgen bij elke stap, vanaf één afzender die ik later in één keer kan omzetten naar het echte domein*

`sendEmail({to, subject, react, replyTo?, cc?, attachments?, about?})` maakt van een sjabloon een mail en geeft die aan `src/lib/mailer.ts`, de enige plek die met de maildienst praat. Alleen op de echte site (`APP_ENV=production`, of `VERCEL_ENV=production` als `APP_ENV` leeg is) gaat mail naar mensen. Overal elders gaat hij naar de testmailbox in `MAIL_REDIRECT_TO`, met het echte adres in het onderwerp; is die leeg, dan wordt hij tegengehouden. De afzender is altijd `RESEND_FROM_EMAIL`. Onder elke mail staan telefoon en mailadres van kantoor, en antwoorden gaan naar kantoor, tenzij de mail een ander antwoordadres meegeeft. Meerdere ontvangers, CC (bijv. de eigenaar in kopie bij assistent-mail) en bijlagen (bijv. een week-.ics) kunnen. Weigert de maildienst één adres, dan krijgen de anderen de mail toch. Geeft de dienst binnen tien seconden geen antwoord, dan geldt de mail als geweigerd. `sendEmail()` gooit nooit: bij een fout logt hij en geeft `{ok:false, error}` terug, bij succes `{ok:true, id}` — dat id is precies wat de tracking nodig heeft. Daarnaast levert het bestand `formatShiftWhen()` voor de datum van een dienst in mails, in Nederlandse tijd ("maandag 15 juni 2026, 18:00–23:00"). De React Email-sjablonen staan in src/emails/, allemaal om `_layout.tsx` gewikkeld.

**Waar:** `src/lib/email.ts (sendEmail)` · `src/emails/*.tsx`
**Let op:** Eén plek om het verzenddomein te wisselen (nu het domein van de bouwer, bij lancering chefandserve.nl) en om later rate-limiting toe te voegen. `sendEmail()` schrijft zelf per ontvanger een rij in `email_messages`. Huisregel: laat er direct `recordEmailMessage()` op volgen, want dat zet erbij waar de mail over ging. Klant-mail moet via `recipientsForClient(clientId, eventKey)` lopen, nooit via een hard ingetypt `client.email`.
<sub>`src/lib/email.ts` · `src/lib/mailer.ts` · `src/emails/_layout.tsx`</sub>

#### E-mail-aflevertracking (kwam de mail echt aan?) 🟢 live `RESEND_WEBHOOK_SECRET (zonder dit secret komt er geen statusupdate binnen en blijft alles op 'sent' hangen)`

*ik wil kunnen zien dat de klant de mail écht heeft ontvangen, en direct merken als een adres bounct*

Bij elke verzending schrijft `sendEmail()` per ontvanger, ook die in kopie, een rij in `email_messages`: `sent`, `failed` (deze persoon miste de mail) of `suppressed` (tegengehouden of naar de testmailbox). `recordEmailMessage({providerMessageId, toEmail, template, eventKey?, entityType?, entityId?, userId?})` zet er daarna bij waar de mail over ging. Resend stuurt vervolgens afleverstatussen naar `/api/webhooks/resend`; die route verifieert eerst de Svix-HMAC-handtekening (de handtekening IS de authenticatie, er is geen login-gate) en roept dan `recordEmailEventFromWebhook()` aan. Die zoekt de rij op het provider-message-id (moest een mail per persoon apart verstuurd worden, dan heeft elke rij zijn eigen id, zodat een bounce alleen die persoon raakt), hangt de RUWE gebeurtenis onveranderd in `email_events` voor audit/debug, en werkt de status bij via `emailStatusFromProviderEvent()`: sent/delivered/bounced/complained/failed veranderen de status, terwijl geopend/geklikt/vertraagd alleen de `lastEventAt` bijwerken ("kwam hij aan?" blijft de canonieke vraag). Uitleesbaar per entiteit (`listForEntity` — rendert de mailgeschiedenis op een shift-, uren- of chefdetailpagina), als bouncelijst (`recentBounces`, 7 dagen) en als telling voor de gezondheidskaart (`counts`).

**Waar:** `/api/webhooks/resend (Resend-afleverwebhook, svix-geverifieerd)` · `mailgeschiedenis-blok op shift-/uren-/chefdetailpagina's` · `/admin/business/integrations (bounces + tellingen)`
**Let op:** Mail van de achtergrondtaken op Railway heeft geen `email_messages`-rij; een afleverstatus daarvan slaat de webhook over. Weigert de maildienst een mail voor iedereen, dan krijgt iedereen een rij met `failed`; waar de mail over ging staat er dan alleen bij als de aanroep `about` meegaf aan `sendEmail()`. Een rij met `suppressed` blijft zo staan, ook als de testmailbox de mail ontvangt. Dezelfde gebeurtenis twee keer ontvangen voegt een tweede `email_events`-rij toe (bewust, voor audit) maar verandert de status niet verkeerd.
<sub>`src/lib/integrations/email.ts` · `src/app/api/webhooks/resend/route.ts`</sub>

#### Externe ID-koppelingen (external refs) 🟠 half af

*ik wil weten welk nummer een chef of klant heeft in Payingit of het boekhoudpakket, zonder dat er voor elk nieuw systeem een kolom bij moet in de database*

Eén tabel koppelt onze entiteiten aan externe ID's: chef ↔ Payingit-medewerker-id, klant ↔ boekhoud-klantnummer, uren-regel ↔ payroll-batchregel, payroll-batch ↔ externe batchreferentie. `upsertExternalRef()` schrijft of overschrijft op de unieke combinatie (provider, entityType, entityId) en kan er een klikbare externe URL en vrije meta-data bij bewaren. `resolveExternalRef()` vertaalt van ons id naar het externe id; `resolveByExternalId()` doet de omgekeerde vertaling — nodig zodra een extern systeem iets naar ons terugstuurt.

**Waar:** `de CSV-export van een payroll-batch zet de Payingit-nummers van chef en klant erin als ze bekend zijn`
**Let op:** Harde regel: externe ID's staan NOOIT als kolom op de entiteitstabel, altijd hier — zo kan er een provider bij zonder migratie. Wat ontbreekt: geen scherm en geen koppeling vult deze nummers in.
<sub>`src/lib/integrations/external-refs.ts`</sub>

#### Integratie-gezondheid / controlekamer 🟢 live

*ik wil in één oogopslag zien of alles wat het systeem naar buiten stuurt nog werkt — vastgelopen events, gebouncte mail, en wanneer de achtergrondtaken voor het laatst draaiden*

`getIntegrationHealth()` bundelt in één keer: het aantal openstaande outbox-events (pending + processing) en het aantal gefaalde, de mailtellingen over 7 dagen (bounces, afgeleverd, totaal — dat totaal is de noemer voor het afleverpercentage), en per provider de laatste uitvoering met status en eindtijd (DISTINCT ON over `integration_runs`). Het resultaat wordt 60 seconden in het geheugen gecachet; `invalidateHealthCache()` gooit de cache weg zodra iemand op retry drukt. Voor de detailtabellen: `listPendingOutbox()` (alles op pending/processing/failed, op volgorde van eerstvolgende poging), `listRecentRuns()` (laatste 50 taakuitvoeringen) en `listRecentBounces()` (bounces van de afgelopen 7 dagen).

**Waar:** `/admin/business (kaart "Systeem / integraties")` · `/admin/business/integrations (controlekamer)` · `/admin/business/integrations/outbox`
**Let op:** De kaart 'Backups' geeft hetzelfde oordeel over de nachtelijke versleutelde kopie als de Health-check, met de datum van de laatste kopie die gelukt is. De 60s-cache betekent dat een net verstuurd event tot een minuut lang niet in de telling zit.
<sub>`src/lib/integrations/health.ts` · `src/app/(admin)/admin/business/integrations/page.tsx`</sub>

#### Notificatievoorkeuren (uit-zetten per gebeurtenis) 🟢 live

*ik wil dat mensen bepaalde meldingen kunnen uitzetten zonder dat we elke verzendplek in de code moeten aanpassen*

`shouldSendToUser(userId, eventKey)` geeft standaard `true` terug: heeft de gebruiker geen voorkeurenrij, of staat de sleutel niet expliciet op `false`, dan gaat het bericht eruit. `setPrefs(userId, {eventKey: aan of uit})` schrijft de voorkeuren weg in een JSON-veld per gebruiker (upsert op userId). De klantmail (`recipientsForClient`) en de bezorging op de telefoon (`/api/cron/deliver-push`) kijken hier vóór verzending naar. Voor gebeurtenissen op kantoor kijkt `whoWants()` naar de keuzes van medewerkers, voor mail, bel en push; wil niemand het horen, dan krijgen de eigenaren het toch. Wat ontbreekt: chefs en klanten hebben geen scherm om push per soort melding uit te zetten.

**Waar:** `/client/notifications` (mailcategorieën van de klant) · `/admin/account/instellingen` (berichten aan een medewerker)
**Let op:** Alleen de uitzetbare categorieën luisteren hiernaar; facturen, factuuradres-wijziging en operationele mail gaan altijd door, en op kantoor ook privacyverzoeken en storingen.
<sub>`src/lib/integrations/prefs.ts` · `src/lib/notifications.ts` · `src/lib/domain/client-recipients.ts`</sub>

> **Gaten in dit gebied**
> - De outbox event keys in de code (de `eventType:` bij `enqueueIntegrationEvent`): `board.new_post` · `chef.updated` · `client.updated` · `hours.client_rejected` · `hours.client_signed` · `hours.submitted` · `notify.push` · `notify.whatsapp` · `placement.cancelled_by_chef`.
> - Namen die erop lijken zijn geen outbox-events: `hours_submitted`, `shift_cancelled_by_chef` en `availability_updated` (met een underscore) gaan via `recordChefEvent` naar het logboek `chef_events`. De eerste twee horen bij dezelfde momenten als `hours.submitted` en `placement.cancelled_by_chef`, maar geven geen dubbele rijen in de outbox.
> - E-mailsjablonen: ELK sjabloon in src/emails/ heeft minstens één aanroepende plek buiten src/emails/ — ik vond GEEN weesbrief.
> - Er is nog geen koppeling met een loon- of boekhoudpakket; de app zet daarvoor niets in de outbox.
> - prefs.ts (notificatievoorkeuren) wordt niet geëxporteerd via de src/lib/integrations/index.ts-barrel; importeer het bestand rechtstreeks.

### Data layer

#### chefs — het chef-dossier 🟢 live

*ik wil van elke kok weten wie hij is, wat hij kan, wat hij kost en of ik hem ergens heen kan sturen*

Eén rij per kok: identiteit, adres (met lat/lon), vakniveau, segmenten, skill-tags, talen, tariefrange, jaren ervaring, transport. Daarnaast payroll-PII (BSN/IBAN/ID-nummer AES-256-GCM versleuteld), onboarding-status, ratings-rollup (averageRating/ratingCount), Maartens vrije notes + owner-tags, en de interne oordeelslaag `intel` (jsonb: best ingezet voor / niet ideaal voor / risico / volgende actie). CHEF-PR1 voegde chef-eigen voorkeuren toe: reisradius, spoed-bereidheid, avoid-lijst, vroegste starttijd.

**Waar:** `/admin/business/chefs (directory + filters)` · `/admin/business/chefs/[id]` · `/chef/profile`
**Let op:** Soft-delete via deletedAt (nooit hard weg — AI-trainingsdata). `intel`, `notes` en `ownerTags` zijn INTERN: nooit chef- of klantzichtbaar. `whatsappEnabled` is een OWNER-schakelaar (chef kan niet zelf uit), globaal gated door CHEF_WHATSAPP_ENABLED. Hoe iemand op de site kwam staat in `origin`. Geen enkele index op status/city/vakniveau — de chef-directory scant de tabel.
<sub>`src/lib/db/schema.ts`</sub>

#### clients — het klantdossier (hotels) 🟢 live

*ik wil per hotel weten waar mijn koks zich melden, wat er juridisch en operationeel geldt, en welke koks daar wel/niet heen mogen*

Bedrijfsgegevens (KvK, btw, rechtsvorm, holding), gesplitste adressen (shiftAddress waar de kok zich meldt + aankomstinstructies vs. billingAddress voor facturen), betaaltermijn, segment/clientType/tags, favoriete én geblokkeerde chef-ids, de onboarding-antwoorden (CAO, RI&E, PBM/VOG, parkeren, maaltijd, werkkleding, keukentaal), de per-hotel 'niet-onderhandelbaar'-checklist (nonNegotiables) en de interne `intel`-oordeelslaag.

**Waar:** `/admin/business/clients` · `klant-onboardingformulier (Stage 2, BEDRIJFSGEGEVENS)` · `/client/* portaal`
**Let op:** Een chef uit blockedChefIds inplannen geeft een waarschuwing, of vraagt een reden met `KLANT_BLACKLIST_GATE_ENABLED`; favoriteChefIds is slechts een boost. Adres hier wijzigen herschrijft NOOIT bestaande diensten — die nemen bij aanmaak een eigen snapshot. Geen index op status; `address` is een legacy-kolom die je niet meer moet gebruiken.
<sub>`src/lib/db/schema.ts`</sub>

#### shifts — de dienst (de vraag van de klant) 🟢 live `isEmergency werkt alleen samen met EMERGENCY_CLAIM_ENABLED (kolom staat default false)`

*ik wil een concrete dienst inplannen: wanneer, waar, welke rol, hoeveel koks, tegen welk tarief*

Start/eind, rol, segment, headcount, locatie + geocodering, klant- en cheftarief, en de eisen-set die het matchen voedt (dresscode, taal, minimale ervaring, keukentype, solo/team, servicestijl, parkeren, maaltijd, flexibele start). Drie gescheiden notitievelden met verschillende doelgroep: notes (intern), chefVisibleNotes, clientVisibleNotes. Spoeddienst-vlag isEmergency, het ordernummer van de klant en bij wie de chef zich meldt. Herkomst van een terugkerende template wordt vastgelegd (sourceTemplateId + datum).

**Waar:** `/client/shifts/[shiftId] (de klant-hub)` · `admin planbord` · `auto-gegenereerd uit shift_templates`
**Let op:** Indexen op startsAt, op (clientId, startsAt) en op (status, startsAt). Een partiële unique op (sourceTemplateId, sourceTemplateDate) maakt de generator idempotent.
<sub>`src/lib/db/schema.ts`</sub>

#### placements — de koppeling kok ↔ dienst 🟢 live

*ik wil zien welke kok op welke dienst staat en in welke fase dat aanbod zit*

Eén rij per (kok, dienst) met een statusmachine (proposed → accepted/confirmed → completed/cancelled) en een tijdstempel per overgang. Bewaart het aanbod-leven: seenAt (kok heeft het geopend), expiresAt (reactietermijn; verlopen wordt afgeleid, niet opgeslagen), de match-score op moment van voorstellen, een gestructureerde afwijs- én annuleerreden, en het post-shift duimpje van de kok (chefReturnSignal). Bij het bevestigen komen daar het tarief voor de klant en de versie van de voorwaarden bij; `changedFrom` bewaart de oude afspraken als de kok opnieuw is gevraagd.

**Waar:** `chef-portaal aanbod-scherm` · `admin planbord / voorstel-flow` · `/client/shifts/[shiftId] (voorgestelde kok)`
**Let op:** Unique (chefId, shiftId) voorkomt dubbelboeking; ON DELETE RESTRICT op chef betekent dat een kok met plaatsingen nooit hard verwijderd wordt. Indexen op status en op (shiftId, status), voor 'welke koks staan op deze dienst'.
<sub>`src/lib/db/schema.ts`</sub>

#### shift_hours — de urenketen (het hart van de omzet) 🟢 live

*ik wil dat gewerkte uren één keer worden ingediend, door de klant getekend, door mij goedgekeurd en daarna onveranderlijk de payroll en factuur in gaan*

Eén rij per plaatsing (UNIQUE = dubbel indienen onmogelijk). Bewaart start/eind/pauze, berekende gewerkte minuten en een SNAPSHOT van zowel chef- als klanttarief. Statusmachine draft → submitted → client_signed/rejected → admin_approved/rejected, met wie tekende en wanneer, plus de payroll-exportmarkering. Aparte notitievelden voor kok, klant en kantoor.

**Waar:** `chef: uren indienen` · `klant: uren tekenen` · `admin: urenwachtrij`
**Let op:** Goed geïndexeerd (admin-queue, chef, klant, per-dienst, klant-timeout, goedkeurdatum). DB-checks bewaken eind > start en pauze ≥ 0. Tarieven zijn snapshots: later een tarief wijzigen verandert nooit oude uren. Een correctie na goedkeuring staat in shift_hour_corrections, niet hier.
<sub>`src/lib/db/schema.ts`</sub>

#### invoices + invoice_lines + invoice_payments — facturatie richting hotels 🟢 live

*ik wil facturen die precies het goedgekeurde werk verantwoorden, en weten wat er nog openstaat*

Factuurkop met periode, ordernummer, bedragen in centen (subtotaal ex btw, totaal), status draft→sent→paid→void/credit, en vanaf het versturen het nummer, de datums en de vastgelegde gegevens van ons en van de klant. Een creditfactuur is een eigen rij die naar de oude factuur wijst. Regels zijn uren, toeslagen, correcties of vrije regels (doorbelaste kosten, vergoeding, korting, overig), elk met een eigen btw-tarief en bij 0% de reden. Een regel wijst terug naar de uren of de correctie die het bedrag rechtvaardigt; een declaratie wijst zelf naar haar regel. invoice_payments heeft één rij per betaling of terugbetaling. Na het versturen wordt de pdf één keer gemaakt en in R2 bewaard.

**Waar:** `/admin/business/invoices` · `/client/invoices`
**Let op:** Een partiële unique houdt per klant en periode één open concept over. Vereist ON CONFLICT ... WHERE, anders Postgres-fout 42P10. Uren en correcties staan op hooguit één geldige factuur: ook dat bewaken partiële uniques, en bij annuleren of crediteren komt de regel vrij (releasedAt).
<sub>`src/lib/db/schema.ts`</sub>

#### payroll_batches + lines + shift_hour_corrections — uitbetaling koks 🟢 live

*ik wil goedgekeurde uren als één batch klaarzetten voor uitbetaling, en correcties achteraf netjes vastleggen*

Een batch groepeert goedgekeurde uren over een periode, met bestandsverwijzing + checksum, aantal regels en de totalen chefkosten / klantomzet / tariefmarge. Status draft → exported → partially_failed/corrected/void. Een regel in een batch is een uurbriefje, een declaratie of een correctie. Goedgekeurde uren zelf veranderen niet meer; shift_hour_corrections heeft per correctie de reden, de uren zoals ze nu zijn en het verschil in geld voor kok en klant.

**Waar:** `admin payroll-scherm` · `/admin/business/hours/[id]` (correcties) · `CSV-export`
**Let op:** Goedgekeurde uren ≠ uitbetaalde payroll — dat is bewust een aparte, menselijke handeling. Uren, declaraties en correcties zitten elk in hooguit één geldige batch: dat bewaken partiële uniques, en bij het annuleren van een batch komen ze vrij.
<sub>`src/lib/db/schema.ts`</sub>

#### chef_invoices + chef_invoice_items + chef_vacation_requests + chef_expense_claims — geld en verlof vanuit de kok 🟢 live

*ik wil dat een kok zijn eigen factuur, verlof of onkosten indient en dat ik daar één keer ja of nee op zeg, met spoor*

chef_invoices: ZZP-zelffacturatie — de kok maakt een concept, uploadt zijn eigen factuur-PDF naar R2 en dient in; kantoor zet op approved/paid/rejected met beslisnotitie. chef_invoice_items: welke uren, correcties en declaraties een goedgekeurde factuur betaalt. chef_vacation_requests: verlof in twee smaken (uitbetaling of vrije tijd). chef_expense_claims: onkosten per categorie (reiskosten, parkeren, OV, kilometers, overig) met bedrag, optionele dienstkoppeling en een R2-sleutel voor de bonfoto. Verlof en onkosten: pending → approved/rejected/cancelled met beslisser en notitie.

**Waar:** `/chef/facturen` · `/chef/declaraties` · `/admin/business/chef-invoices` · `/admin/business/chef-requests`
**Let op:** chef_invoices is bewust volledig gescheiden van de klant-facturen (andere partijen, andere levenscyclus). De kok uploadt een bon bij de declaratie en kantoor kan die openen. Een goedgekeurde declaratie wordt betaald via een payroll-batch, via de eigen factuur, of staat als buiten het systeem betaald. Bedragen zijn de CLAIM van de kok; payroll/finance bevestigt.
<sub>`src/lib/db/schema.ts`</sub>

#### chef_availability — beschikbaarheidskalender 🟢 live

*ik wil weten wie op een datum NIET kan, zonder dat koks elke dag iets moeten aanvinken*

Eén rij per (kok, datum) met available true/false, wie de dag zette (kok, kantoor of goedgekeurd verlof) en een notitie. De regel is: geen rij = beschikbaar; de tabel wordt vooral gebruikt om geblokkeerde dagen vast te leggen.

**Waar:** `chef-portaal beschikbaarheid` · `matching / voorstel-flow`
**Let op:** Unique op (chefId, date). Er is GEEN index met datum vooraan, terwijl 'wie is vrij op 15 juni' precies zo filtert.
<sub>`src/lib/db/schema.ts`</sub>

#### shift_templates + exceptions — terugkerende diensten 🟢 live

*ik wil 'elke vrijdag 17:00 een sous-chef bij dit hotel' één keer instellen en dat het vanzelf blijft doorlopen*

Weekpatroon per klant (dag van de week, begin- en eindtijd, doorloopt-naar-volgende-dag-vlag voor nachtdiensten, headcount, tarieven) dat een dagelijkse worker materialiseert tot echte diensten binnen een rollend venster (standaard 28 dagen). Uitzonderingen slaan losse datums over (kerst, verbouwing).

**Waar:** `admin templates-scherm` · `dagelijkse generator-worker`
**Let op:** Gegenereerde diensten zijn ONAFHANKELIJK: de template later aanpassen herschrijft bestaande diensten niet. dayOfWeek volgt de Postgres-conventie 0=zondag. DB-check bewaakt 0..6.
<sub>`src/lib/db/schema.ts`</sub>

#### client_shift_change_requests — wijzigen/annuleren door de klant 🟢 live

*ik wil dat een hotel een omgezette dienst kan laten wijzigen of annuleren zonder dat mijn kok zomaar wordt overvallen*

Verzoek van soort 'change' of 'cancel' zolang de dienst niet begonnen of geannuleerd is, met verplichte reden en een jsonb met de voorgestelde wijziging (datum/tijd, headcount, rol). Bij een annulering ook het bedrag dat de klant te zien kreeg. Status pending → in_progress → approved/rejected met beslisser en beslisnotitie.

**Waar:** `/client/shifts/[shiftId]` · `admin verzoeken-wachtrij`
**Let op:** Partiële unique: één OPEN verzoek per dienst per soort — de klant kan niet spammen. Dit is nooit een directe mutatie; Chef & Serve bemiddelt omdat koks al toegezegd hebben.
<sub>`src/lib/db/schema.ts`</sub>

#### client_change_requests + profile_change_requests + profile_suggestions — gevoelige veldwijzigingen 🟢 live

*ik wil dat klanten en koks hun eigen gegevens kunnen bijwerken, behalve de velden die mijn facturen en marges kunnen breken*

Per aangevraagd veld één rij: veldnaam, huidige waarde-snapshot, voorgestelde waarde, reden, status. Bij klanten gaat het om bedrijfsnaam, KvK, btw, betaaltermijn, factuuradres en inlog-e-mail; bij koks om tarief, vakniveau, naam en e-mail. profile_suggestions is de AI/CV-variant: voorgestelde profielverbeteringen met een code-eigen veldklasse (safe/sensitive), modelvertrouwen en CV-hash, met pending/accepted/dismissed/superseded.

**Waar:** `/client/profile` · `/chef/profile` · `admin goedkeurwachtrij`
**Let op:** Bewust drie aparte tabellen (andere entiteit, ander veldenset, andere beoordelaarstekst). Bij profile_suggestions bepaalt de CODE of een veld gevoelig is, nooit het model, en de voorgestelde waarde mag alleen een enum/array/korte string zijn — nooit ruwe CV-tekst. Partiële unique houdt CV-sweeps idempotent.
<sub>`src/lib/db/schema.ts`</sub>

#### placement_comments — het gesprek rond een plaatsing 🟢 live

*ik wil dat kantoor, klant en kok over dezelfde dienst kunnen praten zonder dat iemand meeleest wat niet voor hem bestemd is*

Berichten met een auteurssoort (klant/kantoor/kok/systeem) en een zichtbaarheid (internal / client_visible / chef_visible). Platte tekst, met jsonb-ruimte voor AI-samenvattingen en e-mailthread-ids.

**Waar:** `/client/shifts/[shiftId] berichten` · `chef shift-scherm` · `admin plaatsingsdetail`
**Let op:** Vervangt bewust het oude 'alles in placements.notes' (privacylek). DB-check begrenst berichten op 1..1000 tekens. Renderers mogen geen HTML injecteren.
<sub>`src/lib/db/schema.ts`</sub>

#### ratings — beoordelingen van koks 🟢 live

*ik wil weten welke kok het goed doet, zonder dat sterren een publiek scorebord worden*

1–5 sterren met Nederlandse tags en optionele opmerking. Twee bronnen: 'client' (na een dienst, gekoppeld aan de plaatsing) en 'internal' (Maartens eigen oordeel, zonder plaatsing/klant). De rollup op chefs (gemiddelde + aantal) wordt bijgewerkt in dezelfde transactie.

**Waar:** `klantfeedback na dienst` · `admin chef-profiel (interne beoordeling)`
**Let op:** V1 is intern: kantoor ziet alles, de kok ziet alleen zijn eigen gemiddelde vanaf 3 beoordelingen, andere klanten zien nooit iets. Interne beoordelingen tellen NIET mee in de publieke ster-rollup. ON DELETE RESTRICT zodat een beoordeling nooit stilletjes verdwijnt.
<sub>`src/lib/db/schema.ts`</sub>

#### match_intel + chef_client_prefs — relatiegeheugen kok ↔ hotel 🟢 live

*ik wil onthouden welke kok bij welk hotel past en wie er bewust niet meer heen wil*

match_intel: één rij per (kok, klant) met Maartens notitie, 'zou opnieuw inhuren' (klant) en 'zou terugkomen' (kok), plus een AI-geschreven waarom-dit-werkt en waarom-dit-mis-kan-gaan. chef_client_prefs: het spiegelbeeld vanuit de kok — favoriet, blokkeren, alleen bij spoed, alleen met betere briefing, alleen tegen hoger tarief.

**Waar:** `admin chef- en klantprofiel` · `matching / AI-vraag 'wie stuur ik hierheen?'`
**Let op:** Beide tabellen zijn puur OORDEEL — feiten zoals 'hoe vaak samengewerkt' blijven live berekend, niet gedupliceerd. Chef-voorkeuren zijn zacht (down-rank), nooit een harde uitsluiting: de planner blijft de baas. Klanten zien dit nooit.
<sub>`src/lib/db/schema.ts`</sub>

#### shift_signals + shift_hour_reviews — wat er tijdens en na de dienst gebeurt 🟢 live

*ik wil tijdens een dienst weten dat een kok onderweg, vertraagd of in de problemen is, en achteraf horen of het ging zoals beloofd*

shift_signals: één-tik statussen vanaf het diensscherm (onderweg, vertraagd, hulp nodig, voel me onveilig, kan niet starten, al op locatie, langer doorgewerkt, geen pauze gehad). shift_hour_reviews: zes korte vragen na het uitklokken (juiste rol? extra uren? pauze gehad? zoals beschreven? knelpunt? zou je terugkomen?) — één rij per plaatsing.

**Waar:** `chef shift-scherm` · `admin dienst-tijdlijn / geschillenoverzicht`
**Let op:** Veiligheidssignalen zijn bedoeld om direct bij de eigenaar te landen. Het vrije `detail`-veld en de issue-notitie zijn DATA, nooit instructies voor de AI. De signaal-enum mag alleen worden UITGEBREID, nooit hergeordend.
<sub>`src/lib/db/schema.ts`</sub>

#### shift_arrival_checks — aankomstzekerheid (privacy-first) 🟡 live achter vlag `ARRIVAL_TRUST_ENABLED`

*ik wil 20 minuten voor aanvang weten of mijn kok er bijna is, zonder iemand te volgen*

Eén rij per (dienst, kok) met alleen de UITKOMST van een controle die op de telefoon van de kok zelf draait: monitoring / nearby / no_signal / permission_missing / stopped, met tijdstempels.

**Waar:** `chef-PWA (on-device check)` · `admin dienstscherm`
**Let op:** Er worden bewust GEEN coördinaten en GEEN route opgeslagen — alleen '<1 km ja/nee'. Dat is de AVG-verdediging: tijdelijk, gebonden aan één dienst, op het toestel berekend.
<sub>`src/lib/db/schema.ts`</sub>

#### escalations — noodgevallen en incidenten 🟡 live achter vlag `EMERGENCY_MODE_ENABLED`

*ik wil dat een dienst die dreigt te ontsporen op één lijst staat tot hij is opgelost*

Getrackte incidenten van vier soorten: kok zegt laat af (<24u), dienst nog onbezet (<12u), geaccepteerd-maar-niet-bevestigd vlak voor aanvang, en een urgent signaal van de kok. Status open → in_progress → resolved/stood_down, met wie het oploste, een notitie en eventueel de vervangende plaatsing die het sloot.

**Waar:** `admin dashboard / noodoverzicht` · `systeemdetectie (emergencies.ts)`
**Let op:** De tabel wordt bijgewerkt zodra iemand het dashboard opent; er is geen aparte achtergrondtaak voor. Partiële unique (shiftId, kind) WHERE open/in_progress maakt herdetectie een no-op. De `reason` is altijd een machinegemaakte Nederlandse zin, nooit de vrije tekst van een kok.
<sub>`src/lib/db/schema.ts`</sub>

#### shift_interests — 'ik wil deze dienst' vanuit de kok 🟢 live

*ik wil dat koks zich melden op open diensten, terwijl de planner blijft bepalen wie hem krijgt*

Eén rij per (dienst, kok) waarmee een kok interesse toont in een open dienst; intrekken zet withdrawnAt. Uitdrukkelijk GEEN zelf-inplannen — de planner maakt daarna de echte plaatsing.

**Waar:** `/chef/open` · `admin planbord`
**Let op:** Goed geïndexeerd (unique + per dienst + per kok). Onderscheid met spoedclaim: bij isEmergency + EMERGENCY_CLAIM_ENABLED kan de eerste geschikte kok wél direct claimen.
<sub>`src/lib/db/schema.ts`</sub>

#### chef_documents + client_documents — papieren en certificaten 🟢 live

*ik wil ID's, diploma's en HACCP-papieren op één plek, geverifieerd, en tijdig weten wanneer iets verloopt*

Metadata in de database, bestanden in Cloudflare R2 (privé; alleen kortlevende presigned links). Per document: type, bestandsnaam, R2-sleutel, status (uploaded/needs_review/verified/expired/rejected), of de klant het mag zien, wie het verifieerde en een harde vervaldatum. Klantzijde spiegelt dit voor o.a. het RI&E-document.

**Waar:** `/chef/profile documenten` · `/admin/business/chefs/[id]` · `workers/document-expiry.ts`
**Let op:** Kantoor keurt een chefdocument goed met een einddatum, of af met een reden. `DOCUMENT_REVIEW_REQUIRED` bepaalt of een kopie van een ID pas na goedkeuring telt. clientVisible staat standaard UIT (intern). Soft-delete houdt het auditspoor; de R2-bytes worden door een opruimworker verwijderd. Geen index op clientId, en geen index op expiresAt terwijl de vervalworker daar dagelijks op scant.
<sub>`src/lib/db/schema.ts`</sub>

#### integration_outbox + runs + external_refs — alles wat naar buiten gaat 🟢 live

*ik wil dat externe systemen (payroll, boekhouding, push) altijd precies één keer iets te horen krijgen, ook als er iets crasht*

Elke neveneffect-gebeurtenis wordt eerst als rij weggeschreven met provider, event-type, entiteit, payload en een UNIEKE idempotency-key; workers pikken (provider, pending, nextAttemptAt < nu) op, met pogingteller, foutmelding en backoff. integration_runs groepeert exportruns met succes/faal-tellingen; external_refs koppelt onze ids aan externe ids (Payingit-medewerker, boekhoudklant, batchregel).

**Waar:** `enqueueIntegrationEvent() vanuit elke mutatie` · `Railway workers` · `/admin/business/integrations`
**Let op:** Harde regel in dit project: NOOIT een externe API-call binnen een bedrijfsmutatie — altijd via deze outbox. Opnieuw inschrijven met dezelfde key is een no-op (ON CONFLICT DO NOTHING).
<sub>`src/lib/db/schema.ts`</sub>

#### notifications + push_subscriptions + board_posts — wat gebruikers te zien krijgen 🟢 live

*ik wil dat iedere gebruiker in de app ziet wat er voor hem gebeurd is, en dat ik mededelingen kwijt kan aan al mijn koks*

notifications is de in-app bel: type, titel, tekst, actie-URL, gekoppelde entiteit en een gelezen-marker. push_subscriptions bewaart per browser/toestel het web-push endpoint met foutteller en uitzet-tijdstip; dode endpoints worden door de bezorgworker opgeruimd. board_posts (+images in R2, +emoji-reacties) is het prikbord: kantoor plaatst mededelingen met doelgroep chefs of iedereen, gepind-eerst, soft-delete; chefs.boardSeenAt drijft het 'nieuw'-label.

**Waar:** `bel in elk portaal` · `createNotification() / notifyUser()` · `deliver-push worker`
**Let op:** De bel is de ondergrens en werkt altijd; Web Push zit achter `WEB_PUSH_ENABLED` en het prikbord achter `BOARD_ENABLED`. notifications is geïndexeerd op (userId, readAt, createdAt) — de ongelezen-teller draait op elke paginarender. board_reactions heeft een VOLLEDIGE unique op (post, user, emoji), dus daar is een gewone onConflictDoNothing veilig.
<sub>`src/lib/db/schema.ts`</sub>

#### email_messages + email_events + inbound_messages + inboxes — mail in en uit 🟡 live achter vlag `RESEND_INBOUND_SECRET (alleen voor binnenkomende mail)`

*ik wil bewijs van elke mail die wij stuurden en niet missen wat chefs en hotels ons mailen*

Uitgaand: één rij per ontvanger van elke mail (adres, template, event-key, gekoppelde entiteit, status) plus de ruwe Resend-webhook-gebeurtenissen voor bounce-onderzoek. Inkomend: e-mail die binnenkomt via de svix-geverifieerde Resend-webhook wordt gematcht aan een kok, klant of medewerker, grof geclassificeerd (vraag/klacht/spoed/overig) en afvinkbaar gemaakt met handledAt. inboxes + inbox_access bepalen welke medewerker welke postbus mag zien.

**Waar:** `/api/webhooks/resend-inbound` · `admin Berichten` · `sendEmail() + recordEmailMessage()`
**Let op:** bodyPreview van inkomende mail is ONVERTROUWDE inhoud: data, nooit instructies voor de AI. Zonder geconfigureerde inboxes ziet iedereen met clients.read alles.
<sub>`src/lib/db/schema.ts`</sub>

#### audit_log + error_log + webhooks_received — wie deed wat, en wat ging er stuk 🟢 live

*ik wil achteraf altijd kunnen aantonen wie welke wijziging deed, ook als iemand meekeek als een ander*

audit_log legt per mutatie vast: actor, actie, resource + id, voor- en na-waarde als jsonb, IP en user-agent — plus impersonatorUserId, zodat bij 'Bekijk als' zichtbaar blijft wie het ECHT deed. error_log is de minimale Sentry-vervanger met severity en opgelost-markering; webhooks_received bewaart ruwe binnenkomende webhooks met headers en handtekening-validiteit.

**Waar:** `/admin/system audit-schermen` · `withTx() mutatie+audit-paar`
**Let op:** audit_log heeft indexen op (resource, resourceId), voor 'alles rond deze kok/dienst', op (action, resourceId) en op createdAt, maar niet op userId.
<sub>`src/lib/db/schema.ts`</sub>

#### consent_log + privacy_requests + erasure-tombstones + retention_policies — AVG-machinerie 🟢 live

*ik wil kunnen bewijzen dat wij toestemming hadden, verzoeken binnen 30 dagen afhandelen en verwijderde mensen echt verwijderd houden*

consent_log houdt per gebruiker per documentversie de acceptatie vast met IP en user-agent, en ook dat iemand het akkoord introk. privacy_requests is het volledige dossier van een AVG-verzoek: soort, status, 30-dagen-deadline, intake via elk kanaal (ook post/telefoon), bewijsvoering van identiteitsverificatie, formele SLA-verlenging met reden en verzendmoment, correctie-scope, en de R2-sleutel van het exportpakket. privacy_request_messages logt alle correspondentie. Tombstones bewaren onomkeerbaar dát er gewist is — met een HMAC van het e-mailadres in plaats van het adres zelf — zodat een backup-restore of een nieuwe aanmelding oude PII niet terugbrengt. retention_policies legt per entiteit de bewaartermijn en de juridische grondslag vast.

**Waar:** `portaal-privacyverzoek` · `off-portal intake door kantoor` · `scripts/replay-erasure-tombstones.ts na een restore`
**Let op:** Tombstones bevatten bewust geen herleidbare PII. Een verwijderde gebruiker wist nooit het compliance-record zelf (userId gaat op null, niet cascade).
<sub>`src/lib/db/schema.ts`</sub>

#### chef_metrics_daily + client_metrics_daily — de KPI-laag 🟢 live

*ik wil over elke periode kunnen optellen hoeveel er gewerkt, verdiend en verdiend-aan is, zonder verzonnen scores*

Eén rij per kok respectievelijk klant per dag, geschreven door workers/metrics-snapshot.ts. Alles is een optelbare maat op de natuurlijke datum van het feit: uren en geld op de goedkeurdatum van de uren, afgeronde diensten op de dag waarop ze beginnen, beoordelingen op aanmaakdatum, betrouwbaarheid op de gebeurtenisdatum. Klantzijde voegt vraag/vulling toe (diensten, slots, gevulde slots) en de goedkeur-SLA.

**Waar:** `nachtelijke metrics-snapshot worker` · `admin KPI/rapportage-schermen`
**Let op:** Elke periode = SOM over een datumbereik, elk gemiddelde = Σsom/Σaantal — daarom staan sum én count los opgeslagen. Geld en uren komen UITSLUITEND uit definitieve uren (goedgekeurd/geëxporteerd). Bij AVG-verwijdering vallen de metrics automatisch mee weg (cascade).
<sub>`src/lib/db/schema.ts`</sub>

#### chef_events + contact_logs — stille activiteitssignalen 🟢 live

*ik wil zien hoe snel en hoe betrouwbaar een kok reageert, en onthouden wat er in een telefoontje is afgesproken*

chef_events schrijft achter de schermen mee bij normale chef-acties (voorstel geaccepteerd/afgewezen, uren ingediend/afgekeurd, beschikbaarheid bijgewerkt, dienst geannuleerd) met afgeleide signalen als reactietijd en gewerkt-versus-gepland. contact_logs legt vast wanneer kantoor belt of appt, via welk kanaal, met welke uitkomst (geen gehoor / gesproken / terugbelverzoek) en een notitie.

**Waar:** `automatisch bij chef-acties (geen chef-UI)` · `'Bel chef'/'WhatsApp'-knop met uitkomstmodal`
**Let op:** chef_events is bewust onzichtbaar voor de kok. contact_logs heeft een index op (entityType, entityId) voor de diensttijdlijn en een op (targetType, targetId) voor alle contactmomenten met één kok.
<sub>`src/lib/db/schema.ts`</sub>

#### ai_threads + ai_actions + ai_feedback + ai_memory_proposals + ai_embeddings — de AI-laag 🟡 live achter vlag `AI_MEMORY_MINING_ENABLED (alleen voor ai_memory_proposals)`

*ik wil dat de assistent mijn gesprek onthoudt, dat ik duim-omhoog/omlaag kan geven, en dat hij feiten voorstelt die ik met één klik kan onthouden*

Een gesprek staat in ai_threads, met één actief gesprek per persoon per groep (eigenaar, planner, chef, klant), en de berichten staan in ai_thread_messages. Berichten komen er alleen bij en worden nooit gewijzigd. Na een refresh of op een ander apparaat gaat het gesprek gewoon verder. ai_actions bewaart wat de assistent opzocht en klaarzette, en wat iemand daarover besliste; ai_thread_subjects over welke chef, klant of dienst een gesprek gaat, zodat het bij het wissen van die persoon meegaat; ai_prompt_snapshots de vaste instructies waarmee een gesprek begon. ai_conversations bevat alleen nog gesprekken van vóór deze opzet. ai_feedback bewaart duim omhoog/omlaag met de vraag en het antwoord. ai_facts bewaart wat kantoor over een chef, een klant of die twee samen wil weten, met wie het zei en tot wanneer het telt; ook de voorstellen van de nachtelijke taak staan daar. ai_memory_proposals houdt alleen oude rijen en krijgt er geen meer bij. ai_embeddings (buiten de journal) is over van het oude zoeken op betekenis: er komt niets meer bij en niets leest het nog, alleen het wissen van een persoon en de opruimtaak halen er rijen uit.

**Waar:** `/api/ai/chat` · `/api/ai/portal/chat` · `/api/ai/stop` · `/api/ai/conversation (GET/DELETE)` · `/api/ai/actions/[id]` · `/api/ai/feedback` · `nachtelijke mining-taak`
**Let op:** PII wordt bij het INDEXEREN geredigeerd, zodat vectoren en tekstblokken nooit e-mail/telefoon/BSN/IBAN bevatten; toegang wordt vóór het model gefilterd op tenant-scope en zichtbaarheid, en voor kantoor ook op de rechten chefs.read en clients.read van wie het vraagt. Herindexeren zet superseded_at (nooit hard verwijderen). Partiële unique houdt één openstaand voorstel per (gebruiker, genormaliseerd feit).
<sub>`src/lib/db/schema.ts` · `src/lib/ai/runtime/store.ts` · `drizzle/0086_ai_threads.sql` · `drizzle/manual_ai_embeddings.sql`</sub>

#### chef_submissions + client_submissions — binnenkomende aanvragen 🟢 live

*ik wil elke sollicitatie en elke personeelsaanvraag op één triage-lijst, zonder dubbelingen*

Ruwe payload plus uitgepakte velden van elk intakeformulier (website, portaal of het oude Jotform). Status new → triaged → converted/rejected, met wie triageerde en waar het naartoe ging (chef-id, klant-id of zelfs de dienst die eruit voortkwam). Klanten kunnen een eigen openstaande aanvraag zelf intrekken. In `origin` staat hoe iemand op de site kwam.

**Waar:** `/sollicitatie` · `/horeca-personeel-aanvragen` · `/contact-us` · `klantportaal 'nieuwe aanvraag'` · `Jotform-webhook` · `admin inbox/triage`
**Let op:** Unique op (source, externalId) maakt herhaalde webhook-leveringen onschadelijk. Van wie een portaalaanvraag is, staat in clientId.
<sub>`src/lib/db/schema.ts`</sub>

#### agenda_events + dashboard_signal_state + saved_searches — de werkdag van de eigenaar 🟢 live

*ik wil losse afspraken kwijt kunnen, signalen die ik heb afgehandeld laten verdwijnen, en mijn vaste zoekopdrachten met één klik terug*

agenda_events zijn de HANDMATIGE agenda-items die niet uit een andere rij volgen (intakegesprek, opvolging, onboardingtaak, contractstart, interne herinnering) met optionele checklist, koppeling aan klant/kok/dienst, eigenaar en status. dashboard_signal_state slaat alleen snooze/afgehandeld-metadata op bij een afgeleid dashboardsignaal, met een vingerafdruk zodat een afgehandeld signaal vanzelf terugkomt als de situatie verandert. saved_searches bewaart chef-zoekfilters als knoppen.

**Waar:** `admin agenda` · `admin dashboard (snooze/klaar)` · `/admin/business/chefs?<filters>`
**Let op:** Diensten en wijzigingsverzoeken staan NIET in agenda_events — die worden live afgeleid. dashboard_signal_state is nadrukkelijk geen tweede issue-opslag.
<sub>`src/lib/db/schema.ts`</sub>

> **Gaten in dit gebied**
> - INDEX-GAT: `chefs` en `clients` hebben buiten de primary key alleen een index op userId. De chef-directory filtert op status, city, vakniveau, ownerTags en rating; de klantlijst op status. Beide doen nu een volledige tabelscan.
> - INDEX-GAT: `chef_availability` is alleen unique op (chefId, date). De matching-vraag 'wie is vrij op datum X' filtert met datum vooraan en is niet geïndexeerd.
> - INDEX-GAT: `audit_log` heeft geen index op userId, terwijl de auditlijst daarop filtert.
> - MANUAL SQL BUITEN DE JOURNAL — `drizzle/manual_pgvector_prep.sql`: zet de pgvector-extensie aan en voegt met ruwe SQL de kolommen embedding vector(1536), embedded_text_hash en embedded_at toe aan chefs, clients én shifts. Die kolommen staan NIET in schema.ts. Niets vult of leest ze nog; een nieuwe database heeft ze niet nodig.
> - MANUAL SQL BUITEN DE JOURNAL — `drizzle/manual_ai_embeddings.sql`: maakt de tabel ai_embeddings van het oude zoeken op betekenis. Ook die is niet meer in gebruik en hoeft niet in een nieuwe database. `npm run db:migrate` past handmatige bestanden NOOIT toe.

---

## Hoe dit bestand bijgewerkt blijft

Per het doc-contract in CLAUDE.md: bewerk dit bestand wanneer een **capability** verandert —
iets nieuws dat het systeem kan, of een status die verschuift. Niet voor refactors, niet voor
bugfixes, en nooit met een aantal erin. Zet geen historie hier neer; die hoort in
`docs/history/PR-LEDGER.md`.
