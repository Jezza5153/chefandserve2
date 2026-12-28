"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { rememberVisit } from "@/lib/origin";

/**
 * ChromeShell — conditional marketing chrome.
 *
 * Wraps the root layout's children. On marketing routes (everything that
 * isn't a portal or a login page) it renders the public Header + Footer and
 * emits the site-wide JSON-LD. On app routes it passes children through
 * untouched — the route groups have their own layouts.
 *
 * Why client-side?
 *   - Using `headers()` server-side would force every route into dynamic
 *     rendering, killing static prerendering on the 29 marketing pages.
 *   - A tiny client-side path check preserves SSG. Both branches render the
 *     same HTML structure at build time (Header+Footer for marketing,
 *     nothing for app); hydration only confirms what the build already did.
 *   - During SSR/build, `usePathname` returns the route segment correctly,
 *     so the prerendered HTML is correct from the first byte.
 */
const APP_PATHS = ["/admin", "/chef", "/client", "/login", "/recover", "/verify", "/verify-2fa"];

/** Compares whole segments: /chef/uren is the portal, /chef-inhuren is a public page. */
function isAppPath(pathname: string): boolean {
  return APP_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export function ChromeShell({
  jsonLd,
  children,
}: {
  jsonLd: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "";
  // Once per visit: this component stays while somebody walks through the site.
  useEffect(rememberVisit, []);

  if (isAppPath(pathname)) {
    return <>{children}</>;
  }

  return (
    <>
      <a
        href="#inhoud"
        className="sr-only z-50 bg-white font-ui text-sm font-medium text-burgundy focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:px-5 focus:py-3 focus:shadow-lg"
      >
        Naar de inhoud
      </a>
      {jsonLd}
      <Header />
      <main id="inhoud" tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </main>
      <Footer />
    </>
  );
}
