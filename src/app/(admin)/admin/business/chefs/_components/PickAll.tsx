"use client";

/** Ticks every box with this name that belongs to the same form, also the ones outside of it. */
export function PickAll({ name, label }: { name: string; label: string }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm text-ink-700">
      <input
        type="checkbox"
        className="h-4 w-4 accent-burgundy"
        onChange={(e) => {
          for (const box of e.currentTarget.form!.elements) {
            if (box instanceof HTMLInputElement && box.name === name) box.checked = e.currentTarget.checked;
          }
        }}
      />
      {label}
    </label>
  );
}
