import type { Metadata } from "next";
import { Prata, Roboto, Poppins } from "next/font/google";
import { ChromeShell } from "@/components/ChromeShell";
import { JsonLd } from "@/components/JsonLd";
import { founderNode, organizationNode, websiteNode } from "@/lib/jsonld";
import { buildGraph } from "@/lib/schema";
import { site } from "@/lib/site";
import "./globals.css";

const prata = Prata({
  weight: "400",
  subsets: ["latin"],
  display: "swap",
  variable: "--font-prata",
});

const roboto = Roboto({
  weight: ["300", "400", "500", "700"],
  subsets: ["latin"],
  display: "swap",
  variable: "--font-roboto",
});

const poppins = Poppins({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  display: "swap",
  variable: "--font-poppins",
});

export const metadata: Metadata = {
  metadataBase: new URL(site.url),
  title: {
    default: `${site.name} — Premium Horeca Uitzendbureau Amsterdam`,
    template: `%s | ${site.name}`,
  },
  description: site.description,
  keywords: [
    "horeca personeel inhuren",
    "chef inhuren amsterdam",
    "kok inhuren",
    "horeca uitzendbureau amsterdam",
    "payroll horeca",
    "wet dba",
    "loondienst horeca",
  ],
  authors: [{ name: site.founder.name }],
  creator: site.name,
  publisher: site.name,
  // Every page inherits this. So no canonical, title, description or address here: a page
  // without its own would present itself as the home page. Next fills title and description
  // from the page, and the image from opengraph-image.jpg.
  openGraph: {
    type: "website",
    locale: site.locale,
    siteName: site.name,
  },
  twitter: { card: "summary_large_image" },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1,
      "max-image-preview": "large",
      "max-video-preview": -1,
    },
  },
  verification: {
    google: process.env.GOOGLE_SITE_VERIFICATION,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Site-wide @graph: organization + founder + website.
  // Rendered server-side on every route; suppressed via a `<head>` directive
  // inside ChromeShell when on an app route (so app routes never leak
  // public marketing schema). ChromeShell is a tiny client component that
  // reads the pathname and conditionally renders Header/Footer — this keeps
  // marketing pages STATICALLY pre-rendered.
  const siteGraph = buildGraph(
    organizationNode(),
    founderNode(),
    websiteNode(),
  );

  return (
    <html
      lang={site.language}
      // globals.css scrolls smoothly inside a page. A new page starts at the top at once.
      data-scroll-behavior="smooth"
      className={`${prata.variable} ${roboto.variable} ${poppins.variable} has-[#mobiel-menu[open]]:overflow-hidden`}
    >
      <body className="flex min-h-screen flex-col">
        <ChromeShell jsonLd={<JsonLd data={siteGraph} />}>{children}</ChromeShell>
      </body>
    </html>
  );
}
