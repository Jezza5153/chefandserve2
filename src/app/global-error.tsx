"use client";

import { ErrorCard, type PageError } from "@/components/ErrorHelp";

import "./globals.css";

/**
 * When the frame around every page fails. It takes the place of the root layout, so it brings its own
 * `<html>`, and there is no router: trying again and going back both load the page anew.
 */
export default function GlobalError({ error }: PageError) {
  return (
    <html lang="nl">
      <body className="bg-bg-gray px-4 py-20 font-sans">
        <title>Er ging iets mis | Chef &amp; Serve</title>
        <ErrorCard
          digest={error.digest}
          onRetry={() => window.location.reload()}
          homeLink={(label, className) => (
            // eslint-disable-next-line @next/next/no-html-link-for-pages -- <Link> needs the router
            <a href="/" className={className}>
              {label}
            </a>
          )}
        />
      </body>
    </html>
  );
}
