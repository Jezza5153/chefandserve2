"use client";

/**
 * ClientProfileForm — the klant's directly-editable fields (PR-KLANT-1).
 *
 * Three sections, one save:
 *   Contactpersoon  — contactName · phone · email (communicatie)
 *   Shiftlocatie    — shiftAddress · city · shiftArrivalNotes
 *   Facturatie      — billingEmail (changing it emails the OLD address)
 *
 * Editing shiftAddress/city here affects only FUTURE requests + templates —
 * existing shifts snapshot their own location and are never rewritten.
 *
 * What cannot be saved stays in the fields, with the reason under them.
 */

import { AnswerForm } from "@/components/forms/AnswerForm";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { CLIENT_TAG_OPTIONS, CLIENT_TYPE_OPTIONS } from "@/lib/domain/client-taxonomy";
import { LONGEST } from "@/lib/profile-limits";

type Props = {
  client: {
    contactName: string | null;
    phone: string | null;
    email: string | null;
    shiftAddress: string | null;
    city: string | null;
    shiftArrivalNotes: string | null;
    billingEmail: string | null;
    clientType: string | null;
    clientTags: string[] | null;
  };
  /** Answers why nothing was saved. */
  saveAction: (formData: FormData) => Promise<string | null>;
};

const inputCls = `${fieldClass} min-h-11 placeholder-ink-500`;
const labelCls =
  "mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy";

export function ClientProfileForm({ client, saveAction }: Props) {
  return (
    <AnswerForm action={(_previous, formData) => saveAction(formData)} className="mt-6 space-y-8">
      {/* Contactpersoon */}
      <fieldset className="rounded-lg border border-ink-200 bg-white p-5">
        <legend className="px-1 font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Contactpersoon
        </legend>
        <div className="mt-3 space-y-4">
          <label className="block">
            <span className={labelCls}>Naam contactpersoon</span>
            <input
              type="text"
              name="contactName"
              maxLength={LONGEST.name}
              defaultValue={client.contactName ?? ""}
              placeholder="Voor- en achternaam"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className={labelCls}>Telefoon</span>
            <input
              type="tel"
              name="phone"
              maxLength={LONGEST.phone}
              defaultValue={client.phone ?? ""}
              placeholder="020-1234567"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className={labelCls}>E-mail voor communicatie</span>
            <input
              type="email"
              name="email"
              maxLength={LONGEST.email}
              defaultValue={client.email ?? ""}
              placeholder="planning@hotel.nl"
              className={inputCls}
            />
            <span className="mt-1 block text-xs text-ink-500">
              Waar we shift-updates naartoe sturen. Dit is niet je inlog-e-mail.
            </span>
          </label>
        </div>
      </fieldset>

      {/* Shiftlocatie */}
      <fieldset className="rounded-lg border border-ink-200 bg-white p-5">
        <legend className="px-1 font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Shiftlocatie
        </legend>
        <p className="mt-2 text-xs text-ink-500">
          Waar chefs zich melden. Wijzigingen gelden voor nieuwe aanvragen —
          al ingeplande shifts houden hun eigen locatie.
        </p>
        <div className="mt-3 space-y-4">
          <label className="block">
            <span className={labelCls}>Adres waar chefs zich melden</span>
            <input
              type="text"
              name="shiftAddress"
              maxLength={LONGEST.address}
              defaultValue={client.shiftAddress ?? ""}
              placeholder="Straat 1, Amsterdam"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className={labelCls}>Plaats</span>
            <input
              type="text"
              name="city"
              maxLength={LONGEST.city}
              defaultValue={client.city ?? ""}
              placeholder="Amsterdam"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className={labelCls}>Extra aankomstinfo</span>
            <textarea
              name="shiftArrivalNotes"
              maxLength={LONGEST.text}
              rows={3}
              defaultValue={client.shiftArrivalNotes ?? ""}
              placeholder="Bijv. ‘personeelsingang achterzijde’, ‘vraag naar de souschef’, gate-code 1234"
              className={inputCls}
            />
            <span className="mt-1 block text-xs text-ink-500">Kantoor controleert dit en geeft het door aan de chef.</span>
          </label>
        </div>
      </fieldset>

      {/* Facturatie (editable part) */}
      <fieldset className="rounded-lg border border-ink-200 bg-white p-5">
        <legend className="px-1 font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Facturatie e-mailadres
        </legend>
        <div className="mt-3 space-y-4">
          <label className="block">
            <span className={labelCls}>Facturatie e-mailadres</span>
            <input
              type="email"
              name="billingEmail"
              maxLength={LONGEST.email}
              defaultValue={client.billingEmail ?? ""}
              placeholder="facturen@hotel.nl"
              className={inputCls}
            />
            <span className="mt-1 block text-xs text-ink-500">
              Bij wijziging sturen we ook een bevestiging naar je vorige
              facturatie-adres.
            </span>
          </label>
        </div>
      </fieldset>

      {/* Locatie & voorkeuren — descriptief; stuurt onze match, is GEEN chef-keuze */}
      <fieldset className="rounded-lg border border-ink-200 bg-white p-5">
        <legend className="px-1 font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Jouw zaak &amp; voorkeuren
        </legend>
        <p className="mt-2 text-xs text-ink-500">
          Vertel ons wat voor zaak je hebt en waar je vaak personeel voor zoekt.
          We gebruiken dit om sneller de juiste chef of bediening voor te
          stellen. Je kiest niet zelf de chef — Maarten of Gina matcht — maar
          dit stuurt waar we op letten.
        </p>
        <div className="mt-3 space-y-4">
          <label className="block">
            <span className={labelCls}>Type zaak</span>
            <select
              name="clientType"
              defaultValue={client.clientType ?? ""}
              className={inputCls}
            >
              <option value="">— Kies —</option>
              {CLIENT_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <div>
            <span className={labelCls}>Waar zoek je meestal personeel voor?</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {CLIENT_TAG_OPTIONS.map((o) => (
                <label
                  key={o.value}
                  className="inline-flex items-center gap-2 rounded-full border border-ink-200 bg-white px-3 py-1.5 text-sm text-ink-800 hover:border-burgundy/40"
                >
                  <input
                    type="checkbox"
                    name="clientTags"
                    value={o.value}
                    defaultChecked={(client.clientTags ?? []).includes(o.value)}
                    className="accent-burgundy"
                  />
                  {o.label}
                </label>
              ))}
            </div>
          </div>
        </div>
      </fieldset>

      <SubmitButton className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900">
        Wijzigingen opslaan
      </SubmitButton>
    </AnswerForm>
  );
}
