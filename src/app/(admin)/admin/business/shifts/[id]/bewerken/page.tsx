import { and, asc, desc, eq, inArray } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, Checkbox, Input, Textarea } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { SHIFT_CHANGE_TOPICS } from "@/lib/client-shift-labels";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, clientShiftChangeRequests, placements, shifts } from "@/lib/db/schema";
import { isImpersonating } from "@/lib/domain/impersonation";
import { checkPlacement } from "@/lib/domain/placement-guard";
import { changesFromLog, changesInWords } from "@/lib/domain/shift-changes";
import { newsInWords } from "@/lib/domain/shift-news";
import { clientDefaults, contactOnShift } from "@/lib/domain/shift-defaults";
import {
  aboutTheChange,
  CONTACT_CHANGED,
  contactChangedIn,
  updateShift,
  whyNotAskAgain,
  type ChefChoice,
} from "@/lib/domain/shifts";
import { formatDutchRange } from "@/lib/dutch-time";
import { goTo } from "@/lib/go-to";
import { formatShiftRole } from "@/lib/labels";
import { requirePermission } from "@/lib/permissions";
import { answerUrl, shownAnswer, type Answer } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

import { AnswerNote } from "../../../AnswerNote";
import { peopleOnShift } from "../../_components/people-on-shift";
import { readShiftForm } from "../../_components/read-shift-form";
import { Field, ShiftFields } from "../../_components/ShiftFields";
import { readTypedContact, sameContact } from "../../_components/typed-contact";
import { newsFrom, withNews } from "../shift-page-answers";

export const metadata = { title: "Dienst wijzigen" };

const ANSWERS = {
  saved: { tone: "done", text: "De dienst is gewijzigd." },
  "saved-for-client": { tone: "done", text: "De dienst is gewijzigd en het verzoek van de klant is akkoord." },
  agreed: { tone: "done", text: "Het verzoek van de klant is akkoord. Aan de dienst zelf is niets gewijzigd." },
  same: { tone: "attention", text: "Er is niets gewijzigd: alles stond al zo." },
} as const satisfies Record<string, Answer>;

const CHOICE = "chef:";

type Person = {
  id: string;
  chefId: string;
  name: string;
  phone: string | null;
  status: string;
  again: boolean;
  mailedAt: Date | null;
};

export default async function EditShiftPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string; told?: string; missed?: string; verzoek?: string }>;
}) {
  await requirePermission("shifts", "write");
  const { id } = await params;
  const sp = await searchParams;
  const [row] = await db
    .select({ shift: shifts, company: clients.companyName })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, id));
  if (!row) notFound();
  const { shift, company } = row;
  const contact = contactOnShift(shift, (await clientDefaults(shift.clientId))!.contact);

  const onShift: Person[] = (
    await db
      .select({
        id: placements.id,
        chefId: placements.chefId,
        name: chefs.fullName,
        phone: chefs.phone,
        status: placements.status,
        changedFrom: placements.changedFrom,
        mailedAt: placements.clientConfirmationSentAt,
      })
      .from(placements)
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .where(and(eq(placements.shiftId, id), inArray(placements.status, ["proposed", "accepted", "confirmed"])))
      .orderBy(asc(chefs.fullName), asc(placements.id))
  ).map(({ changedFrom, ...p }) => ({ ...p, again: changedFrom !== null }));
  const saidYes = onShift.filter((p) => p.status !== "proposed");
  const asked = onShift.filter((p) => p.status === "proposed");

  const requests = await db
    .select()
    .from(clientShiftChangeRequests)
    .where(
      and(
        eq(clientShiftChangeRequests.shiftId, id),
        eq(clientShiftChangeRequests.kind, "change"),
        inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
      ),
    )
    .orderBy(asc(clientShiftChangeRequests.createdAt), asc(clientShiftChangeRequests.id));
  const request = requests.find((r) => r.id === sp.verzoek) ?? null;
  const requestId = request?.id ?? null;
  const choiceOnPage = saidYes.map((p) => p.name);

  async function save(_previous: string | null, formData: FormData): Promise<string | null> {
    "use server";
    const session = await requirePermission("shifts", "write");
    if (await isImpersonating()) {
      return "Er is niets opgeslagen: dit kan niet terwijl je met iemand meekijkt. Stop daar eerst mee.";
    }
    const [was] = await db.select().from(shifts).where(eq(shifts.id, id));
    const seenAt = new Date(String(formData.get("seenAt")));
    if (!was || isNaN(seenAt.getTime())) return "Er is niets opgeslagen. Open deze dienst opnieuw en probeer het nog een keer.";
    const typed = typedFields(formData);
    const typedContact = readTypedContact(typed, contact);
    const read = readShiftForm(typed, was);
    if (!read.ok) return read.error;

    const choices = [...formData].filter(([field]) => field.startsWith(CHOICE));
    const result = await updateShift({
      shiftId: id,
      actorUserId: session.user.id,
      seenAt,
      set: read.fields,
      // As it stood there: then nobody chose it, also when the client has another contact by now.
      onsiteContact: sameContact(typedContact, contact) ? undefined : typedContact,
      chefs: Object.fromEntries(choices.map(([field, choice]) => [field.slice(CHOICE.length), choice as ChefChoice])),
      reason: typed.text("reason"),
      requestId,
      decisionNotes: typed.text("decisionNotes"),
    });
    if (!result.ok) {
      const justNow = result.choiceFor?.some((name) => !choiceOnPage.includes(name));
      return justNow ? `${result.error} Dat ja kwam net binnen: open deze pagina opnieuw om te kiezen.` : result.error;
    }
    const saved = result.changed.length > 0 || result.contactChanged;
    const code = requestId ? (saved ? "saved-for-client" : "agreed") : saved ? "saved" : "same";
    goTo(withNews(answerUrl(`/admin/business/shifts/${id}/bewerken`, ANSWERS, code), result.news));
  }

  const answer = shownAnswer(ANSWERS, sp);
  const news = newsFrom(sp, await peopleOnShift(id));
  const { changed: saved, contactChanged } = sp.ok?.startsWith("saved")
    ? await lastChange(id)
    : { changed: [], contactChanged: false };
  const remarks = await remarksAfter(id, saved, onShift);
  const closed = shift.status === "cancelled" || shift.status === "completed";
  const cannotAsk = whyNotAskAgain(shift.startsAt);

  return (
    <div className="mx-auto max-w-3xl">
      <Link
        href={`/admin/business/shifts/${id}`}
        className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
      >
        ← Terug naar de dienst
      </Link>
      <h1 className="mt-6 font-serif text-3xl text-ink-900 md:text-4xl">Dienst wijzigen</h1>
      <p className="mt-2 text-sm text-ink-700">
        {formatShiftRole(shift.roleNeeded)} bij {company}, {formatDutchRange(shift.startsAt, shift.endsAt)}
      </p>

      <AnswerNote
        answer={answer && news.notTold.length > 0 ? { ...answer, tone: "attention" } : answer}
        more={newsInWords(news)}
      />
      {saved.length > 0 || contactChanged ? (
        <AfterSaving changed={saved} contactChanged={contactChanged} onShift={onShift} remarks={remarks} />
      ) : null}
      {sp.verzoek && !request && !closed ? (
        <p className="mt-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-ink-900">
          Dit verzoek van de klant is al behandeld of bestaat niet meer. Wat je hieronder opslaat, is geen antwoord aan de klant.
        </p>
      ) : null}

      {request ? (
        <section className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm text-ink-900">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Verzoek van de klant</h2>
          <p className="mt-2 whitespace-pre-line">{request.reason}</p>
          <p className="mt-1 text-xs text-ink-700">Onderwerp: {topicOf(request.proposedChange)}</p>
          <p className="mt-3 text-xs text-ink-700">
            {closed
              ? "Bel de klant en wijs het verzoek af in de inbox."
              : "Pas de dienst hieronder aan. Met opslaan geef je akkoord, en de klant leest wat er is gewijzigd."}
          </p>
        </section>
      ) : (
        requests.map((r) => (
          <p key={r.id} className="mt-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-ink-900">
            De klant vraagt om een wijziging: {r.reason}{" "}
            <Link href={`?verzoek=${r.id}`} className="font-medium text-burgundy underline underline-offset-2">
              Behandel dit verzoek
            </Link>
          </p>
        ))
      )}

      {closed ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-white px-4 py-3 text-sm text-ink-700">
          Deze dienst is {shift.status === "cancelled" ? "geannuleerd" : "afgerond"} en kan niet meer worden gewijzigd.
        </p>
      ) : (
        // The key: a page that is drawn again after somebody saved must not keep the old fields next to the new `seenAt`.
        <AnswerForm
          key={shift.updatedAt.toISOString()}
          action={save}
          className="mt-6 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
        >
          <input type="hidden" name="seenAt" value={shift.updatedAt.toISOString()} />
          {shift.startsAt <= new Date() ? (
            <p className="text-sm text-ink-700 md:col-span-2">
              Deze dienst is al begonnen. Tijd, adres, rol en tarief staan vast, de rest kun je nog wijzigen.
            </p>
          ) : null}
          <ShiftFields
            shift={shift}
            contact={contact}
            ratesHint="Een chef met een eigen tarief houdt dat. Het tarief van de klant geldt voor alle uren van deze dienst, ook als er al een chef is bevestigd voor een ander tarief. Stem dat dus eerst met de klant af."
          />

          {saidYes.length > 0 ? (
            <section className="rounded-lg border border-ink-200 p-4 text-sm text-ink-700 md:col-span-2">
              <h2 className="font-serif text-lg text-ink-900">Deze chefs zeiden ja op de dienst van nu</h2>
              <p className="mt-1">
                Wijzig je de tijd, het adres, de rol, of wordt het tarief lager? Kies dan per chef wat er gebeurt. Zonder
                keuze wordt er niets opgeslagen.
              </p>
              {cannotAsk ? <p className="mt-1">Opnieuw vragen via het portaal kan nu niet: {cannotAsk}. Bel eerst.</p> : null}
              {saidYes.map((p) => (
                <YesChoice key={p.id} chef={p} canAsk={!cannotAsk} />
              ))}
              <div className="mt-4">
                <Field
                  label="Reden om toch door te gaan"
                  hint="Alleen nodig als er op de nieuwe tijd iets in de weg staat bij een chef. Minstens 10 letters."
                >
                  <Input name="reason" maxLength={500} />
                </Field>
              </div>
            </section>
          ) : null}
          {asked.length > 0 ? (
            <p className="text-sm text-ink-700 md:col-span-2">
              Nog geen antwoord van {asked.map((p) => p.name).join(", ")}. Verandert er iets aan wat we vroegen, dan is dat een
              nieuw voorstel. Een antwoord op het oude telt niet.
            </p>
          ) : null}
          {request ? (
            <div className="md:col-span-2">
              <Field
                label="Toelichting voor de klant"
                hint="De klant leest dit in het antwoord op het verzoek. Verplicht als tijd, adres, rol en aantal personen blijven zoals ze zijn."
              >
                <Textarea name="decisionNotes" rows={2} maxLength={1000} />
              </Field>
            </div>
          ) : null}
          <div className="flex justify-end md:col-span-2">
            <SubmitButton className={btnClass}>{request ? "Opslaan en akkoord geven" : "Wijziging opslaan"}</SubmitButton>
          </div>
        </AnswerForm>
      )}
    </div>
  );
}

function YesChoice({ chef, canAsk }: { chef: Person; canAsk: boolean }) {
  const name = `${CHOICE}${chef.id}`;
  const spoken = `Ik heb ${chef.name} gesproken en die is akkoord met de wijziging`;
  return (
    <fieldset className="mt-4 border-t border-ink-200 pt-3">
      <legend className="float-left w-full font-medium text-ink-900">
        {chef.name}, {chef.status === "confirmed" ? "bevestigd" : "zei ja, nog niet bevestigd"}
        {chef.phone ? (
          <>
            {" · "}
            <a href={`tel:${chef.phone.replace(/[^+\d]/g, "")}`} className="text-burgundy underline underline-offset-2">
              {chef.phone}
            </a>
          </>
        ) : null}
      </legend>
      {canAsk ? (
        <>
          <Radio name={name} value="ask_again" label={`Vraag ${chef.name} opnieuw. Tot er een ja is, staat de chef niet vast`} />
          <Radio name={name} value="agreed" label={spoken} />
        </>
      ) : (
        <div className="clear-both [&>label]:min-h-11">
          <Checkbox name={name} value="agreed" label={spoken} />
        </div>
      )}
    </fieldset>
  );
}

const Radio = ({ label, ...props }: { name: string; value: ChefChoice; label: string }) => (
  <label className="clear-both flex min-h-11 items-center gap-2">
    <input type="radio" {...props} className="h-4 w-4 border-ink-300 text-burgundy focus:ring-burgundy" />
    {label}
  </label>
);

/** What was saved just now, and what only a person can finish. */
function AfterSaving({
  changed,
  contactChanged,
  onShift,
  remarks,
}: {
  changed: Changed;
  contactChanged: boolean;
  onShift: Person[];
  remarks: string[];
}) {
  const names = (list: Person[]) => list.map((p) => p.name).join(", ");
  const has = (...fields: string[]) => changed.some((c) => fields.includes(c.field));
  const waiting = onShift.filter((p) => p.status === "proposed" && p.again);
  const oldMail = onShift.filter((p) => p.status === "confirmed" && !p.mailedAt);
  const todo = [
    waiting.length > 0 && `We wachten op antwoord van ${names(waiting)}.`,
    has("clientRateCents") && "Het tarief van de klant is gewijzigd. Dat staat niet in een bericht: vertel het de klant zelf.",
    oldMail.length > 0 &&
      has("startsAt", "endsAt", "location", "city", "roleNeeded") &&
      `De bevestiging aan de klant over ${names(oldMail)} gaat nog over de oude dienst. Stuur hem opnieuw op de pagina van de dienst.`,
  ].filter((line): line is string => Boolean(line));
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-ink-700">
      {[...changesInWords(changed), ...(contactChanged ? [CONTACT_CHANGED] : []), ...todo, ...remarks].map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

type Changed = ReturnType<typeof changesFromLog>;

async function lastChange(shiftId: string): Promise<{ changed: Changed; contactChanged: boolean }> {
  const [row] = await db
    .select({ before: auditLog.before, after: auditLog.after })
    .from(auditLog)
    .where(
      and(eq(auditLog.action, "shifts.updated"), eq(auditLog.resource, "shifts"), eq(auditLog.resourceId, shiftId)),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return row ? { changed: changesFromLog(row), contactChanged: contactChangedIn(row) } : { changed: [], contactChanged: false };
}

/** What the office should know about the chefs at the new time or in the new role, such as too little rest. */
async function remarksAfter(shiftId: string, changed: Changed, onShift: Person[]) {
  const about: string[] = changed.map((c) => c.field);
  if (!["startsAt", "endsAt", "roleNeeded"].some((field) => about.includes(field))) return [];
  const found = await checkPlacement(db, shiftId, onShift.map((p) => p.chefId));
  return onShift.flatMap((p) =>
    aboutTheChange(found.get(p.chefId) ?? [])
      .filter((f) => f.kind !== "level" || about.includes("roleNeeded"))
      .map((f) => `Let op, ${p.name}: ${f.label}.`),
  );
}

function topicOf(asked: unknown): string {
  const topic = (asked as { topic?: string } | null)?.topic ?? "other";
  return SHIFT_CHANGE_TOPICS[topic] ?? SHIFT_CHANGE_TOPICS.other!;
}
