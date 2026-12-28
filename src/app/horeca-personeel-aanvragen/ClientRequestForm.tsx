"use client";

import { PublicForm } from "@/components/forms/PublicForm";
import { NEXT_STEP } from "@/lib/forms/next-steps";
import type { FormDTO } from "@/lib/forms/types";

import { submitClientRequestAction } from "./actions";

export function ClientRequestForm({ form }: { form: FormDTO }) {
  return (
    <PublicForm
      form={form}
      send={submitClientRequestAction}
      submitLabel="Aanvraag versturen"
      privacyNote="We gebruiken deze gegevens om de aanvraag te behandelen."
      doneTitle="Bedankt voor uw aanvraag!"
      doneText={NEXT_STEP.client}
    />
  );
}
