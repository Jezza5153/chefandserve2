"use client";

import { PublicForm } from "@/components/forms/PublicForm";
import { NEXT_STEP } from "@/lib/forms/next-steps";
import type { FormDTO } from "@/lib/forms/types";

import { submitApplicationAction } from "./actions";

export function ApplyForm({ form }: { form: FormDTO }) {
  return (
    <PublicForm
      form={form}
      send={submitApplicationAction}
      submitLabel="Aanmelding versturen"
      privacyNote="We gebruiken deze gegevens om je aanmelding te behandelen. Gevoelige gegevens vragen we pas later, beveiligd."
      doneTitle="Bedankt voor je aanmelding!"
      doneText={NEXT_STEP.chef}
    />
  );
}
