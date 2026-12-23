/**
 * Oversight tools — let the owner assistant reach the Restricted data, that the search in notes
 * never finds: the audit trail, chef-document metadata, and privacy requests. All read-only,
 * permission-gated (audit.read / chefs.read / privacy.read), metadata-only (the read-models
 * strip payloads/bytes/raw text). Per docs/ai/rag-source-catalog.md §Restricted.
 */
import { z } from "zod";

import { chefIdField, limitField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { howMany } from "@/lib/domain/part-of-list";
import { searchAudit, chefDocumentsForAi, documentsToReviewForAi, expiringDocumentsForAi, listPrivacyRequestsForAi, emailStatusForAi, payrollBatchesForAi } from "@/lib/ai/read-model/oversight";

export const auditSearch = defineTool({
  name: "audit.search",
  title: "Auditlog doorzoeken",
  description:
    "Zoekt in het logboek wie wat wanneer deed. Geeft actie, soort record, id, wie en wanneer, nooit de gewijzigde waarden zelf. Voor 'wie heeft deze dienst aangepast / wat is er vorige week met chef X gebeurd'. Niet voor gesprekken met een chef of klant (contacts.timeline) of technische fouten (system.health). Read-only.",
  risk: "read",
  permission: { resource: "audit", action: "read" },
  input: z.object({
    resource: z.string().optional().describe("Soort record, bv. chefs, clients, shifts, placements, shift_hours, invoices, privacy_requests"),
    resourceId: z.string().optional().describe("Id van dat ene record, bv. uit chefs.find, clients.find of shifts.find"),
    action: z.string().optional().describe("Deel van de naam van de actie, bv. approve of erasure"),
    sinceDays: z.number().int().min(1).max(365).optional().describe("Alleen de laatste zoveel dagen. Weglaten = geen grens"),
    limit: limitField(50, 20),
  }),
  run: async (input) => {
    const found = await searchAudit({ ...input, limit: input.limit ?? 20 });
    const { rows, total } = found;
    return {
      data: { entries: rows },
      lists: [{ field: "entries", total }],
      summary:
        rows.length === 0
          ? "Geen auditregels gevonden voor deze zoekopdracht."
          : `${howMany(found)} auditregel(s) — laatste: ${rows[0].action} (${rows[0].resource}) door ${rows[0].by} op ${rows[0].when}.`,
    };
  },
});

export const documentsListForChef = defineTool({
  name: "documents.list_for_chef",
  title: "Documenten van een chef",
  description:
    "De documenten van één chef: soort (CV, ID, certificaat), bestandsnaam, status, of de klant het mag zien, en of het verlopen is of binnenkort verloopt. Nooit het bestand zelf. Voor 'welke documenten heeft chef X / is zijn certificaat nog geldig'. Niet voor alle chefs tegelijk (documents.expiring) of wat er nog ontbreekt (onboarding.missing). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ chefId: chefIdField }),
  run: async (input) => {
    const data = await chefDocumentsForAi(input.chefId);
    if (!data) throw new Error("deze chef bestaat niet (meer)");
    return {
      data,
      summary:
        data.documents.length === 0
          ? `${data.chef} heeft nog geen documenten.`
          : `${data.chef}: ${data.documents.length} document(en)${data.expiringOrExpired > 0 ? ` — ⚠ ${data.expiringOrExpired} verlopen/verloopt binnenkort` : ""}.`,
    };
  },
});

export const documentsExpiring = defineTool({
  name: "documents.expiring",
  title: "Verlopende documenten",
  description:
    "Documenten van ALLE chefs die al verlopen zijn of binnenkort verlopen, de meest dringende eerst: chef met chefId, soort (ID, certificaat), status en verloopdatum. Nooit het bestand zelf. Voor 'wie heeft een verlopen certificaat / welke documenten verlopen binnenkort'. Niet voor één chef (documents.list_for_chef), documenten die er nooit waren (onboarding.missing) of wat nog op controle wacht (documents.to_review). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({
    days: z.number().int().min(1).max(365).optional().describe("Hoeveel dagen vooruit. Standaard 30"),
    limit: limitField(100, 30),
  }),
  run: async (input) => {
    const days = input.days ?? 30;
    const { rows, total, expired } = await expiringDocumentsForAi({ days, limit: input.limit ?? 30 });
    return {
      data: { count: total, days, documents: rows },
      lists: [{ field: "documents", total }],
      summary:
        total === 0
          ? `Geen documenten die binnen ${days} dagen verlopen. 👍`
          : `${total} document(en) verlopen binnen ${days} dagen${expired > 0 ? ` — ⚠ waarvan ${expired} al verlopen` : ""}.`,
    };
  },
});

export const documentsToReview = defineTool({
  name: "documents.to_review",
  title: "Documenten te controleren",
  description:
    "Documenten van ALLE chefs die op controle door kantoor wachten: chef met chefId, soort (ID, certificaat), hoe lang het wacht en de eerste dienst als de chef binnen twee weken werkt; die staan bovenaan, daarna wat het langst wacht. Hetzelfde getal als op het startscherm. Goedkeuren of afkeuren kan alleen op de chefpagina, want daarvoor moet iemand het document zien. Voor 'welke papieren moet ik nog nakijken'. Niet voor documenten die aflopen (documents.expiring), alle documenten van één chef (documents.list_for_chef) of gegevens die een chef nog moet insturen (onboarding.missing). Read-only.",
  risk: "read",
  permission: { resource: "chefs", action: "read" },
  input: z.object({ limit: limitField(100, 30) }),
  run: async (input) => {
    const data = await documentsToReviewForAi(input.limit ?? 30);
    const soon = data.werkt_binnen_twee_weken;
    return {
      data,
      lists: [{ field: "documents", total: data.count }],
      summary:
        data.count === 0
          ? "Er wacht geen document op controle."
          : `${data.count} document(en) te controleren${soon > 0 ? `, waarvan ${soon} van een chef die binnen twee weken werkt` : ""}. Dat doe je op de pagina "Documenten te controleren".`,
    };
  },
});

export const emailStatus = defineTool({
  name: "email.status",
  title: "E-mail-aflevering",
  description:
    "Of e-mails die wij stuurden zijn aangekomen: verzonden, afgeleverd, teruggekomen (bounce) of als spam gemeld, met de foutmelding. Filter op het e-mailadres van de ontvanger. Nooit de inhoud van de mail. Voor 'is mijn mail aan hotel X aangekomen'. Niet voor mail die wij kregen (inbound.list) of het totaal over 7 dagen (system.health). Read-only.",
  risk: "read",
  permission: { resource: "emails", action: "read" },
  input: z.object({
    toEmail: z.string().optional().describe("Het hele e-mailadres van de ontvanger. Weglaten = de laatste mails aan iedereen"),
    limit: limitField(50, 15),
  }),
  run: async (input) => {
    const found = await emailStatusForAi({ toEmail: input.toEmail, limit: input.limit ?? 15 });
    const { rows, total } = found;
    const problems = rows.filter((r) => r.probleem).length;
    const these = total === "meer" ? ` van de laatste ${rows.length}` : "";
    return {
      data: { messages: rows },
      lists: [{ field: "messages", total }],
      summary:
        rows.length === 0
          ? input.toEmail
            ? `Geen e-mails gevonden naar ${input.toEmail}.`
            : "Geen recente e-mails gevonden."
          : `${howMany(found)} e-mail(s)${problems > 0 ? ` — ⚠ ${problems}${these} niet goed aangekomen` : ` — geen problemen bekend${these && ` bij de laatste ${rows.length}`}`}.`,
    };
  },
});

export const payrollRead = defineTool({
  name: "payroll.read",
  title: "Payroll-batches",
  description:
    "De laatste payroll-batches: batchId, periode, status, aantal regels, omzet, uurloon van de chefs en tariefmarge in euro, en of ze geëxporteerd zijn. Voor 'wat staat er klaar voor uitbetaling / wat was de tariefmarge vorige periode'. Niet voor facturen van zzp-chefs, vakantiegeld en declaraties (chefs.uitbetalingen) of uren die nog goedgekeurd moeten worden (hours.list_awaiting_approval). Read-only.",
  risk: "read",
  permission: { resource: "payroll", action: "read" },
  input: z.object({ limit: limitField(24, 6) }),
  run: async (input) => {
    const found = await payrollBatchesForAi(input.limit ?? 6);
    const { rows, total } = found;
    return {
      lists: [{ field: "batches", total }],
      data: {
        batches: rows,
        uitleg:
          "Omzet en loonkosten zijn alles wat in de batch zit: uren met toeslagen, correcties en declaraties. Tariefmarge = het verschil. Werkgeverslasten en vaste kosten zijn er nog niet af.",
      },
      summary:
        rows.length === 0
          ? "Nog geen payroll-batches."
          : `${howMany(found)} batch(es) — laatste: ${rows[0].periode} (${rows[0].status}), tariefmarge ${rows[0].tariefmarge}.`,
    };
  },
});

export const privacyListRequests = defineTool({
  name: "privacy.list_requests",
  title: "Privacyverzoeken (AVG)",
  description:
    "Privacyverzoeken (AVG): soort (inzage, correctie, verwijdering, export), status, aanvrager, of de identiteit is gecontroleerd en de wettelijke termijn, met een melding als die verlopen is. Nooit de tekst van het verzoek. Voor 'welke privacyverzoeken lopen er nog'. Niet voor wie welke gegevens wijzigde (audit.search). Read-only.",
  risk: "read",
  permission: { resource: "privacy", action: "read" },
  input: z.object({
    status: z
      .enum(["pending", "in_progress", "fulfilled", "rejected", "partially_fulfilled", "withdrawn"])
      .optional()
      .describe("pending = open, in_progress = in behandeling, fulfilled = afgehandeld, rejected = afgewezen, partially_fulfilled = deels afgehandeld, withdrawn = ingetrokken"),
    limit: limitField(50, 20),
  }),
  run: async (input) => {
    const found = await listPrivacyRequestsForAi({ ...input, limit: input.limit ?? 20 });
    const { rows, total } = found;
    const overdue = rows.filter((r) => r.due?.includes("verlopen")).length;
    return {
      data: { requests: rows },
      lists: [{ field: "requests", total }],
      summary:
        rows.length === 0
          ? "Geen privacyverzoeken gevonden."
          : `${howMany(found)} privacyverzoek(en)${overdue > 0 ? ` — ⚠ ${overdue}${total === "meer" ? ` van de nieuwste ${rows.length}` : ""} over de behandeltermijn` : ""}.`,
    };
  },
});
