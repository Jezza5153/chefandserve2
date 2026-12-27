/**
 * /admin/business/templates/new — create a recurring shift template
 * (PR-KLANT-4). Needs a client: with ?clientId=, renders the form; without,
 * shows a client picker.
 */

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { TEMPLATE_ANSWERS } from "../../answers";
import { TemplateForm } from "../TemplateForm";
import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { clients, segmentEnum, shiftTemplates } from "@/lib/db/schema";
import { SHIFT_ROLE_VALUES } from "@/lib/domain/shifts";
import { goTo } from "@/lib/go-to";
import { formatSegment, formatShiftRole } from "@/lib/labels";
import { requirePermission } from "@/lib/permissions";
import { typedFields } from "@/lib/typed-fields";
import { answerUrl } from "@/lib/portal-answers";

export const metadata = { title: "Nieuwe template" };
export const dynamic = "force-dynamic";

export default async function NewTemplatePage({
  searchParams,
}: {
  searchParams: Promise<{ clientId?: string }>;
}) {
  await requirePermission("templates", "write");
  const { clientId } = await searchParams;

  async function createTemplate(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("templates", "write");
    const typed = typedFields(formData);
    const time = (field: string, label: string) => {
      const value = typed.text(field);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) typed.refuse(label, "vul een tijd in, bijvoorbeeld 17:00.");
      return value;
    };
    const roleNeeded = typed.choice("roleNeeded", "Rol", SHIFT_ROLE_VALUES, true);
    const segment = typed.choice("segment", "Segment", segmentEnum.enumValues);
    const dayOfWeek = Number(typed.choice("dayOfWeek", "Dag van de week", ["0", "1", "2", "3", "4", "5", "6"], true));
    const headcount = typed.whole("headcount", "Aantal chefs", 1, 20, true);
    const startsAtTime = time("startsAtTime", "Starttijd");
    const endsAtTime = time("endsAtTime", "Eindtijd");
    const chefRateCents = typed.rate("chefRateEur", "Chef-tarief");
    const clientRateCents = typed.rate("clientRateEur", "Klant-tarief");
    const generateHorizonDays = typed.whole("horizonDays", "Horizon", 7, 120, true);
    const problem = typed.problem();
    if (problem) return problem;

    const cid = typed.text("clientId");
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.id, cid), isNull(clients.deletedAt)))
      .limit(1);
    if (!client) return "Deze klant bestaat niet (meer).";

    // endsNextDay: explicit toggle OR end <= start.
    const endsNextDay = formData.get("endsNextDay") === "on" || endsAtTime <= startsAtTime;
    const [row] = await db
      .insert(shiftTemplates)
      .values({
        clientId: cid,
        roleNeeded: roleNeeded!,
        segment,
        dayOfWeek,
        startsAtTime,
        endsAtTime,
        endsNextDay,
        headcount: headcount!,
        chefRateCents,
        clientRateCents,
        generateHorizonDays: generateHorizonDays!,
        notes: typed.text("notes") || null,
        createdBy: session.user.id,
      })
      .onConflictDoNothing({
        target: [shiftTemplates.clientId, shiftTemplates.dayOfWeek, shiftTemplates.startsAtTime, shiftTemplates.roleNeeded],
        where: sql`${shiftTemplates.active} = true`,
      })
      .returning({ id: shiftTemplates.id });
    if (!row) return "Deze vaste shift is er al: dezelfde klant, dag, starttijd en rol. Pauzeer eerst de oude.";

    await recordAuditFromRequest({
      userId: session.user.id,
      action: "shift_templates.created",
      resource: "shift_templates",
      resourceId: row.id,
      after: { clientId: cid, roleNeeded, dayOfWeek, startsAtTime, endsAtTime, endsNextDay },
    });

    goTo(answerUrl(`/admin/business/templates/${row.id}`, TEMPLATE_ANSWERS, "created"));
  }

  // No client chosen → picker.
  if (!clientId) {
    const list = await db
      .select({ id: clients.id, companyName: clients.companyName })
      .from(clients)
      .where(isNull(clients.deletedAt))
      .orderBy(asc(clients.companyName))
      .limit(200);
    return (
      <div className="mx-auto max-w-2xl">
        <BackLink />
        <h1 className="mt-2 font-serif text-3xl text-ink-900">Voor welke klant?</h1>
        <p className="mt-2 text-sm text-ink-500">
          Kies de klant waarvoor je een vaste shift wilt instellen.
        </p>
        <ul className="mt-6 space-y-2">
          {list.map((c) => (
            <li key={c.id}>
              <Link
                href={`/admin/business/templates/new?clientId=${c.id}`}
                className="block rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-900 hover:border-burgundy/40"
              >
                {c.companyName}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const client = await db.query.clients.findFirst({ where: eq(clients.id, clientId) });
  if (!client) redirect("/admin/business/templates/new");

  return (
    <div className="mx-auto max-w-3xl">
      <BackLink />
      <h1 className="mt-2 font-serif text-3xl text-ink-900">
        Vaste shift voor {client.companyName}
      </h1>
      <p className="mt-2 text-sm text-ink-500">
        Stel een wekelijks patroon in. De worker maakt elke dag nieuwe shifts
        aan binnen de horizon. Locatie wordt overgenomen uit het klantprofiel.
      </p>
      <div className="mt-6">
        <TemplateForm
          clientId={client.id}
          roles={SHIFT_ROLE_VALUES.map((value) => ({ value, label: formatShiftRole(value) }))}
          segments={segmentEnum.enumValues.map((value) => ({ value, label: formatSegment(value) }))}
          action={createTemplate}
        />
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      href="/admin/business/templates"
      className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
    >
      ← Alle templates
    </Link>
  );
}
