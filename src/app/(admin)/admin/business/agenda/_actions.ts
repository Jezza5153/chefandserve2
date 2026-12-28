"use server";

/**
 * What the office does with its own items on the agenda, the same as the assistant can (agenda.update). The
 * functions in agenda-events.ts change one row in one statement and write the log.
 */

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import type { AGENDA_ANSWERS } from "../answers";
import { readTypedTime } from "../typed-time";
import { requirePermission } from "@/lib/permissions";
import { recordAuditFromRequest } from "@/lib/audit";
import {
  createAgendaEvent,
  moveAgendaEvent,
  setAgendaEventStatus,
  setChecklistItem,
  parseChecklist,
  isAgendaEventKind,
} from "@/lib/domain/agenda-events";

const AGENDA = "/admin/business/agenda";

/** Preserve the active lens/view when redirecting back so the flash lands in context. */
function backTo(formData: FormData, done: keyof typeof AGENDA_ANSWERS): string {
  const params = new URLSearchParams();
  const view = String(formData.get("view") ?? "").trim();
  const client = String(formData.get("lensClient") ?? "").trim();
  const chef = String(formData.get("lensChef") ?? "").trim();
  if (view) params.set("view", view);
  if (client) params.set("client", client);
  if (chef) params.set("chef", chef);
  params.set("done", done);
  return AGENDA + "?" + params.toString();
}

/** The two times of a form, or what is wrong with them. */
function readWhen(formData: FormData): { startsAt: Date; endsAt: Date | null } | string {
  const starts = readTypedTime("Wanneer", String(formData.get("startsAt") ?? ""));
  if (!starts.at) return starts.error;
  const endsRaw = String(formData.get("endsAt") ?? "");
  const ends = endsRaw ? readTypedTime("Tot", endsRaw) : null;
  if (ends && !ends.at) return ends.error;
  if (ends?.at && ends.at <= starts.at) return "Tot: kies een tijd na het begin, of laat dit veld leeg.";
  return { startsAt: starts.at, endsAt: ends?.at ?? null };
}

/** Create a manual agenda event (intake call / follow-up / onboarding task / …). */
export async function createAgendaEventAction(_previous: string | null, formData: FormData): Promise<string | null> {
  const session = await requirePermission("planning", "write");

  const type = String(formData.get("type") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim() || null;
  const linkedClientId = String(formData.get("linkedClientId") ?? "").trim() || null;
  const linkedChefId = String(formData.get("linkedChefId") ?? "").trim() || null;
  const checklist = parseChecklist(String(formData.get("checklist") ?? ""));

  if (!isAgendaEventKind(type) || !title) return "Kies een type en vul een titel in.";
  const when = readWhen(formData);
  if (typeof when === "string") return when;

  const row = await createAgendaEvent({
    type,
    title,
    ...when,
    notes,
    linkedClientId,
    linkedChefId,
    checklist,
    createdBy: session.user.id,
  });

  await recordAuditFromRequest({
    userId: session.user.id,
    action: "agenda_event.created",
    resource: "agenda_event",
    resourceId: row.id,
    after: { type, title, startsAt: when.startsAt.toISOString() },
  }).catch(() => {});

  redirect(backTo(formData, "agenda-aangemaakt"));
}

/** Who presses the button, and on which item. */
async function onItem(formData: FormData) {
  const session = await requirePermission("planning", "write");
  const id = String(formData.get("eventId") ?? "").trim();
  if (!id) throw new Error("eventId ontbreekt");
  return { id, actorUserId: session.user.id };
}

/** Somebody else was first when nothing changes: the page says so. */
export async function completeAgendaEventAction(formData: FormData) {
  const row = await setAgendaEventStatus({ ...(await onItem(formData)), status: "done" });
  redirect(backTo(formData, row ? "agenda-afgerond" : "agenda-ongewijzigd"));
}

export async function cancelAgendaEventAction(formData: FormData) {
  const row = await setAgendaEventStatus({ ...(await onItem(formData)), status: "cancelled" });
  redirect(backTo(formData, row ? "agenda-geannuleerd" : "agenda-ongewijzigd"));
}

export async function reopenAgendaEventAction(formData: FormData) {
  const row = await setAgendaEventStatus({ ...(await onItem(formData)), status: "open" });
  redirect(backTo(formData, row ? "agenda-heropend" : "agenda-ongewijzigd"));
}

/** To another day or time. */
export async function moveAgendaEventAction(_previous: string | null, formData: FormData): Promise<string | null> {
  const item = await onItem(formData);
  const when = readWhen(formData);
  if (typeof when === "string") return when;
  const row = await moveAgendaEvent({ ...item, ...when });
  redirect(backTo(formData, row ? "agenda-verzet" : "agenda-ongewijzigd"));
}

/**
 * Tick or untick one intake/prep checklist item, as the button said: a second click never turns it
 * back. The box itself shows what happened, unless the item is gone.
 */
export async function setChecklistItemAction(formData: FormData) {
  const item = await onItem(formData);
  const index = Number(formData.get("index"));
  const done = String(formData.get("done") ?? "");
  if (!Number.isInteger(index) || !/^(true|false)$/.test(done)) throw new Error("index/done ontbreekt");

  if (!(await setChecklistItem({ ...item, index, done: done === "true" }))) redirect(backTo(formData, "agenda-ongewijzigd"));
  revalidatePath(AGENDA);
}
