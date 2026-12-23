import { asc, isNull } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SHIFT_ANSWERS } from "../../answers";
import { readShiftForm } from "../_components/read-shift-form";
import { Field, ShiftFields } from "../_components/ShiftFields";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { Select } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import { clients } from "@/lib/db/schema";
import { createShift as createShiftDomain } from "@/lib/domain/shifts";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { answerUrl } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

export const metadata = { title: "Nieuwe shift" };

/** Comes back here with the new client chosen. */
const NEW_CLIENT = "/admin/business/clients/new?terug=dienst";

export default async function NewShiftPage({
  searchParams,
}: {
  searchParams: Promise<{ clientId?: string }>;
}) {
  const session = await requirePermission("shifts", "write");
  const mayAddClient = await hasPermission(session, "clients", "write");
  const params = await searchParams;

  const clientList = await db
    .select({
      id: clients.id,
      companyName: clients.companyName,
    })
    .from(clients)
    .where(isNull(clients.deletedAt))
    .orderBy(asc(clients.companyName));

  async function createShift(_previous: string | null, formData: FormData): Promise<string | null> {
    "use server";
    const session = await requirePermission("shifts", "write");
    const typed = typedFields(formData);
    const clientId = typed.required("clientId", "Klant");
    const read = readShiftForm(typed);
    if (!read.ok) return read.error;

    const result = await createShiftDomain({ clientId, ...read.fields, createdBy: session.user.id });
    if (!result.ok) return result.error;

    redirect(answerUrl(`/admin/business/shifts/${result.shiftId}`, SHIFT_ANSWERS, "created"));
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link
          href="/admin/business/shifts"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Shifts
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Nieuwe shift
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        Plan een shift
      </h1>
      <p className="mt-3 text-sm text-ink-700">
        Vul de shift-details in. Na opslaan kun je chefs matchen via de
        "Match chefs" knop op de detail-pagina.
      </p>

      {clientList.length === 0 && (
        <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          Er zijn nog geen klanten.{" "}
          {mayAddClient ? (
            <Link href={NEW_CLIENT} className="underline">
              Voeg een klant toe
            </Link>
          ) : (
            "Vraag een collega die klanten mag toevoegen"
          )}
          .
        </div>
      )}

      <AnswerForm
        action={createShift}
        className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
      >
        <div className="md:col-span-2">
          <Field label="Klant">
            <Select name="clientId" required defaultValue={params.clientId ?? ""}>
              <option value="">— Kies klant —</option>
              {clientList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.companyName}
                </option>
              ))}
            </Select>
          </Field>
          {mayAddClient ? (
            <p className="mt-1 text-xs text-ink-500">
              Staat de klant er niet bij?{" "}
              <Link href={NEW_CLIENT} className="text-burgundy underline-offset-4 hover:underline">
                Nieuwe klant
              </Link>
              . Doe dit eerst: wat je hieronder invult, blijft dan niet staan.
            </p>
          ) : null}
        </div>
        <ShiftFields ratesHint="Laat je een tarief leeg, dan vullen we het standaardtarief van deze rol in, als dat er is." />
        <div className="md:col-span-2 flex justify-end">
          <button
            type="submit"
            className="min-h-11 rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
          >
            Shift opslaan
          </button>
        </div>
      </AnswerForm>
    </div>
  );
}
