// Verified public URL of the existing ChatGPT Site. Standalone deployments
// must override NEXT_PUBLIC_SITE_URL when built for their own host.
const DEFAULT_SITE_URL = "https://recomvia-ai-visibility.omarghazi85.chatgpt.site";

export function normalizedOrigin(...values: (string | undefined)[]) {
  for (const value of values) {
    if (!value) continue;
    const candidate = value.trim();
    // URL parsing repairs malformed schemes, slashes and embedded line breaks.
    // Do not let a repaired typo override a valid lower-priority canonical host.
    // Inspect the original value before trim or URL parsing can hide controls.
    const hasControl = Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    });
    if (hasControl || !/^https?:\/\/[^/?#\\\s]/i.test(candidate) || value.includes("\\")) continue;
    // Reject authority spellings that the URL parser silently rewrites, including
    // percent-encoded hostnames and even empty user-info markers.
    const authority = candidate.match(/^https?:\/\/([^/?#]+)/i)?.[1];
    if (!authority || /[@%]/.test(authority)) continue;
    try {
      const url = new URL(candidate);
      // The URL parser also normalizes shortened, numeric and percent-encoded
      // loopback aliases. Only explicitly configured development hosts may use HTTP.
      const localHttp = url.protocol === "http:" && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(candidate);
      if ((url.protocol !== "https:" && !localHttp) || url.username || url.password) {
        continue;
      }
      return url.origin;
    } catch {
      // A malformed higher-priority setting must not hide a valid deployment origin.
      continue;
    }
  }
  return DEFAULT_SITE_URL;
}

/** Public canonical origin used in metadata, structured data, robots and sitemaps. */
export const SITE_URL = normalizedOrigin(
  process.env.NEXT_PUBLIC_SITE_URL, process.env.PUBLIC_SITE_URL, process.env.APP_URL,
);

export const SITE_NAME = "Recomvia";
