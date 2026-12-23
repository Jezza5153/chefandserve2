"use server";

/** The buttons of "Notities" and "Afspraken van kantoor", on the page of a chef, of a client and "Wat ik weet". */
import { revalidatePath } from "next/cache";

import { addDossierNote, removeDossierNote, type About } from "@/lib/domain/dossier-notes";
import { listFacts, previewFact, RULE_TEXT, saveFact, withdrawFact, type FactEffect } from "@/lib/domain/facts";

import { FACT_PAGES, field, readFirst, whoPresses, type FactPage } from "./fact-words";

/** The page a form stands on, and whose page it is. */
function pageOf(data: FormData): { page: FactPage; id: string; path: string } {
  const typed = field(data, "page");
  const page: FactPage = typed === "client" || typed === "mine" ? typed : "chef";
  const id = field(data, "id");
  return { page, id, path: FACT_PAGES[page].path(id) };
}

const aboutOf = (page: FactPage, id: string): About => (page === "client" ? { clientId: id } : { chefId: id });

export async function addNote(_previous: string | null, data: FormData): Promise<string | null> {
  const { page, id, path } = pageOf(data);
  const { by, refused } = await whoPresses(page);
  if (refused) return refused;
  const res = await addDossierNote({ ...aboutOf(page, id), body: field(data, "body"), notedOn: field(data, "notedOn") || null }, by);
  if (!res.ok) return res.error;
  revalidatePath(path);
  return null;
}

export async function removeNote(_previous: string | null, data: FormData): Promise<string | null> {
  const { page, id, path } = pageOf(data);
  const { by, refused } = await whoPresses(page);
  if (refused) return refused;
  const res = await removeDossierNote({ ...aboutOf(page, id), id: field(data, "note") }, by);
  revalidatePath(path);
  return res.ok ? null : res.error;
}

/**
 * A new line, or with `fact` other words, another effect or another last day for one that stands. Whom
 * that one is about does not come from the form.
 */
export async function saveOfficeFact(previous: string | null, data: FormData): Promise<string | null> {
  const { page, id, path } = pageOf(data);
  const { by, refused } = await whoPresses(page);
  if (refused) return refused;

  const changes = field(data, "fact");
  const old = changes ? (await listFacts({ withEnded: true }, by)).find((fact) => fact.id === changes) : undefined;
  if (changes && !old?.mayChange) return "Dit staat er niet (meer). Laad de pagina opnieuw.";
  const typed = field(data, "effect");
  const effect = Object.hasOwn(RULE_TEXT, typed) ? (typed as FactEffect) : null;
  if (!old && !effect && typed !== "fact") return "Kies eerst wat er geldt.";
  const input = {
    chefId: old ? old.chef?.id : page === "chef" ? id : field(data, "other"),
    clientId: old ? old.client?.id : page === "client" ? id : field(data, "other"),
    effect: old?.kind === "rule" ? (effect ?? old.effect) : effect,
    text: field(data, "text"),
    until: field(data, "until"),
  };

  const preview = await previewFact(input, by);
  if (!preview.ok) return preview.error;
  const first = readFirst(preview, old ? "Bewaar" : "Leg vast", old);
  if (first && previous !== first) return first;

  const saved = await saveFact(input, by, old?.id);
  if (!saved.ok) return saved.error;
  revalidatePath(path);
  if (!saved.known || old) return null;
  return saved.kind === "rule" && !effect ? "Dit staat er al, als vaste regel." : "Dit stond er al. De termijn begint opnieuw.";
}

export async function withdrawOfficeFact(_previous: string | null, data: FormData): Promise<string | null> {
  const { page, path } = pageOf(data);
  const { by, refused } = await whoPresses(page);
  if (refused) return refused;
  const res = await withdrawFact({ id: field(data, "fact") }, by);
  revalidatePath(path);
  return res.ok ? null : res.error;
}
