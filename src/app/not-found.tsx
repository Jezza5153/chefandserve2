import type { Metadata } from "next";

import { NotFoundHelp } from "@/components/NotFoundHelp";

export const metadata: Metadata = {
  title: "Pagina niet gevonden",
  robots: { index: false },
};

export default function NotFound() {
  return (
    <section className="mx-auto max-w-3xl px-4 py-20 md:py-28">
      <p className="font-ui text-sm text-burgundy">Fout 404</p>
      <h1 className="mt-3 font-serif text-3xl text-ink-900 md:text-5xl">
        Deze pagina bestaat niet (meer)
      </h1>
      <NotFoundHelp />
    </section>
  );
}
