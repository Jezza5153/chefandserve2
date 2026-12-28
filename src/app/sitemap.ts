import type { MetadataRoute } from "next";

import { publicPages } from "@/lib/seo-pages";
import { site } from "@/lib/site";

/** sitemap.xml. The pages and their dates are in `src/lib/seo-pages.ts`. */
export default function sitemap(): MetadataRoute.Sitemap {
  return Object.entries(publicPages).map(([path, changed]) => ({
    url: `${site.url}${path}`,
    lastModified: changed,
  }));
}
