import { formatDutchDay } from "@/lib/dutch-time";
import { legalSources } from "@/lib/legal-sources";

/** Links the words that name a source to the official page a sentence about the law rests on. */
export function Source({
  of,
  children,
}: {
  of: keyof typeof legalSources;
  children: React.ReactNode;
}) {
  return (
    <a href={legalSources[of]} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** The day the sources on a page were last read. Move the date only after reading them again. */
export function SourcesChecked({ on }: { on: string }) {
  const day = formatDutchDay(on, { day: "numeric", month: "long", year: "numeric" });
  return (
    <p>
      Wij hebben de regels op deze pagina voor het laatst gecontroleerd op{" "}
      <time dateTime={on}>{day}</time>, bij de bronnen waar de tekst naar linkt. Dit is uitleg, geen
      juridisch advies.
    </p>
  );
}
