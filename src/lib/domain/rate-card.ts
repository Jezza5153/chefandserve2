/**
 * The rate card: what a role SHOULD cost the klant and earn the chef.
 *
 * Until now nothing in this system knew that. Every shift's two rates were typed by hand
 * with no prefill and no norm to check against, so a slip of €34 where €43 was meant went
 * straight off the margin and showed up nowhere — there was no expected value to deviate
 * from. That silence also leaves €0 rates possible, which then propagate into invoice
 * lines and payroll as real amounts.
 *
 * Stored in `business_settings` under one key, so this needs no migration and no new
 * table: the card is a handful of numbers that change a few times a year, not a
 * transactional record. It is a NORM, never a constraint — the owner overrides per shift
 * whenever a klant has its own deal, and an override is never blocked, only remarked on.
 *
 * The stored rates are the plain hourly rates. Surcharges (night, weekend, spoed) are a
 * separate layer on top and deliberately not folded in here; folding them in is exactly
 * how the old rate became unexplainable.
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";
import type { vakniveauEnum } from "@/lib/db/schema";
import { saveSettingsForm, type FormSaved, type FormValues } from "@/lib/settings-form";
import { typedFields } from "@/lib/typed-fields";

export const RATE_CARD_KEY = "rate_card";

export type Vakniveau = (typeof vakniveauEnum)["enumValues"][number];

export type TariefNorm = {
  /** What we charge the klant, per hour, in cents. */
  klantCents: number;
  /** What the chef earns, per hour, in cents. */
  chefCents: number;
};

export type Tariefkaart = Partial<Record<Vakniveau, TariefNorm>>;

/** How far a rate may sit from the norm before we say something. */
const AFWIJKING_DREMPEL = 0.15;

/** The card in a stored value, without what cannot be used. */
function leesKaart(value: unknown): Tariefkaart {
  if (!value || typeof value !== "object") return {};
  const uit: Tariefkaart = {};
  for (const [rol, waarde] of Object.entries(value)) {
    if (!waarde || typeof waarde !== "object") continue;
    const w = waarde as { klantCents?: unknown; chefCents?: unknown };
    const klantCents = Number(w.klantCents);
    const chefCents = Number(w.chefCents);
    // A half-filled entry is worse than no entry: it would prefill one side and leave the
    // other at zero, which reads as "this role is free".
    if (!Number.isFinite(klantCents) || !Number.isFinite(chefCents)) continue;
    if (klantCents <= 0 || chefCents <= 0) continue;
    uit[rol as Vakniveau] = { klantCents: Math.round(klantCents), chefCents: Math.round(chefCents) };
  }
  return uit;
}

export async function getTariefkaart(): Promise<Tariefkaart> {
  const [row] = (await db
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, RATE_CARD_KEY))
    .limit(1)) as { value: unknown }[];
  return leesKaart(row?.value);
}

/** Rates to save. Null takes a role off the card; a role that is not in it stays as it is. */
export type TariefWijziging = Partial<Record<Vakniveau, TariefNorm | null>>;

/** One value per amount, under the name of its field on the page. */
const alsVelden = (kaart: TariefWijziging, rollen: Vakniveau[]): FormValues =>
  Object.fromEntries(
    rollen.flatMap((rol) => [
      [`${rol}_klant`, kaart[rol]?.klantCents ?? null],
      [`${rol}_chef`, kaart[rol]?.chefCents ?? null],
    ]),
  );

/**
 * Saves only what differs from `opened`, the card as the page showed it: every amount on its own, so two
 * people can each change one side of a role. Without `opened` these rates are simply written.
 */
export async function setTariefkaart(
  kaart: TariefWijziging,
  userId: string,
  opened?: Tariefkaart,
): Promise<FormSaved> {
  const rollen = Object.keys(kaart) as Vakniveau[];
  return saveSettingsForm({
    key: RATE_CARD_KEY,
    action: "business_settings.rate_card_updated",
    userId,
    typed: alsVelden(kaart, rollen),
    opened: opened && alsVelden(opened, rollen),
    read: (stored) => alsVelden(leesKaart(stored), rollen),
    write: (stored, changes) => {
      const next = { ...stored };
      for (const rol of rollen) {
        const [klant, chef] = [`${rol}_klant`, `${rol}_chef`];
        if (!(klant in changes) && !(chef in changes)) continue;
        if (kaart[rol] === null) delete next[rol];
        else {
          next[rol] = {
            ...(stored[rol] as object | undefined),
            ...(klant in changes ? { klantCents: changes[klant] } : {}),
            ...(chef in changes ? { chefCents: changes[chef] } : {}),
          };
        }
      }
      return next;
    },
  });
}

/**
 * The card as typed on the page: `<rol>_klant` and `<rol>_chef`. Both or neither: one side alone would
 * leave half of a shift without a rate. Both empty is null, and a role that is not on the form is left
 * out. `naam` is what the screen calls a role.
 */
export function leesTariefkaart(
  form: FormData,
  rollen: readonly Vakniveau[],
  naam: (rol: Vakniveau) => string,
): { kaart: TariefWijziging; error: null } | { kaart: null; error: string } {
  const typed = typedFields(form);
  const kaart: TariefWijziging = {};
  for (const rol of rollen) {
    if (!form.has(`${rol}_klant`) && !form.has(`${rol}_chef`)) continue;
    const klantCents = typed.rate(`${rol}_klant`, `${naam(rol)}, klant per uur`);
    const chefCents = typed.rate(`${rol}_chef`, `${naam(rol)}, chef per uur`);
    kaart[rol] = klantCents !== null && chefCents !== null ? { klantCents, chefCents } : null;
    const [klant, chef] = [typed.text(`${rol}_klant`), typed.text(`${rol}_chef`)];
    if (klant && !chef) typed.refuse(`${naam(rol)}, chef per uur`, "vul dit ook in, of maak allebei leeg.");
    if (chef && !klant) typed.refuse(`${naam(rol)}, klant per uur`, "vul dit ook in, of maak allebei leeg.");
  }
  const error = typed.problem();
  return error ? { kaart: null, error } : { kaart, error: null };
}

/** The norm for one role, or null when the card says nothing about it. */
export async function getNormVoor(rol: Vakniveau): Promise<TariefNorm | null> {
  const kaart = await getTariefkaart();
  return kaart[rol] ?? null;
}

export type TariefOordeel = {
  /** Nothing to say — either on the norm, or no norm exists for this role. */
  ok: boolean;
  /** Dutch sentence for the operator, or null when ok. */
  opmerking: string | null;
  norm: TariefNorm | null;
};

const euro = (c: number) => `€ ${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Compare entered rates against the norm. NEVER blocks — a deviation is usually a real
 * deal, and the one time it is a typo the operator still wants to be the one who decides.
 */
export function beoordeelTarief(
  ingevoerd: { klantCents: number | null; chefCents: number | null },
  norm: TariefNorm | null,
): TariefOordeel {
  if (!norm) return { ok: true, opmerking: null, norm: null };

  const opmerkingen: string[] = [];
  const kijk = (label: string, waarde: number | null, normWaarde: number) => {
    if (waarde == null) return;
    if (waarde <= 0) {
      opmerkingen.push(`${label} staat op € 0,00 — de norm is ${euro(normWaarde)}`);
      return;
    }
    const afwijking = (waarde - normWaarde) / normWaarde;
    if (Math.abs(afwijking) < AFWIJKING_DREMPEL) return;
    const richting = afwijking > 0 ? "hoger" : "lager";
    opmerkingen.push(
      `${label} ${euro(waarde)} is ${Math.round(Math.abs(afwijking) * 100)}% ${richting} dan de norm ${euro(normWaarde)}`,
    );
  };
  kijk("klanttarief", ingevoerd.klantCents, norm.klantCents);
  kijk("cheftarief", ingevoerd.chefCents, norm.chefCents);

  if (opmerkingen.length === 0) return { ok: true, opmerking: null, norm };
  return {
    ok: false,
    opmerking: `${opmerkingen.join(" en ")}. Klopt dat? Je kunt gewoon doorgaan — dit is een norm, geen regel.`,
    norm,
  };
}

/** The margin a norm implies, as a percentage of the klant rate. */
export function normMarge(norm: TariefNorm): number | null {
  if (norm.klantCents <= 0) return null;
  return Math.round(((norm.klantCents - norm.chefCents) / norm.klantCents) * 100);
}
