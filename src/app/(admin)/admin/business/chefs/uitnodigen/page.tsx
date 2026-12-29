/**
 * /admin/business/chefs/uitnodigen — portal invitations for the chefs that were ticked on the list.
 *
 * First who gets a mail, who does not and why. Only then the button, with the number in it. The sending
 * takes the list that was on the screen: is it another one by then, nothing goes out.
 *
 * With BULK_INVITE_ENABLED off the page shows the same list, and the button does nothing.
 */
import { inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import {
  bulkInviteEnabled,
  chosenChefs,
  inviteChefs,
  INVITES_AT_ONCE,
  MAX_CHOSEN,
  OUTCOMES,
  previewInvites,
  type Invitee,
  type Outcome,
} from "@/lib/domain/bulk-invite";
import { isImpersonating } from "@/lib/domain/impersonation";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { PORTAL_ANSWERS } from "@/lib/portal-answers";

export const metadata = { title: "Chefs uitnodigen" };
export const dynamic = "force-dynamic";
/** One mail after the other, and each can take a few seconds. */
export const maxDuration = 300;

const PAGE = "/admin/business/chefs/uitnodigen";
const people = (n: number) => `${n} ${n === 1 ? "chef" : "chefs"}`;

async function sendInvites(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("chefs", "write");
  if (await isImpersonating()) return PORTAL_ANSWERS.viewing_as.text;
  const ids = chosenChefs(formData.getAll("chef").map(String)).slice(0, MAX_CHOSEN);
  const res = await inviteChefs({
    ids,
    group: String(formData.get("group") ?? ""),
    actorUserId: session.user.id,
    rights: await effectivePermissionKeys(session),
  });
  if (!res.ok) {
    // Shows the list as it is now. Is there nobody left, the form would go and this sentence with it.
    if (res.changed) revalidatePath(PAGE);
    return res.error;
  }
  const back = new URLSearchParams(ids.map((id) => ["chef", id]));
  back.set("gedaan", res.results.map((r) => `${r.id}.${r.outcome}`).join());
  redirect(`${PAGE}?${back}`);
}

export default async function InviteChefsPage({
  searchParams,
}: {
  searchParams: Promise<{ chef?: string | string[]; gedaan?: string }>;
}) {
  const session = await requirePermission("chefs", "write");
  const params = await searchParams;
  const all = chosenChefs(params.chef);
  const ids = all.slice(0, MAX_CHOSEN);
  const [preview, results] = await Promise.all([
    previewInvites(ids, await effectivePermissionKeys(session)),
    outcomes(params.gedaan),
  ]);
  const { now, later, not } = preview;

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/admin/business/chefs" className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline">
        ← Chefs
      </Link>
      <h1 className="mt-3 font-serif text-2xl text-ink-900">Chefs uitnodigen</h1>
      <p className="mt-1 text-sm text-ink-600">
        Iedereen onder &lsquo;Krijgt een mail&rsquo; krijgt een eigen login en een welkomstmail. Een verstuurde mail kun
        je niet terughalen, dus kijk eerst wie het zijn.
      </p>

      {results.length > 0 ? (
        <section role="status" className="mt-6 rounded-lg border border-ink-200 bg-white p-4">
          <h2 className="font-serif text-lg text-ink-900">Wat er net is gebeurd</h2>
          <ul className="mt-2 space-y-1 text-sm text-ink-700">
            {results.map((r) => (
              <li key={r.id} className={r.outcome === "no_mail" || r.outcome === "refused" ? "text-amber-800" : undefined}>
                <ChefLink {...r} />: {OUTCOMES[r.outcome]}.
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {bulkInviteEnabled() ? null : (
        <p className="mt-6 rounded-lg border border-amber-300 bg-amber-50/60 px-4 py-2.5 text-sm text-amber-900">
          Samen uitnodigen staat nog uit. Je ziet hier wel wie een mail zou krijgen, maar je kunt nog niets versturen. Wie
          nog niet kan inloggen, kun je zolang op het profiel uitnodigen.
        </p>
      )}
      {all.length > ids.length ? (
        <p className="mt-6 rounded-lg border border-amber-300 bg-amber-50/60 px-4 py-2.5 text-sm text-amber-900">
          Je koos {all.length} chefs. Hier staan de eerste {MAX_CHOSEN}. Kies de anderen daarna op de lijst.
        </p>
      ) : null}

      {ids.length === 0 ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-white px-4 py-3 text-sm text-ink-600">
          Je hebt nog niemand gekozen.{" "}
          <Link href="/admin/business/chefs?login=none" className="text-burgundy hover:underline">
            Kies chefs op de lijst
          </Link>
          .
        </p>
      ) : null}
      {now.length > 0 ? (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-4">
          <h2 className="font-serif text-lg text-ink-900">Krijgt een mail ({now.length})</h2>
          <ul className="mt-2 space-y-1 text-sm text-ink-700">
            {now.map((chef) => (
              <Recipient key={chef.id} {...chef} />
            ))}
          </ul>
          {later.length > 0 ? (
            <p className="mt-3 text-sm text-ink-600">
              Er gaan er hooguit {INVITES_AT_ONCE} tegelijk uit. Na het versturen staan de volgende hier klaar:{" "}
              {later.map((chef) => chef.name).join(", ")}.
            </p>
          ) : null}
          {/* A fresh form after every round, without the answer of the round before. */}
          <AnswerForm key={results.map((r) => r.id).join()} action={sendInvites} className="mt-4">
            {ids.map((id) => (
              <input key={id} type="hidden" name="chef" value={id} />
            ))}
            <input type="hidden" name="group" value={preview.group} />
            <SubmitButton className={btnClass} disabled={!bulkInviteEnabled()}>
              {`Uitnodigen en ${now.length === 1 ? "1 mail" : `${now.length} mails`} versturen`}
            </SubmitButton>
          </AnswerForm>
        </section>
      ) : ids.length > 0 ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-white px-4 py-3 text-sm text-ink-600">
          Van deze {people(ids.length)} krijgt nu niemand een mail.
        </p>
      ) : null}
      {not.length > 0 ? (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-4">
          <h2 className="font-serif text-lg text-ink-900">Krijgt geen mail ({not.length})</h2>
          <ul className="mt-2 space-y-1 text-sm text-ink-700">
            {not.map((chef) => (
              <li key={chef.id}>
                <ChefLink {...chef} />: {chef.why}.
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

const ChefLink = ({ id, name }: { id: string; name: string }) => (
  <Link href={`/admin/business/chefs/${id}`} className="font-medium text-ink-900 hover:text-burgundy hover:underline">
    {name}
  </Link>
);

const Recipient = ({ again, email, onProfile, ...chef }: Invitee) => (
  <li>
    <ChefLink {...chef} /> · {email}
    {onProfile ? ` (inlogadres; op het profiel staat ${onProfile})` : null}
    {again ? " · kan al inloggen, maar de eerste mail is niet verstuurd" : null}
  </li>
);

/** The result in the address, "id.outcome,id.outcome", with the names. What is something else is left out. */
async function outcomes(typed = ""): Promise<{ id: string; name: string; outcome: Outcome }[]> {
  const pairs = typed.split(",", INVITES_AT_ONCE).map((pair) => pair.split("."));
  const known = pairs.filter(([id, outcome]) => chosenChefs(id).length === 1 && Object.hasOwn(OUTCOMES, outcome ?? ""));
  if (known.length === 0) return [];
  const rows = await db
    .select({ id: chefs.id, name: chefs.fullName })
    .from(chefs)
    .where(inArray(chefs.id, known.map(([id]) => id!)));
  return known.flatMap(([id, outcome]) => {
    const row = rows.find((r) => r.id === id);
    return row ? [{ ...row, outcome: outcome as Outcome }] : [];
  });
}
