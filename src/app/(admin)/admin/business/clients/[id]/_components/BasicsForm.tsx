import type { AnswerAction } from "@/components/forms/AnswerForm";
import { fieldClass } from "@/components/forms/Fields";
import type { clients } from "@/lib/db/schema";
import type { MailRoute } from "@/lib/domain/client-contacts";
import { SHARED_EMAIL_ASK, SHARED_EMAIL_FIELD } from "@/lib/domain/shared-email";

import { SharedEmailForm } from "../../../SharedEmailForm";

/**
 * Bedrijfsgegevens (basics) editor. `updateBasics` stays in page.tsx (it closes over `id`) and
 * arrives as a prop; the check of every field is in `updateClientBasics`. `invoices` is where an
 * invoice goes now: with a contact for invoices that is not the address in this form.
 */
type Client = typeof clients.$inferSelect;

export function BasicsForm({
  client,
  updateBasics,
  invoices,
}: {
  client: Client;
  updateBasics: AnswerAction;
  invoices: MailRoute | undefined;
}) {
  return (
    <SharedEmailForm
      action={updateBasics}
      ask={SHARED_EMAIL_ASK}
      field={SHARED_EMAIL_FIELD}
      className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
    >
      <Field label="Bedrijfsnaam" name="companyName" defaultValue={client.companyName} required />
      <Field
        label="Status"
        name="status"
        as="select"
        defaultValue={client.status}
        options={[
          { value: "prospect", label: "Prospect" },
          { value: "active", label: "Actief" },
          { value: "paused", label: "Gepauzeerd" },
          { value: "archived", label: "Gearchiveerd" },
        ]}
      />
      <Field label="Contactpersoon" name="contactName" defaultValue={client.contactName ?? ""} />
      <Field label="E-mail" name="email" type="email" defaultValue={client.email ?? ""} />
      <Field label="Telefoon" name="phone" defaultValue={client.phone ?? ""} />
      <Field label="Stad" name="city" defaultValue={client.city ?? ""} />
      <div className="md:col-span-2">
        <Field label="Adres" name="address" defaultValue={client.address ?? ""} />
      </div>
      <Field label="KvK-nummer" name="kvk" defaultValue={client.kvk ?? ""} />
      <Field label="Btw / VAT" name="btw" defaultValue={client.btw ?? ""} />
      <div>
        <Field
          label="Factuur-e-mail"
          name="billingEmail"
          type="email"
          defaultValue={client.billingEmail ?? ""}
        />
        {invoices?.because === "contact" ? (
          <p className="mt-1 text-xs text-amber-800">
            Let op: facturen gaan nu naar {invoices.to.join(" en ")}, want er is een contactpersoon voor facturen.
          </p>
        ) : null}
      </div>
      <Field
        label="Betalingstermijn (dagen)"
        name="paymentTermsDays"
        inputMode="numeric"
        defaultValue={(client.paymentTermsDays ?? 14).toString()}
      />
      <div className="md:col-span-2">
        <Field
          label="Notities (Maarten's tribal knowledge)"
          name="notes"
          as="textarea"
          defaultValue={client.notes ?? ""}
        />
      </div>
      <div className="md:col-span-2 flex justify-end">
        <button
          type="submit"
          className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
        >
          Opslaan
        </button>
      </div>
    </SharedEmailForm>
  );
}

type FieldProps = {
  label: string;
  name: string;
  type?: string;
  inputMode?: "numeric";
  defaultValue?: string;
  required?: boolean;
  as?: "input" | "textarea" | "select";
  options?: { value: string; label: string }[];
};

function Field({
  label,
  name,
  type = "text",
  inputMode,
  defaultValue = "",
  required,
  as = "input",
  options,
}: FieldProps) {
  const baseClass = `${fieldClass} placeholder-ink-500`;
  return (
    <label className="block">
      <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
        {label}
      </span>
      {as === "textarea" ? (
        <textarea
          name={name}
          defaultValue={defaultValue}
          required={required}
          rows={4}
          className={baseClass}
        />
      ) : as === "select" ? (
        <select name={name} defaultValue={defaultValue} className={baseClass}>
          {options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={type}
          inputMode={inputMode}
          name={name}
          defaultValue={defaultValue}
          required={required}
          className={baseClass}
        />
      )}
    </label>
  );
}
