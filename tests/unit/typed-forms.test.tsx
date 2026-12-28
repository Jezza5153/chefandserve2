/** The forms of both portals with something typed in them: a connection that drops costs nobody a text. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { AnswerAction } from "@/components/forms/AnswerForm";

import { stubModule } from "../_support/preload";

// `AnswerForm` keeps what was typed and says that there was no answer: see answer-form.test.tsx.
let sends: AnswerAction | null = null;
stubModule("@/components/forms/AnswerForm", {
  AnswerForm: ({ action, children }: { action: AnswerAction; children: React.ReactNode }) => {
    sends = action;
    return <form>{children}</form>;
  },
});
// The forms that open after a tap are open here.
stubModule("react", { ...React, useState: (start: unknown) => React.useState(start === false ? true : start) });

type Send = (typed: FormData) => Promise<void>;
const forms: Record<string, (send: Send) => Promise<React.ReactElement>> = {
  "the hours of a chef": async (send) => {
    const { HoursForm } = await import("@/app/(chef)/chef/hours/[placementId]/HoursForm");
    const times = { defaultStart: "2027-06-12T10:00", defaultEnd: "2027-06-12T18:00", defaultBreakMinutes: 0 };
    return <HoursForm placementId="p" {...times} defaultNotes="" chefRateCents={2800} submitAction={send} errorMsg={null} />;
  },
  "a chef who says no": async (send) => {
    const { RejectWithReason } = await import("@/app/(chef)/chef/shifts/[placementId]/RejectWithReason");
    return <RejectWithReason placementId="p" proposedAt="" respondAction={send} />;
  },
  "a chef who cancels": async (send) => {
    const { CancelShiftSection } = await import("@/app/(chef)/chef/shifts/[placementId]/CancelShiftSection");
    return <CancelShiftSection placementId="p" tier="safe" cancelAction={send} />;
  },
  "hours a client does not agree with": async (send) => {
    const { RejectForm } = await import("@/app/(client)/client/shifts/[shiftId]/hours/RejectForm");
    return <RejectForm hoursId="h" shiftId="s" rejectAction={send} />;
  },
  "feedback of a client": async (send) => {
    const { RatingForm } = await import("@/app/(client)/client/shifts/[shiftId]/rate/RatingForm");
    return <RatingForm placementId="p" chefName="Chef" action={send} />;
  },
  "a remark of a client": async (send) => {
    const { ChefFeedbackForm } = await import("@/app/(client)/client/shifts/[shiftId]/ChefFeedbackForm");
    return <ChefFeedbackForm placementId="p" action={send} />;
  },
  "a change a client asks for": async (send) => {
    const { ChangeRequestModal } = await import("@/app/(client)/client/shifts/[shiftId]/ChangeRequestModal");
    return <ChangeRequestModal action={send} hasOpenRequest={false} />;
  },
  "a shift a client cancels": async (send) => {
    const { CancelRequestModal } = await import("@/app/(client)/client/shifts/[shiftId]/CancelRequestModal");
    return <CancelRequestModal action={send} hasOpenRequest={false} />;
  },
};

for (const [name, load] of Object.entries(forms)) {
  test(`${name}: what was typed goes along, and a dropped connection reaches the form`, async () => {
    sends = null;
    const got: FormData[] = [];
    let online = true;
    const html = renderToStaticMarkup(
      await load(async (typed) => {
        if (!online) throw new TypeError("Failed to fetch");
        got.push(typed);
      }),
    );
    assert.match(html, /<textarea/);
    assert.ok(sends, "sent by a form that stays as it is");
    const typed = new FormData();
    assert.equal(await (sends as AnswerAction)(null, typed), null);
    assert.deepEqual(got, [typed]);
    online = false;
    await assert.rejects((sends as AnswerAction)(null, typed), /Failed to fetch/);
  });
}
