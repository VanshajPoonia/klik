import type { MetadataRoute } from "next";
import { getAppUrl } from "@/lib/env";

// Klik's own public pages. Event galleries belong to their hosts and stay out.
export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/privacy", "/terms"].map((path) => ({ url: `${getAppUrl()}${path}` }));
}
