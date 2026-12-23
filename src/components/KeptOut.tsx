/** Under a list of chefs that is cut: who is not in it because of a rule of the office, by name. */
export function KeptOut({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <p className="mt-2 text-xs text-ink-500">
      Niet in deze lijst, want niet meer bij deze klant (afspraak van kantoor): {names.join(", ")}.
    </p>
  );
}
