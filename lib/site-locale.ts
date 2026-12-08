export type SiteLocale = "en" | "ar";

export const SITE_LOCALE_STORAGE_KEY = "recomvia-site-locale";
export const SITE_LOCALE_EVENT = "recomvia:locale-change";

// Keep an explicit choice for this document if persistent storage rejects it.
let unpersistedLocale: SiteLocale | undefined;

export function readStoredSiteLocale(fallback: SiteLocale = "en"): SiteLocale {
  if (typeof window === "undefined") return fallback;
  if (unpersistedLocale !== undefined) return unpersistedLocale;
  try {
    const value = window.localStorage.getItem(SITE_LOCALE_STORAGE_KEY);
    return value === "ar" || value === "en" ? value : fallback;
  } catch {
    return fallback;
  }
}

export function storeSiteLocale(locale: SiteLocale) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SITE_LOCALE_STORAGE_KEY, locale);
    unpersistedLocale = undefined;
  } catch {
    // Subscribers must see the new choice even if storage is blocked or stale.
    unpersistedLocale = locale;
  }
  window.dispatchEvent(new CustomEvent<SiteLocale>(SITE_LOCALE_EVENT, { detail: locale }));
}

/** Public content has a canonical language in its URL; private workspaces
 * honor the visitor's language preference independently of the HTML shell. */
const publicPageRoots = new Set([
  "blog", "pricing", "methodology", "faq", "contact",
  "privacy", "terms", "billing-policy",
]);

/** Keep public links on their canonical language paths without changing private routes. */
export function publicHrefForLocale(href: string, locale: SiteLocale): string {
  if (locale !== "ar" || !href.startsWith("/") || href.startsWith("//") ||
      href === "/ar" || href.startsWith("/ar/") || href.startsWith("/ar#")) return href;
  if (href === "/") return "/ar";
  // Query-only homepage links must keep the Arabic canonical route as well.
  if (href.startsWith("/#") || href.startsWith("/?")) return `/ar${href.slice(1)}`;
  const root = href.split(/[/?#]/)[1];
  return publicPageRoots.has(root) ? `/ar${href}` : href;
}

export function pageDisplayLocale(pathname: string, preference: SiteLocale): SiteLocale {
  const path = pathname.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
  if (path === "/ar" || path.startsWith("/ar/")) return "ar";
  if (path === "/") return "en";
  const root = path.split("/")[1];
  if (publicPageRoots.has(root)) return "en";
  return preference;
}
