"use client";

import { createContext, useContext, type ButtonHTMLAttributes } from "react";
import { useFormStatus } from "react-dom";

/** Tells the button that its form is on its way, for a form that sends itself (`AnswerForm`). */
export const FormBusy = createContext(false);

/**
 * The button of a form: off while the form is on its way, and it says so. Works in every form whose
 * `action` is a server action, and in `AnswerForm`. `busyText` is for another language.
 */
export function SubmitButton({
  busyText = "Even geduld…",
  className = "",
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { busyText?: string }) {
  const { pending } = useFormStatus();
  const busy = useContext(FormBusy) || pending;
  return (
    <button
      {...props}
      type="submit"
      disabled={busy || props.disabled}
      className={`min-h-11 disabled:cursor-default disabled:opacity-50 ${className}`}
    >
      {busy ? busyText : children}
    </button>
  );
}
