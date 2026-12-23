"use client";

import { PublicForm } from "@/components/forms/PublicForm";
import type { FieldDTO, FormDTO, FormSubmitValue } from "@/lib/forms/types";

import { submitContactAction } from "./actions";

function field(key: string, type: FieldDTO["type"], label: string, more: Partial<FieldDTO> = {}): FieldDTO {
  return {
    id: key,
    key,
    kind: "custom",
    systemKey: null,
    type,
    label,
    helpText: null,
    placeholder: null,
    required: false,
    isVisible: true,
    isSensitive: false,
    options: null,
    validation: null,
    documentType: null,
    ...more,
  };
}

const FORM: FormDTO = {
  id: "contact",
  slug: "contact",
  title: "Contact",
  description: null,
  version: 1,
  sections: [
    {
      id: "contact",
      title: "Contact",
      description: null,
      fields: [
        field("name", "text", "Naam", { required: true }),
        field("company", "text", "Bedrijf / Locatie"),
        field("email", "email", "E-mail", { required: true }),
        field("phone", "phone", "Telefoon"),
        field("role", "select", "Welke rol zoekt u?", {
          options: [
            { value: "chef", label: "Chef / Sous chef / Chef de partie" },
            { value: "kok", label: "Kok / Commis / Keukenhulp" },
            { value: "bediening", label: "Bediening / Host / Runner" },
            { value: "banqueting", label: "Banqueting / Catering / Event" },
            { value: "hotel", label: "Hotel personeel" },
            { value: "overig", label: "Overig / nog niet zeker" },
          ],
        }),
        field("message", "textarea", "Bericht", {
          required: true,
          placeholder:
            "Periode, aantal personen, segment (casual / fine dining / hotel) en eventuele bijzonderheden.",
        }),
      ],
    },
  ],
};

const text = (v: FormSubmitValue | undefined) => (typeof v === "string" ? v : "");

export function ContactForm() {
  return (
    <div className="self-start md:col-span-7">
      <PublicForm
        tone="dark"
        form={FORM}
        send={(v, origin) =>
          submitContactAction(
            {
              name: text(v.name),
              company: text(v.company),
              email: text(v.email),
              phone: text(v.phone),
              role: text(v.role),
              message: text(v.message),
              __hp: text(v.__hp),
            },
            origin,
          )
        }
        submitLabel="Verstuur bericht"
        privacyNote="We gebruiken deze gegevens om het bericht te beantwoorden."
        doneTitle="Bedankt voor uw bericht!"
        doneText="We nemen binnen een uur contact op tijdens werkdagen."
      />
    </div>
  );
}
