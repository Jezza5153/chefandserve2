/**
 * /admin/business/chefs/bericht — one message to a filtered group of chefs.
 *
 * The move this exists for: someone drops out at 09:40 and you need every sous-chef in
 * Amsterdam to hear about it in one action, not thirty.
 *
 * The screen is deliberately two steps. You filter and SEE the list — names, how many, who
 * cannot be reached — and only then does a send button appear, carrying the group you were
 * shown. If the group changed in between, the domain refuses. A message to the wrong people
 * cannot be recalled, so the confirmation is part of the feature rather than a nicety.
 *
 * Dark-launched: with BULK_MESSAGE_ENABLED unset the page still previews, so the selection
 * can be tried out safely, but sending is refused.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, fieldClass } from "@/components/forms/Fields";
import { vakniveauEnum } from "@/lib/db/schema";
import {
  MAX_ONTVANGERS,
  bulkMessageEnabled,
  chefNaam,
  previewBulkMessage,
  sendBulkMessage,
} from "@/lib/domain/bulk-message";
import { formatChefRole } from "@/lib/labels";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "Bericht aan een groep chefs" };
export const dynamic = "force-dynamic";

type Zoek = { q?: string; city?: string; vakniveau?: string; verzonden?: string; aantal?: string; app?: string; gemist?: string; wie?: string };

function filterUit(sp: Zoek) {
  return {
    ...(sp.q ? { q: sp.q } : {}),
    ...(sp.city ? { city: sp.city } : {}),
    ...(sp.vakniveau ? { vakniveau: sp.vakniveau } : {}),
    limit: MAX_ONTVANGERS + 1,
  };
}

async function versturen(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("chefs", "write");
  const sp: Zoek = {
    q: String(formData.get("q") ?? "") || undefined,
    city: String(formData.get("city") ?? "") || undefined,
    vakniveau: String(formData.get("vakniveau") ?? "") || undefined,
  };
  const res = await sendBulkMessage({
    filter: filterUit(sp),
    onderwerp: String(formData.get("onderwerp") ?? ""),
    bericht: String(formData.get("bericht") ?? ""),
    verwachtAantal: Number(formData.get("verwachtAantal") ?? -1),
    groep: String(formData.get("groep") ?? ""),
    actorUserId: session.user.id,
  });

  if (!res.ok) {
    // Shows the group as it is now, next to the text that is still in the form. A group of nobody or of
    // too many has no form: then the page stays as it is, or that text would be gone.
    const nu = await previewBulkMessage(filterUit(sp));
    if (nu.ontvangers.length > 0 && !nu.teGroot) revalidatePath("/admin/business/chefs/bericht");
    return res.error;
  }

  const terug = new URLSearchParams({ verzonden: "1", aantal: String(res.verstuurd) });
  for (const [k, v] of Object.entries(sp)) if (v) terug.set(k, v);
  if (res.alleenInApp) terug.set("app", String(res.alleenInApp));
  if (res.nietBereikt.length) {
    terug.set("gemist", String(res.nietBereikt.length));
    terug.set("wie", res.nietBereikt.slice(0, 20).join(","));
  }
  redirect(`/admin/business/chefs/bericht?${terug.toString()}`);
}

export default async function GroepsberichtPage({ searchParams }: { searchParams: Promise<Zoek> }) {
  await requirePermission("chefs", "write");
  const sp = await searchParams;
  const heeftFilter = Boolean(sp.q || sp.city || sp.vakniveau);
  const voorbeeld = heeftFilter ? await previewBulkMessage(filterUit(sp)) : null;
  const aanstaan = bulkMessageEnabled();
  const gemistIds = (sp.wie ?? "").split(",").filter((id) => /^[0-9a-f-]{36}$/.test(id)).slice(0, 20);
  const gemisteNamen = (await Promise.all(gemistIds.map(chefNaam))).filter(Boolean);

  return (
    <div className="mx-auto max-w-3xl">
      <header>
        <h1 className="font-serif text-2xl text-ink-900">Bericht aan een groep chefs</h1>
        <p className="mt-1 text-sm text-ink-600">
          Filter de groep, kijk wie het krijgt, en verstuur dan pas. Je ziet altijd eerst de namen — een verstuurd
          bericht kun je niet terughalen.
        </p>
      </header>

      {sp.verzonden ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50/60 px-4 py-2.5 text-sm text-emerald-900">
          ✓ Verstuurd naar {sp.aantal} {Number(sp.aantal) === 1 ? "chef" : "chefs"}.
        </p>
      ) : null}
      {Number(sp.gemist) > 0 || Number(sp.app) > 0 ? (
        <p role="alert" className="mt-2 rounded-lg border border-amber-300 bg-amber-50/60 px-4 py-2.5 text-sm text-amber-900">
          Niet elke mail is verstuurd.
          {Number(sp.gemist) > 0 ? ` ${sp.gemist} ${Number(sp.gemist) === 1 ? "chef kreeg" : "chefs kregen"} niets.` : null}
          {Number(sp.app) > 0 ? ` ${sp.app} ${Number(sp.app) === 1 ? "chef ziet" : "chefs zien"} het bericht alleen in de app.` : null}
          {gemisteNamen.length > 0
            ? ` Niets gekregen: ${gemisteNamen.join(", ")}${Number(sp.gemist) > gemisteNamen.length ? " en anderen" : ""}. Bel hen als het haast heeft.`
            : null}
        </p>
      ) : null}
      {!aanstaan ? (
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50/60 px-4 py-2.5 text-sm text-amber-900">
          Groepsberichten staan nog uit. Je kunt hier wel zien wie het bericht zou krijgen, maar nog niets versturen.
        </p>
      ) : null}

      {/* Stap 1 — de groep */}
      <form method="get" className="mt-8 flex flex-wrap items-end gap-3 rounded-lg border border-ink-200 bg-white p-4">
        <label className="flex flex-col gap-1">
          <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Zoekterm</span>
          <input name="q" defaultValue={sp.q ?? ""} placeholder="naam, specialisme…" className="rounded border border-ink-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Plaats</span>
          <input name="city" defaultValue={sp.city ?? ""} placeholder="Amsterdam" className="rounded border border-ink-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Vakniveau</span>
          <select name="vakniveau" defaultValue={sp.vakniveau ?? ""} className="rounded border border-ink-300 px-2 py-1.5 text-sm">
            <option value="">alle</option>
            {vakniveauEnum.enumValues.map((n) => (
              <option key={n} value={n}>{formatChefRole(n)}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded-full border border-ink-300 px-4 py-2 font-ui text-[11px] uppercase tracking-[0.15em] text-ink-700 hover:bg-bg-gray">
          Toon de groep
        </button>
      </form>

      {/* Stap 2 — wie het krijgt */}
      {voorbeeld ? (
        voorbeeld.teGroot ? (
          <p className="mt-6 rounded-lg border border-red-300 bg-red-50/60 px-4 py-3 text-sm text-red-900">
            Deze selectie raakt meer dan {MAX_ONTVANGERS} chefs. Maak hem kleiner — een groep van deze omvang is
            vrijwel altijd een filter die niet doet wat je denkt.
          </p>
        ) : voorbeeld.ontvangers.length === 0 ? (
          <p className="mt-6 rounded-lg border border-ink-200 bg-white px-4 py-3 text-sm text-ink-600">
            Deze selectie levert niemand op.
          </p>
        ) : (
          <>
            <section className="mt-6 rounded-lg border border-ink-200 bg-white p-4">
              <h2 className="font-serif text-lg text-ink-900">
                {voorbeeld.ontvangers.length} {voorbeeld.ontvangers.length === 1 ? "chef krijgt" : "chefs krijgen"} dit bericht
              </h2>
              <p className="mt-1 text-sm text-ink-600">{voorbeeld.ontvangers.map((o) => o.naam).join(" · ")}</p>
              {voorbeeld.onbereikbaar.length > 0 ? (
                <p className="mt-2 text-sm text-amber-800">
                  {voorbeeld.onbereikbaar.length} chef(s) vallen erbuiten: geen e-mailadres en geen portaalaccount —{" "}
                  {voorbeeld.onbereikbaar.map((o) => o.naam).join(", ")}.
                </p>
              ) : null}
            </section>

            {/* Stap 3 — het bericht */}
            <AnswerForm action={versturen} className="mt-6 space-y-4 rounded-lg border border-ink-200 bg-white p-4">
              <input type="hidden" name="q" value={sp.q ?? ""} />
              <input type="hidden" name="city" value={sp.city ?? ""} />
              <input type="hidden" name="vakniveau" value={sp.vakniveau ?? ""} />
              {/* De groep die je op dit scherm zag; de domeinlaag weigert als er intussen iemand anders in zit. */}
              <input type="hidden" name="verwachtAantal" value={voorbeeld.ontvangers.length} />
              <input type="hidden" name="groep" value={voorbeeld.groep} />

              <label className="flex flex-col gap-1">
                <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Onderwerp</span>
                <input name="onderwerp" required placeholder="Wie kan vanavond 17:00 in Amsterdam?" className={fieldClass} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Bericht</span>
                <textarea name="bericht" required rows={5} placeholder="Schrijf hier wat je wilt vragen of melden." className={fieldClass} />
              </label>

              <button
                type="submit"
                disabled={!aanstaan}
                className={btnClass}
              >
                Versturen naar {voorbeeld.ontvangers.length} {voorbeeld.ontvangers.length === 1 ? "chef" : "chefs"}
              </button>
              <p className="text-xs text-ink-500">
                Iedereen krijgt hetzelfde bericht, per e-mail en in het portaal. Wat je verstuurt wordt vastgelegd in de
                audit-log.
              </p>
            </AnswerForm>
          </>
        )
      ) : (
        <p className="mt-6 text-sm text-ink-500">Kies eerst een filter om te zien wie het bericht zou krijgen.</p>
      )}
    </div>
  );
}
